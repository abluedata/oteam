"""Advance a controlled team goal at actual model and approval boundaries."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable
from typing import Literal, cast

from octop.infra.db.lease import RECONCILE_SECONDS
from octop.infra.db.pool import DatabasePool
from octop.infra.run_control import Command, ControlError, Principal, Receipt, RunControl, Snapshot
from octop.infra.utils.ulid import new_ulid

from .adaptive import REVIEWS, resolve_nodes, validate_output
from .decisions import hold_for_rules, project, publish, record, validate_decision
from .execution import Cancellation, DraftExecutor, Executor, context, digest, draft, finished
from .goals import Goal, Goals, NewGoal
from .personal_routing import final_limit
from .prototype import generate, parse
from .recovery import Recovery, Resolution
from .routing import Node

logger = logging.getLogger(__name__)
type DeviceCheck = Callable[[str, int, str, str], bool]
_FROZEN = {"stopping", "stopped", "paused", "stop_unconfirmed", "completed", "failed"}


class Organization:
    def __init__(
        self,
        db: DatabasePool,
        *,
        executor: Executor | None = None,
        device_check: DeviceCheck | None = None,
    ):
        self.db = db
        self.goals = Goals(db)
        self.executor = executor or DraftExecutor(db)
        self.device_check = device_check
        self.control = RunControl(db, self._allows)
        self._running: dict[str, asyncio.Task[None]] = {}
        self._wake: set[str] = set()
        self._cancellations: dict[str, Cancellation] = {}
        self._recovery = Recovery(db, self.control)
        self._monitor: asyncio.Task[None] | None = None
        self._lifecycle = asyncio.Lock()
        self._closing = False

    async def startup(self) -> None:
        """Wake accepted checkpoints and check leases until server shutdown."""
        async with self._lifecycle:
            if self._monitor and not self._monitor.done():
                return
            self._closing = False
            await self._scan()
            self._monitor = asyncio.create_task(self._watch(), name="organization-recovery")

    async def _scan(self) -> None:
        for snap in await asyncio.to_thread(self._recovery.scan):
            self._notify(snap)

    async def _watch(self) -> None:
        while not self._closing:
            await asyncio.sleep(RECONCILE_SECONDS)
            try:
                await self._scan()
            except Exception:
                logger.exception("Could not poll organization checkpoints")

    async def shutdown(self, timeout: float = 5.0) -> None:
        """Stop scheduling and fence outstanding local calls before the database closes."""
        async with self._lifecycle:
            if self._closing:
                return
            self._closing = True
            if self._monitor:
                self._monitor.cancel()
                await asyncio.gather(self._monitor, return_exceptions=True)
                self._monitor = None
            jobs = list(self._running.values())
            if not jobs:
                return
            signals = list(self._cancellations.values())
            for signal in signals:
                signal.set()
            aborts = [asyncio.create_task(asyncio.to_thread(signal.abort)) for signal in signals]
            _, pending = await asyncio.wait([*jobs, *aborts], timeout=max(0.0, timeout))
            for task in pending:
                task.cancel()
            if pending:
                await asyncio.to_thread(self._recovery.scan, exiting=True)
            await asyncio.gather(*jobs, *aborts, return_exceptions=True)

    async def reconcile(
        self,
        uid: int,
        run_id: str,
        step_id: str,
        *,
        generation: int,
        outcome: Resolution,
        evidence: str,
    ) -> Snapshot:
        """Desktop owner only. Reconciliation does not constitute a resume command."""
        return await asyncio.to_thread(
            self._recovery.reconcile,
            self.principal(uid),
            run_id,
            step_id,
            generation=generation,
            outcome=outcome,
            evidence=evidence,
        )

    @staticmethod
    def principal(uid: int, device_id: str = "") -> Principal:
        # Each database is the authority for exactly one computer installation.
        return Principal(user_id=uid, computer_id="local", device_id=device_id)

    def _allows(self, actor: Principal, typ: str, gid: str, action: str) -> bool:
        if typ != "team_task" or actor.computer_id != "local":
            return False
        if actor.device_id and not (
            self.device_check and self.device_check(actor.device_id, actor.user_id, typ, gid)
        ):
            return False
        return self.goals.allows(actor.user_id, gid, action)

    async def create(
        self,
        uid: int,
        request: NewGoal,
        *,
        bind_personal_chat: Callable[[DatabasePool, Goal], None] | None = None,
    ) -> Snapshot:
        snap = await asyncio.to_thread(
            self.goals.intake, self.principal(uid), request, bind_personal_chat=bind_personal_chat
        )
        self._notify(snap)
        return snap

    def _apply(self, actor: Principal, cmd: Command) -> tuple[Receipt, Snapshot, bool]:
        with self.db.transaction() as conn:
            before = self.control.snapshot(actor, cmd.run_id, conn=conn)
            receipt = self.control.submit(actor, cmd, conn=conn)
            if receipt.seq <= before.through_seq:
                return receipt, before, False
            goal = self.goals.read(actor.user_id, cmd.target_id)
            if cmd.kind == "append":
                self.control.invalidate(
                    self.principal(goal.owner_id),
                    cmd.run_id,
                    generation=receipt.generation,
                    requirements_version=receipt.requirements_version,
                    conn=conn,
                )
                conn.execute(
                    """UPDATE organization_decisions SET superseded_at=?
                              WHERE group_id=? AND superseded_at IS NULL""",
                    (int(time.time()), goal.group_id),
                )
            after = self.control.snapshot(actor, cmd.run_id, conn=conn)
            if cmd.kind == "reject":
                validate_decision(conn, goal, before, after.rejections[-1])
            record(conn, goal, after)
            project(conn, after)
            receipt.status = after.status
            return receipt, after, True

    async def submit(self, actor: Principal, cmd: Command) -> Receipt:
        receipt, snap, new = await asyncio.to_thread(self._apply, actor, cmd)
        if new:
            if cmd.kind in ("stop", "pause"):
                await self._cancel(snap.run_id)
            elif cmd.kind == "append":
                # Interrupt only the outgoing revision. A new worker may already hold the run.
                active = self._cancellations.get(snap.run_id)
                if (
                    active
                    and active.external_revision is not None
                    and active.external_revision < snap.requirements_version
                ):
                    active.set()
                    await asyncio.to_thread(active.abort)
            self._notify(snap)
        return receipt

    async def _cancel(self, rid: str) -> None:
        cancel = self._cancellations.get(rid)
        if cancel:
            cancel.set()
            await asyncio.to_thread(cancel.abort)

    async def revoke(self, uid: int, gid: str) -> Snapshot:
        actor = self.principal(uid)

        def withdraw() -> Snapshot:
            with self.db.transaction() as conn:
                snap = self.control.current(actor, "team_task", gid, conn=conn)
                if not snap or not self.goals.allows(uid, gid, "stop"):
                    raise ControlError("forbidden")
                if snap.status not in _FROZEN - {"paused"}:
                    self.control.submit(
                        actor,
                        Command(
                            command_id=new_ulid(),
                            target_id=gid,
                            target_type="team_task",
                            run_id=snap.run_id,
                            generation=snap.generation,
                            kind="stop",
                        ),
                        conn=conn,
                    )
                now = int(time.time())
                conn.execute(
                    "UPDATE organization_goals SET revoked_at=? WHERE group_id=?", (now, gid)
                )
                conn.execute(
                    "UPDATE organization_resources SET revoked_at=? WHERE group_id=?", (now, gid)
                )
                updated = self.control.snapshot(actor, snap.run_id, conn=conn)
                project(conn, updated)
                return updated

        result = await asyncio.to_thread(withdraw)
        await self._cancel(result.run_id)
        return result

    def _notify(self, snap: Snapshot) -> None:
        if self._closing or snap.status in _FROZEN:
            return
        rid = snap.run_id
        if rid in self._running:
            self._wake.add(rid)
        else:
            self._running[rid] = asyncio.create_task(self._worker(snap))

    async def drain(self, actor: Principal, rid: str) -> Snapshot:
        while job := self._running.get(rid):
            await asyncio.shield(job)
        return await asyncio.to_thread(self.control.snapshot, actor, rid)

    async def _worker(self, initial: Snapshot) -> None:
        rid = initial.run_id
        try:
            goal = await asyncio.to_thread(self._load_goal, initial.target_id)
            actor = self.principal(goal.owner_id)
            while True:
                self._wake.discard(rid)
                try:
                    await self._advance(actor, goal, rid)
                except ControlError as exc:
                    if exc.code == "forbidden":
                        # A grant can disappear after selection but before start().
                        # Commit the fence outside the failed dispatch transaction.
                        await asyncio.to_thread(self._recovery.checkpoint, actor, rid)
                    elif exc.code not in ("blocked", "stale", "conflict", "unconfirmed"):
                        raise
                if rid not in self._wake:
                    return
        except Exception:
            logger.exception("Controlled goal dispatcher failed for %s", rid)
        finally:
            self._wake.discard(rid)
            self._running.pop(rid, None)

    def _load_goal(self, gid: str) -> Goal:
        with self.db.connect() as conn:
            row = conn.execute(
                "SELECT owner_id FROM organization_goals WHERE group_id=?", (gid,)
            ).fetchone()
        if not row:
            raise ControlError("not_found")
        return self.goals.read(int(row["owner_id"]), gid)

    def _finish(self, actor: Principal, goal: Goal, snap: Snapshot, reason: str = "") -> None:
        with self.db.transaction() as conn:
            end = self.control.complete(
                actor,
                snap.run_id,
                generation=snap.generation,
                failed=bool(reason),
                requirements_version=snap.requirements_version,
                conn=conn,
            )
            if not reason:
                publish(conn, goal, end)
            project(conn, end, reason)

    def _ask(self, actor: Principal, goal: Goal, snap: Snapshot, node: Node) -> None:
        kind = cast(Literal["prototype", "delivery", "decision", "execution"], node.action)
        text = draft(snap)
        summary = (
            goal.plan.intent.decision
            if kind == "decision"
            else (f"{kind} · v{snap.requirements_version} · SHA256 {digest(text)}\n{text[:280]}")
        )
        if kind != "decision" and not text:
            raise ControlError("blocked")
        with self.db.transaction() as conn:
            latest = self.control.snapshot(actor, snap.run_id, conn=conn)
            if latest.through_seq != snap.through_seq:
                raise ControlError("stale")
            # The approval guards the NEXT action rather than the message that requested it.
            self.control.request(
                actor,
                snap.run_id,
                kind=kind,
                assignee_id=goal.owner_id if kind == "execution" else goal.plan.decider,
                pending_id=f"{snap.run_id}:{node.node_id}",
                summary=summary,
                generation=snap.generation,
                requirements_version=snap.requirements_version,
                conn=conn,
            )
            project(conn, self.control.snapshot(actor, snap.run_id, conn=conn))

    async def _advance(self, actor: Principal, goal: Goal, rid: str) -> None:
        while not self._closing:
            snap = await asyncio.to_thread(self._recovery.checkpoint, actor, rid)
            if self._closing or snap.status != "accepted":
                return
            if snap.steps:
                last = snap.steps[-1]
                if (
                    last.status == "failed"
                    and last.generation == snap.generation
                    and last.requirements_version == snap.requirements_version
                ):
                    await asyncio.to_thread(
                        self._finish, actor, goal, snap, last.evidence or "execution_failed"
                    )
                    return
            if await asyncio.to_thread(hold_for_rules, self.db, self.control, actor, goal, snap):
                return
            done = finished(snap, current_generation=goal.plan.personal_chat)
            approved = {p.pending_id for p in snap.confirmations}
            try:
                nodes = resolve_nodes(goal.plan, snap)
            except ControlError as exc:
                await asyncio.to_thread(self._finish, actor, goal, snap, exc.code)
                return
            node = next(
                (
                    n
                    for n in nodes
                    if n.kind != "Goal"
                    and n.node_id not in done
                    and f"{rid}:{n.node_id}" not in approved
                ),
                None,
            )
            if not node:
                await asyncio.to_thread(self._finish, actor, goal, snap)
                return
            if node.kind == "Human":
                await asyncio.to_thread(self._ask, actor, goal, snap, node)
                return
            if len(snap.steps) >= goal.plan.intent.action_budget:
                await asyncio.to_thread(self._finish, actor, goal, snap, "action_budget")
                return
            if not await self._execute(actor, goal, snap, node):
                return

    async def _execute(self, actor: Principal, goal: Goal, snap: Snapshot, node: Node) -> bool:
        rid = snap.run_id
        step_id = f"{node.node_id}-{snap.generation}-{snap.requirements_version}"
        signal = Cancellation(
            lambda binding: self.control.bind_execution(actor, rid, step_id, binding)
        )
        if node.kind == "Agent" and goal.plan.execution and goal.plan.execution.external:
            signal.external_revision = snap.requirements_version
        self._cancellations[rid] = signal
        heartbeat: asyncio.Task[None] | None = None
        try:
            await asyncio.to_thread(
                self.control.start,
                actor,
                rid,
                step_id=step_id,
                node_id=node.node_id,
                requirements_version=snap.requirements_version,
                generation=snap.generation,
                action=node.action,
                worker_id=self._recovery.worker_id,
            )
            heartbeat = asyncio.create_task(self._recovery.heartbeat(actor, rid, step_id, signal))
            problem = ""
            evidence = ""
            interrupted = False
            try:
                if node.kind == "Agent":
                    prompt = await asyncio.to_thread(context, self.db, goal, snap, node)
                    chunks: list[str] = []

                    def emit(piece: str) -> None:
                        if not signal.is_set() and piece:
                            self.control.write(
                                actor,
                                rid,
                                step_id=step_id,
                                message_id=step_id,
                                speaker_id=node.agent,
                                delta=piece,
                            )
                            chunks.append(piece)

                    if signal.is_set():
                        raise ControlError("stale")
                    # Keep partial or invalid decisions out of the transcript.
                    decision = node.node_id in {"decompose", *REVIEWS}
                    writer = chunks.append if decision else emit
                    text = await self.executor(goal, node, prompt, writer, signal)
                    if goal.plan.execution and (
                        node.node_id in {"synthesis", "revision"} or goal.plan.strategy == "single"
                    ):
                        limit = final_limit(goal.plan.intent.goal, [a.text for a in snap.appends])
                        if limit and len(text.strip()) > limit:
                            raise ControlError("result_too_long")
                    body = "".join(chunks) if chunks else text
                    if not body.strip() or body.strip() != text.strip():
                        raise ControlError("incomplete_output")
                    if node.action == "prototype_draft" and goal.plan.intent.build_contract:
                        parse(body)
                    try:
                        validate_output(goal.plan, node.node_id, body)
                    except ControlError as exc:
                        if exc.code == "review_unresolved":
                            # A valid blocking verdict is still useful feedback.
                            await asyncio.to_thread(emit, body)
                        raise
                    if decision or not chunks:
                        await asyncio.to_thread(emit, body)
                    if signal.is_set():
                        raise ControlError("stale")
                    evidence = "sha256:" + digest(body)
                elif node.action == "contract":
                    evidence = "contract:" + generate(snap).sha256
                elif node.kind == "Tool":
                    evidence = "text_only:" + digest(draft(snap))
                elif node.kind == "Condition":
                    if not draft(snap).strip() or goal.plan.intent.require_evidence:
                        raise ControlError("missing_external_evidence")
                    evidence = "verified_text"
            except asyncio.CancelledError:
                if not signal.is_set():
                    await asyncio.to_thread(
                        self.control.finish, actor, rid, step_id, outcome="unknown"
                    )
                    raise
                interrupted = True
            except Exception as exc:
                problem = exc.code if isinstance(exc, ControlError) else "execution_failed"
                if not isinstance(exc, ControlError):
                    logger.exception("Goal execution failed for %s", step_id)
            cancelled = signal.is_set() or interrupted

            def report() -> Snapshot:
                with self.db.transaction() as conn:
                    current = self.control.snapshot(actor, rid, conn=conn)
                    superseded = (
                        signal.external_revision is not None
                        and current.requirements_version != snap.requirements_version
                    )
                    stopped = current.generation != snap.generation or superseded
                    uncertain = problem == "external_exit_unconfirmed" or (
                        cancelled and (self._closing or not stopped)
                    )
                    result = self.control.finish(
                        actor,
                        rid,
                        step_id,
                        outcome="unknown"
                        if uncertain
                        else ("cancelled" if stopped else ("failed" if problem else "completed")),
                        evidence="interrupted"
                        if uncertain
                        else ("cancelled" if stopped else problem or evidence),
                        conn=conn,
                    )
                    project(conn, result)
                    return result

            after = await asyncio.to_thread(report)
            if after.status != "accepted":
                return False
            if problem and after.requirements_version == snap.requirements_version:
                await asyncio.to_thread(self._finish, actor, goal, after, problem)
                return False
            return True
        finally:
            if heartbeat:
                heartbeat.cancel()
                await asyncio.gather(heartbeat, return_exceptions=True)
            self._cancellations.pop(rid, None)
