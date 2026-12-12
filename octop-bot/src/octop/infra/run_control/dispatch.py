"""Lease/launch checks, executor reports and explicit recovery of uncertain operations."""

from __future__ import annotations

from typing import Any

from octop.infra.db.repos._base import now_ts
from octop.infra.utils.ulid import new_ulid

from .commands import FROZEN, TERMINAL, Commands, cancel_claims, refresh_status
from .contracts import ControlError, Event, Outcome, Principal, Snapshot, Step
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

    def _check(
        self, state: State, node_id: str | None, generation: int, requirements_version: int
    ) -> None:
        snap = state.view
        if snap.status in FROZEN | TERMINAL | {"paused"}:
            raise ControlError("blocked")
        if snap.generation != generation or snap.requirements_version != requirements_version:
            raise ControlError("stale")
        if any(node_id is None or not p.node_id or p.node_id == node_id for p in snap.pending):
            raise ControlError("blocked")
        for item in snap.confirmations:
            if (
                (node_id is None or not item.node_id or item.node_id == node_id)
                and item.expires_at
                and item.expires_at <= now_ts()
            ):
                raise ControlError("stale")
        for origin in state.origins:
            if node_id is None or not origin.node_id or origin.node_id == node_id:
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
                lease_until=now_ts() + lease_seconds,
                operation_id=operation_id or step_id,
            )
            for old in snap.steps.copy():
                if old.step_id == step_id or old.operation_id == step.operation_id:
                    if old.status != "claimed" or old.lease_until > now_ts():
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
                    or step.lease_until <= now_ts()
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
            for requirement in snap.appends:
                if not requirement.applied_step_id:
                    requirement.applied_step_id = step_id
            state.origins = [o for o in state.origins if o.node_id and o.node_id != node_id]
            refresh_status(snap)
            state.emit(db, "started", step_id=step_id)
            return step

    def write(
        self,
        actor: Principal,
        run_id: str,
        *,
        step_id: str,
        message_id: str,
        speaker_id: str,
        delta: str,
        conn: Any = None,
    ) -> Event:
        with self.transaction(conn) as db:
            state = self.load(db, actor, run_id, "write_output")
            step = _find(state.view, step_id)
            if step.status != "running" or step.generation != state.view.generation:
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

    def recover(self, actor: Principal, run_id: str, *, conn: Any = None) -> Snapshot:
        """Call when the dispatcher is lost. Never infer completion from a new process."""
        with self.transaction(conn) as db:
            state = self.load(db, actor, run_id, "recover")
            snap = state.view
            interrupted = [s for s in snap.steps if s.status == "running"]
            if interrupted:
                _freeze(snap)
                for step in interrupted:
                    step.status = "unknown"
                state.emit(db, "interrupted")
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
