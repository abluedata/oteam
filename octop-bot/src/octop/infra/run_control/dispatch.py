"""Lease/launch checks, executor reports and explicit recovery of uncertain operations."""

from __future__ import annotations

from typing import Any

from octop.infra.db.lease import LEASE_SECONDS, unix_now_sql
from octop.infra.db.repos._base import now_ts
from octop.infra.db.repos.run_control import ControlRepo
from octop.infra.utils.ulid import new_ulid

from .commands import FROZEN, TERMINAL, Commands, cancel_claims, refresh_status
from .contracts import (
    ControlError,
    Event,
    ExecutionBinding,
    ExpertQuestion,
    Outcome,
    Principal,
    Snapshot,
    Step,
)
from .journal import State


def _find(snap: Snapshot, step_id: str) -> Step:
    for step in snap.steps:
        if step.step_id == step_id:
            return step
    raise ControlError("not_found")


def _freeze(snap: Snapshot) -> None:
    if snap.status not in FROZEN:
        snap.generation += 1
    cancel_claims(snap)
    snap.status = "stop_unconfirmed"


class RunControl(Commands):
    """A claim may expire before launch. Once started, a step is never leased out again."""

    def lease_time(self, db: ControlRepo) -> int:
        """Use one authoritative database clock across different server processes."""
        return int(db.conn.execute("SELECT " + unix_now_sql(self.pool.dialect)).fetchone()[0])

    def renew(self, actor: Principal, run_id: str, step_id: str, worker_id: str) -> bool:
        """A heartbeat may extend only a live lease. It cannot resurrect lost work."""
        with self.transaction() as db:
            state = self.load(db, actor, run_id, "finish")
            snap = state.view
            step = _find(snap, step_id)
            now = self.lease_time(db)
            if (
                not worker_id
                or step.claim_id != worker_id
                or step.status != "running"
                or step.generation != snap.generation
                or step.lease_until <= now
            ):
                return False
            self.require(actor, snap.target_type, snap.target_id, step.action)
            step.lease_until = now + LEASE_SECONDS
            db.update(run_id, state.model_dump_json())
            return True

    def _check(
        self, state: State, node_id: str | None, generation: int, requirements_version: int
    ) -> None:
        snap = state.view
        if (
            snap.question
            or snap.review_required
            or snap.rejected
            or snap.status in FROZEN | TERMINAL | {"paused"}
        ):
            raise ControlError("blocked")
        if snap.generation != generation or snap.requirements_version != requirements_version:
            raise ControlError("stale")
        if any(node_id is None or not p.node_id or p.node_id == node_id for p in snap.pending):
            raise ControlError("blocked")
        for item in snap.confirmations:
            if (
                (
                    node_id is None
                    or not item.node_id
                    or item.node_id == node_id
                    or (snap.target_type == "team_task" and item.kind == "decision")
                )
                and item.expires_at
                and item.expires_at <= now_ts()
            ):
                raise ControlError("stale")
        for origin in state.origins:
            # A team rule is a prerequisite of the draft, not an executable node.
            if (
                node_id is None
                or not origin.node_id
                or origin.node_id == node_id
                or (snap.target_type == "team_task" and origin.action == "confirm_decision")
            ):
                self.require(origin.actor, snap.target_type, snap.target_id, origin.action)

    def claim(
        self,
        actor: Principal,
        run_id: str,
        *,
        step_id: str,
        node_id: str,
        generation: int,
        requirements_version: int,
        action: str = "execute",
        operation_id: str = "",
        lease_seconds: int = 30,
        conn: Any = None,
    ) -> Step:
        """Reserve a planned action before handing it to a different worker."""
        if lease_seconds <= 0:
            raise ControlError("invalid")
        with self.transaction(conn) as db:
            state = self.load(db, actor, run_id, action)
            self._check(state, node_id, generation, requirements_version)
            snap = state.view
            step = Step(
                step_id=step_id,
                node_id=node_id,
                action=action,
                generation=generation,
                requirements_version=requirements_version,
                status="claimed",
                claim_id=new_ulid(),
                lease_until=self.lease_time(db) + lease_seconds,
                operation_id=operation_id or step_id,
            )
            for old in snap.steps.copy():
                if old.step_id == step_id or old.operation_id == step.operation_id:
                    if old.status != "claimed" or old.lease_until > self.lease_time(db):
                        raise ControlError("conflict")
                    snap.steps.remove(old)
            snap.steps.append(step)
            state.emit(db, "claimed", step_id=step_id)
            return step

    def start(
        self,
        actor: Principal,
        run_id: str,
        *,
        step_id: str,
        node_id: str,
        generation: int,
        requirements_version: int,
        action: str = "execute",
        operation_id: str = "",
        claim_id: str = "",
        worker_id: str = "",
        conn: Any = None,
    ) -> Step:
        """Final dispatch point. Call immediately before launching, never when queuing work."""
        with self.transaction(conn) as db:
            state = self.load(db, actor, run_id, action)
            self._check(state, node_id, generation, requirements_version)
            snap = state.view
            if claim_id:
                step = _find(snap, step_id)
                if (
                    step.status != "claimed"
                    or step.claim_id != claim_id
                    or step.lease_until <= self.lease_time(db)
                    or step.node_id != node_id
                    or step.action != action
                    or (operation_id and step.operation_id != operation_id)
                ):
                    raise ControlError("stale")
                step.status = "running"
                step.claim_id = ""
                step.lease_until = 0
            else:
                step = Step(
                    step_id=step_id,
                    node_id=node_id,
                    generation=generation,
                    requirements_version=requirements_version,
                    status="running",
                    action=action,
                    operation_id=operation_id or step_id,
                )
                if any(
                    s.step_id == step_id or s.operation_id == step.operation_id for s in snap.steps
                ):
                    raise ControlError("conflict")
                snap.steps.append(step)
            step.started_at = now_ts()
            if worker_id:
                step.claim_id = worker_id
                step.lease_until = self.lease_time(db) + LEASE_SECONDS
            for requirement in snap.appends:
                if not requirement.applied_step_id:
                    requirement.applied_step_id = step_id
            # Named rule decisions remain an authority for later nodes and finalization.
            state.origins = [o for o in state.origins if o.node_id and o.node_id != node_id]
            refresh_status(snap)
            state.emit(db, "started", step_id=step_id)
            return step

    def bind_execution(
        self, actor: Principal, run_id: str, step_id: str, binding: ExecutionBinding
    ) -> None:
        """Fence a single transport binding before sending this revision's prompt."""
        with self.transaction() as db:
            state = self.load(db, actor, run_id, "write_output")
            step = _find(state.view, step_id)
            self._check(state, step.node_id, step.generation, step.requirements_version)
            if (
                step.status != "running"
                or step.execution
                or (step.lease_until and step.lease_until <= self.lease_time(db))
            ):
                raise ControlError("stale")
            self.require(actor, state.view.target_type, state.view.target_id, step.action)
            step.execution = binding
            state.emit(db, "evidence", step_id=step_id)

    def write(
        self,
        actor: Principal,
        run_id: str,
        *,
        step_id: str,
        message_id: str,
        speaker_id: str,
        delta: str,
        requirements_version: int | None = None,
        conn: Any = None,
    ) -> Event:
        with self.transaction(conn) as db:
            state = self.load(db, actor, run_id, "write_output")
            step = _find(state.view, step_id)
            if (
                step.status != "running"
                or requirements_version not in (None, state.view.requirements_version)
                or step.generation != state.view.generation
                or (step.lease_until and step.lease_until <= self.lease_time(db))
            ):
                raise ControlError("stale")
            if not delta or not message_id.strip() or not speaker_id.strip():
                raise ControlError("invalid")
            return state.emit(
                db,
                "delta",
                step_id=step_id,
                message_id=message_id,
                speaker_id=speaker_id,
                delta=delta,
            )

    def finish(
        self,
        actor: Principal,
        run_id: str,
        step_id: str,
        *,
        outcome: Outcome = "completed",
        evidence: str = "",
        question: ExpertQuestion | None = None,
        conn: Any = None,
    ) -> Snapshot:
        """Late reports may add evidence. Only reconciliation clears an unknown result."""
        with self.transaction(conn) as db:
            state = self.load(db, actor, run_id, "finish")
            snap = state.view
            step = _find(snap, step_id)
            if step.status == "unknown":
                if evidence and evidence != step.evidence:
                    step.evidence = evidence
                    state.emit(db, "evidence", step_id=step_id)
                return state.output(db)
            if step.status != "running" or outcome not in (
                "completed",
                "failed",
                "cancelled",
                "unknown",
            ):
                raise ControlError("conflict")
            if step.lease_until and step.lease_until <= self.lease_time(db):
                outcome = "unknown"
            step.claim_id = ""
            step.lease_until = 0
            if (
                question
                and outcome == "completed"
                and step.generation == snap.generation
                and step.requirements_version == snap.requirements_version
                and snap.status == "running"
            ):
                snap.question = question
            step.status = outcome
            step.evidence = evidence
            if outcome == "unknown":
                _freeze(snap)
            else:
                step.finished_at = now_ts()
            refresh_status(snap)
            state.emit(db, outcome, step_id=step_id)
            return state.output(db)

    def complete(
        self,
        actor: Principal,
        run_id: str,
        *,
        generation: int,
        failed: bool = False,
        requirements_version: int | None = None,
        conn: Any = None,
    ) -> Snapshot:
        with self.transaction(conn) as db:
            state = self.load(db, actor, run_id, "complete")
            snap = state.view
            if generation != snap.generation or requirements_version not in (
                None,
                snap.requirements_version,
            ):
                raise ControlError("stale")
            if snap.status in TERMINAL | FROZEN | {"paused"} or any(
                s.status in ("running", "claimed", "unknown") for s in snap.steps
            ):
                raise ControlError("blocked")
            if not failed:
                # Acceptance may lead straight to publication without another start().
                self._check(state, None, generation, snap.requirements_version)
                if any(not a.applied_step_id for a in snap.appends):
                    raise ControlError("blocked")
            snap.status = "failed" if failed else "completed"
            state.emit(db, "run_finished")
            return state.output(db)

    def recover(
        self, actor: Principal, run_id: str, *, lost_worker: str = "", conn: Any = None
    ) -> Snapshot:
        """Reclaim unlaunched plans. Fence lost actions without stealing a live worker's turn."""
        with self.transaction(conn) as db:
            state = self.load(db, actor, run_id, "recover")
            snap = state.view
            now = self.lease_time(db)
            interrupted = [
                s
                for s in snap.steps
                if s.status == "running"
                and (s.lease_until <= now or (lost_worker and s.claim_id == lost_worker))
            ]
            if interrupted:
                _freeze(snap)
                for step in interrupted:
                    step.status = "unknown"
                    step.lease_until = 0
                    step.claim_id = ""
                state.emit(db, "interrupted")
            elif any(s.status == "claimed" and s.lease_until <= now for s in snap.steps):
                snap.steps = [s for s in snap.steps if s.status != "claimed" or s.lease_until > now]
                state.emit(db, "claim_expired")
            self.freeze_revoked(db, state)
            if snap.status == "accepted":
                self._check(state, None, snap.generation, snap.requirements_version)
            return state.output(db)

    def reconcile(
        self,
        actor: Principal,
        run_id: str,
        step_id: str,
        *,
        outcome: Outcome,
        evidence: str,
        conn: Any = None,
    ) -> Snapshot:
        with self.transaction(conn) as db:
            state = self.load(db, actor, run_id, "reconcile")
            snap = state.view
            step = _find(snap, step_id)
            if (
                step.status != "unknown"
                or not evidence.strip()
                or outcome not in ("completed", "cancelled", "failed")
            ):
                raise ControlError("invalid")
            step.status = outcome
            step.finished_at = now_ts()
            step.evidence = evidence
            refresh_status(snap)
            state.emit(db, "reconciled", step_id=step_id)
            return state.output(db)
