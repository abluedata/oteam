"""Advance a controlled team goal at actual model and approval boundaries."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable

from octop.infra.db.lease import RECONCILE_SECONDS
from octop.infra.db.pool import DatabasePool
from octop.infra.run_control import Command, ControlError, Principal, Receipt, RunControl, Snapshot
from octop.infra.run_control.contracts import ExecutionBinding
from octop.infra.utils.ulid import new_ulid
from octop.infra.workspaces.assignment_copy import AssignmentWorkspace, open_assignment
from octop.infra.workspaces.delegation import set_delegation

from .adaptive import REVIEWS, ready_batch, resolve_nodes, validate_output
from .decisions import ask_for_decision, hold_for_rules, project, publish, record, validate_decision
from .execution import Cancellation, DraftExecutor, Executor, context, digest, draft, finished
from .expert_sessions import ExpertSessions
from .goals import Goal, Goals, IntakeTransaction, NewGoal
from .personal_actions import PersonalAction
from .personal_experts import verify_bound_runner
from .personal_questions import expert_question
from .project_engines import prepare_project_engine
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
        sessions: ExpertSessions | None = None,
    ):
        self.db = db
        self.goals = Goals(db)
        self.sessions = sessions
        self.executor = executor or DraftExecutor(db, sessions)
        self.device_check = device_check
        self.control = RunControl(db, self._allows)
        self._running: dict[str, asyncio.Task[None]] = {}
        self._wake: set[str] = set()
        self._cancellations: dict[str, list[Cancellation]] = {}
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
            signals = [signal for batch in self._cancellations.values() for signal in batch]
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
        engine = None
        if bind_personal_chat is None and isinstance(self.executor, DraftExecutor):
            engine = await prepare_project_engine(self.db, uid, request)
        snap = await asyncio.to_thread(
            self.goals.intake,
            self.principal(uid),
            request,
            bind_personal_chat=bind_personal_chat,
            project_engine=engine,
        )
        self._notify(snap)
        return snap

    def _apply(
        self, actor: Principal, cmd: Command, action: PersonalAction | None = None
    ) -> tuple[Receipt, Snapshot, bool]:
        with self.db.transaction() as conn:
            before = self.control.snapshot(actor, cmd.run_id, conn=conn)
            if action:
                action.validate_change(IntakeTransaction(self.db.dialect, conn), before, cmd)
            receipt = self.control.submit(
                actor,
                cmd,
                conn=conn,
                materials=action.materials if action else "",
                interrupt=bool(action and action.interrupt),
            )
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

    async def submit(
        self, actor: Principal, cmd: Command, *, action: PersonalAction | None = None
    ) -> Receipt:
        receipt, snap, new = await asyncio.to_thread(self._apply, actor, cmd, action)
        if new:
            if cmd.kind in ("stop", "pause"):
                await self._cancel(snap.run_id)
            elif cmd.kind == "append" and (not action or action.interrupt):
                # Interrupt only the outgoing revision. A new worker may already hold the run.
                try:
                    await self._cancel(snap.run_id, before_revision=snap.requirements_version)
                except Exception:
                    # The new version has committed. Keep the old step running until exit is known.
                    logger.warning("Run %s interruption unconfirmed", snap.run_id, exc_info=True)
            self._notify(snap)
        return receipt

    def workspace_activity(self, rid: str) -> dict[str, tuple[int, str]]:
        # Each worker replaces its tuple under the workspace lock. Readers
        # can snapshot the counts without retaining tool arguments or results.
        return {
            signal.step_id: signal.workspace_activity
            for signal in self._cancellations.get(rid, [])
            if not signal.is_set() and signal.workspace_activity[0]
        }

    async def _cancel(self, rid: str, *, before_revision: int | None = None) -> None:
        active = [
            signal
            for signal in self._cancellations.get(rid, [])
            if before_revision is None
            or (signal.external_revision is not None and signal.external_revision < before_revision)
        ]
        for signal in active:
            signal.set()
        await asyncio.gather(*(asyncio.to_thread(signal.abort) for signal in active))

    async def set_workspace_delegation(self, uid: int, wid: str, enabled: bool) -> bool:
        active = [
            signal
            for batch in self._cancellations.values()
            for signal in batch
            if not enabled
            and signal.workspace
            and signal.workspace.owner == uid
            and signal.workspace.owns_workspace(wid)
        ]
        result = await asyncio.to_thread(set_delegation, self.db, uid, wid, enabled)
        for signal in active:
            signal.workspace_revoked = True
            signal.set()
        await asyncio.gather(*(asyncio.to_thread(signal.abort) for signal in active))
        return result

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

    async def _finish(self, actor: Principal, goal: Goal, snap: Snapshot, reason: str = "") -> None:
        grants = goal.plan.active_workspace_grants
        report = ""
        copy: AssignmentWorkspace | None = None
        if grants and not reason:
            copy = open_assignment(self.db, goal.owner_id, grants, snap)
            async with copy.scope():
                try:
                    report = await asyncio.to_thread(self._complete, actor, goal, snap, "", copy)
                except ControlError as exc:
                    if exc.code != "workspace_revoked":
                        raise
                    reason = exc.code
        if not grants or reason:
            await asyncio.to_thread(self._complete, actor, goal, snap, reason)
        if self.sessions and goal.plan.personal_chat:
            text = "\n\n".join(filter(None, [report, draft(snap)]))
            await self.sessions.report(self.db, goal, snap, None if reason else text)
        if copy and not reason:
            await asyncio.to_thread(copy.release_merged_copy)

    def _complete(
        self,
        actor: Principal,
        goal: Goal,
        snap: Snapshot,
        reason: str,
        copy: AssignmentWorkspace | None = None,
    ) -> str:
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
            return copy.merge() if copy else ""

    async def _advance(self, actor: Principal, goal: Goal, rid: str) -> None:
        while not self._closing:
            snap = await asyncio.to_thread(self._recovery.checkpoint, actor, rid)
            if self._closing or snap.status != "accepted":
                return
            failed = next(
                (
                    step
                    for step in snap.steps
                    if step.status == "failed"
                    and step.generation == snap.generation
                    and step.requirements_version == snap.requirements_version
                ),
                None,
            )
            if failed:
                await self._finish(actor, goal, snap, failed.evidence or "execution_failed")
                return
            if await asyncio.to_thread(hold_for_rules, self.db, self.control, actor, goal, snap):
                return
            done = finished(snap, current_generation=goal.plan.personal_chat)
            approved = {p.pending_id for p in snap.confirmations}
            try:
                pending = [
                    n
                    for n in resolve_nodes(goal.plan, snap)
                    if n.kind != "Goal"
                    and n.node_id not in done
                    and f"{rid}:{n.node_id}" not in approved
                ]
                batch = ready_batch(pending, done)
                if any(g.mode == "write" for g in goal.plan.active_workspace_grants):
                    batch = batch[:1]
            except ControlError as exc:
                await self._finish(actor, goal, snap, exc.code)
                return
            if not batch:
                await self._finish(actor, goal, snap)
                return
            if batch[0].kind == "Human":
                await asyncio.to_thread(ask_for_decision, self.control, actor, goal, snap, batch[0])
                return
            if len(snap.steps) + len(batch) > goal.plan.intent.action_budget:
                await self._finish(actor, goal, snap, "action_budget")
                return
            await self._dispatch(actor, goal, snap, batch)

    async def _dispatch(
        self, actor: Principal, goal: Goal, snap: Snapshot, batch: list[Node]
    ) -> None:
        rid = snap.run_id
        jobs = [
            (node, f"{node.node_id}-{snap.generation}-{snap.requirements_version}")
            for node in batch
        ]

        def start() -> None:
            # Reserve the whole ready set atomically before any model receives work.
            with self.db.transaction() as conn:
                for node, step_id in jobs:
                    self.control.start(
                        actor,
                        rid,
                        step_id=step_id,
                        node_id=node.node_id,
                        requirements_version=snap.requirements_version,
                        generation=snap.generation,
                        action=node.action,
                        worker_id=self._recovery.worker_id,
                        conn=conn,
                    )

        def cancellation(node: Node, step_id: str) -> Cancellation:
            def bind(binding: ExecutionBinding) -> None:
                verify_bound_runner(self.db, goal, node.agent, binding.runner)
                self.control.bind_execution(actor, rid, step_id, binding)

            signal = Cancellation(bind)
            signal.step_id = step_id
            if grants := goal.plan.active_workspace_grants:
                signal.workspace = open_assignment(self.db, goal.owner_id, grants, snap)
            if node.kind == "Agent" and (goal.plan.execution or goal.plan.project_engine):
                signal.external_revision = snap.requirements_version
            return signal

        signals = self._cancellations[rid] = [cancellation(*job) for job in jobs]
        try:
            await asyncio.to_thread(start)
            results = await asyncio.gather(
                *(
                    self._execute(actor, goal, snap, node, step_id, signal)
                    for (node, step_id), signal in zip(jobs, signals, strict=True)
                ),
                return_exceptions=True,
            )
            for result in results:
                if isinstance(result, BaseException):
                    raise result
        finally:
            self._cancellations.pop(rid, None)

    async def _execute(
        self,
        actor: Principal,
        goal: Goal,
        snap: Snapshot,
        node: Node,
        step_id: str,
        signal: Cancellation,
    ) -> None:
        rid = snap.run_id
        heartbeat = asyncio.create_task(self._recovery.heartbeat(actor, rid, step_id, signal))
        try:
            problem = ""
            evidence = ""
            interrupted = False
            try:
                if node.kind == "Agent":
                    if signal.workspace:
                        if node.node_id == "decompose" or goal.plan.strategy == "single":
                            async with signal.workspace.scope():
                                await asyncio.to_thread(signal.workspace.prepare)
                        else:
                            await asyncio.to_thread(signal.workspace.root)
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
                                requirements_version=snap.requirements_version
                                if goal.plan.personal_chat
                                else None,
                            )
                            chunks.append(piece)

                    if signal.is_set():
                        raise ControlError("stale")
                    # Keep partial or invalid decisions out of the transcript.
                    decision = node.node_id in {"decompose", "review", *REVIEWS}
                    writer = chunks.append if decision else emit
                    text = await self.executor(goal, node, prompt, writer, signal)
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
            if signal.workspace_revoked:
                problem = "workspace_revoked"
            cancelled = (signal.is_set() or interrupted) and not signal.workspace_revoked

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
                    question = (
                        expert_question(goal, snap, step_id, node, body)
                        if not (stopped or problem or cancelled or node.kind != "Agent")
                        else None
                    )
                    result = self.control.finish(
                        actor,
                        rid,
                        step_id,
                        question=question,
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

            await asyncio.to_thread(report)
        finally:
            heartbeat.cancel()
            await asyncio.gather(heartbeat, return_exceptions=True)
