"""Apply command intent under one database lock, shared with execution dispatch."""

from __future__ import annotations

import hashlib
import json
from typing import Any

from octop.infra.db.repos._base import now_ts
from octop.infra.db.repos.run_control import ControlRepo
from octop.infra.utils.ulid import new_ulid

from .contracts import (
    Append,
    Command,
    ControlError,
    Pending,
    PendingKind,
    Principal,
    Receipt,
    Rejection,
    Snapshot,
)
from .journal import Journal, Origin, State

FROZEN = {"stopping", "stop_unconfirmed", "stopped"}
TERMINAL = {"completed", "failed"}
CONFIRMS = {
    "confirm_prototype": "prototype",
    "authorize_execution": "execution",
    "confirm_decision": "decision",
    "accept_delivery": "delivery",
}


APPROVAL = {ticket: action for action, ticket in CONFIRMS.items()}


def _digest(data: object) -> str:
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()


def _existing(db: ControlRepo, actor: Principal, command_id: str, digest: str) -> Receipt | None:
    row = db.receipt(actor.computer_id, actor.user_id, command_id)
    if not row:
        return None
    if row["device_id"] != actor.device_id:
        raise ControlError("forbidden")
    if row["digest"] != digest:
        raise ControlError("conflict")
    return Receipt.model_validate_json(row["receipt_json"])


def _receive(
    db: ControlRepo,
    state: State,
    actor: Principal,
    kind: str,
    key: str,
    digest: str,
    *,
    text: str = "",
    pending: Pending | None = None,
    reviewed_appends: list[str] | None = None,
) -> Receipt:
    snap = state.view
    receipt = Receipt(
        target_type=snap.target_type,
        target_id=snap.target_id,
        run_id=snap.run_id,
        generation=snap.generation,
        requirements_version=snap.requirements_version,
        status=snap.status,
        command_id=key,
        kind=kind,
        received_at=now_ts(),
        seq=snap.through_seq + 1,
    )
    if not db.receive(
        actor.computer_id,
        actor.user_id,
        key,
        actor.device_id,
        snap.run_id,
        digest,
        receipt.model_dump_json(),
    ):
        raise ControlError("conflict")
    state.emit(
        db,
        kind,
        command_id=key,
        pending=pending,
        delta=text,
        reviewed_appends=reviewed_appends or [],
        message_id=new_ulid() if text else "",
        speaker_id=f"user:{actor.user_id}" if text else "",
    )
    return receipt


def cancel_claims(snap: Snapshot) -> None:
    # A claim has never been handed to a running executor. Keep cancellation in the event
    # history and free its stable step ID for planning again under the new version.
    snap.steps = [step for step in snap.steps if step.status != "claimed"]


def refresh_status(snap: Snapshot) -> None:
    running = any(s.status == "running" for s in snap.steps)
    if any(s.status == "unknown" for s in snap.steps):
        snap.status = "stop_unconfirmed"
    elif snap.status in FROZEN:
        snap.status = "stopping" if running else "stopped"
    elif snap.status != "paused" and snap.status not in TERMINAL:
        snap.status = (
            "running"
            if running
            else ("waiting" if snap.pending or snap.rejected or snap.question else "accepted")
        )


def _reopen(state: State) -> None:
    snap = state.view
    snap.pending.extend(snap.confirmations)
    snap.confirmations.clear()
    for item in snap.pending:
        item.revision += 1
        item.requirements_version = snap.requirements_version
        item.confirmed_at = 0
    state.origins = [o for o in state.origins if o.action not in CONFIRMS]


def _ticket(state: State, actor: Principal, command: Command) -> Pending:
    snap = state.view
    item = next(
        (
            p
            for p in snap.pending
            if p.pending_id == command.pending_id and p.seat_id == command.seat_id
        ),
        None,
    )
    if item is None or item.revision != command.revision:
        raise ControlError("stale")
    if command.kind == "reject":
        if command.requirements_version != snap.requirements_version:
            raise ControlError("stale")
    elif item.kind != CONFIRMS[command.kind]:
        raise ControlError("stale")
    if item.assignee_id != actor.user_id:
        raise ControlError("forbidden")
    if (
        item.expires_at and item.expires_at <= now_ts()
    ) or item.requirements_version != snap.requirements_version:
        raise ControlError("stale")
    return item


class Commands(Journal):
    def revoked_origins(self, state: State) -> list[Origin]:
        """Only unused decisions, amendments and wakeups can require owner review."""
        snap = state.view
        return [
            o
            for o in state.origins
            if (o.action in CONFIRMS or o.action in {"append", "resume"})
            and not self.authorize(o.actor, snap.target_type, snap.target_id, o.action)
        ]

    def freeze_revoked(self, db: ControlRepo, state: State) -> bool:
        """Fence invalid unused grants, leaving any live or uncertain step to settle."""
        snap = state.view
        if snap.status in TERMINAL:
            return False
        revoked = self.revoked_origins(state)
        if not revoked:
            return False
        # Historical origin records group amendments by principal. The receipt
        # identifies exactly which unconsumed texts belong to the withdrawn grant.
        required = set(snap.review_append_ids)
        for origin in revoked:
            if origin.action != "append":
                continue
            for item in snap.appends:
                if item.applied_step_id:
                    continue
                row = db.receipt(origin.actor.computer_id, origin.actor.user_id, item.command_id)
                if (
                    row
                    and row["run_id"] == snap.run_id
                    and row["device_id"] == origin.actor.device_id
                ):
                    required.add(item.command_id)
        snap.review_append_ids = [a.command_id for a in snap.appends if a.command_id in required]
        snap.review_required = True
        snap.generation += 1
        cancel_claims(snap)
        _reopen(state)
        state.origins = [o for o in state.origins if o not in revoked and o.action != "resume"]
        snap.status = "stopping"
        refresh_status(snap)
        state.emit(db, "authorization_revoked")
        return True

    def _review(self, db: ControlRepo, state: State, actor: Principal, command: Command) -> None:
        """Desktop-only adoption never satisfies a reopened human approval."""
        snap = state.view
        if actor.device_id:
            raise ControlError("forbidden")
        creator = db.conn.execute(
            "SELECT user_id FROM control_commands WHERE run_id=? ORDER BY id LIMIT 1",
            (snap.run_id,),
        ).fetchone()
        if not creator or creator["user_id"] != actor.user_id:
            raise ControlError("forbidden")
        if sorted(command.reviewed_appends) != sorted(snap.review_append_ids):
            raise ControlError("unconfirmed")
        if snap.review_append_ids:
            self.require(actor, snap.target_type, snap.target_id, "append")
            state.gate(actor, "append")
        snap.review_required = False
        snap.review_append_ids.clear()

    def create(
        self,
        actor: Principal,
        target_type: str,
        target_id: str,
        *,
        run_id: str = "",
        command_id: str = "",
        text: str = "",
        pending: Pending | None = None,
        conn: Any = None,
    ) -> Snapshot:
        with self.transaction(conn) as db:
            self.require(actor, target_type, target_id, "create")
            self.require(actor, target_type, target_id, "read")
            digest = _digest(
                [
                    "create",
                    target_type,
                    target_id,
                    run_id,
                    text,
                    pending.model_dump() if pending else None,
                ]
            )
            raw = db.current(actor.computer_id, target_type, target_id)
            if command_id and (prior := _existing(db, actor, command_id, digest)):
                return self.load(db, actor, prior.run_id, "read").output(db)
            if raw:
                current = State.model_validate_json(raw)
                if not command_id and (not run_id or current.view.run_id == run_id):
                    return current.output(db)
                if current.view.status not in TERMINAL:
                    raise ControlError("conflict")
                db.archive(current.view.run_id)
            snap = Snapshot(
                target_type=target_type,
                target_id=target_id,
                run_id=run_id or new_ulid(),
                stream_id=new_ulid(),
            )
            if pending is not None:
                snap.pending.append(
                    pending.model_copy(update={"requirements_version": 1, "confirmed_at": 0})
                )
                snap.status = "waiting"
            state = State(view=snap)
            state.gate(actor, "create")
            if not db.insert(
                actor.computer_id, snap.run_id, target_type, target_id, state.model_dump_json()
            ):
                # Two PostgreSQL producers can race to open the first run for a target.
                if command_id and (prior := _existing(db, actor, command_id, digest)):
                    return self.load(db, actor, prior.run_id, "read").output(db)
                raise ControlError("conflict")
            _receive(
                db,
                state,
                actor,
                "create",
                command_id or new_ulid(),
                digest,
                text=text,
                pending=pending,
            )
            return state.output(db)

    def request(
        self,
        actor: Principal,
        run_id: str,
        *,
        kind: PendingKind,
        summary: str,
        assignee_id: int,
        pending_id: str = "",
        seat_id: str = "owner",
        expires_at: int = 0,
        node_id: str = "",
        generation: int | None = None,
        requirements_version: int | None = None,
        conn: Any = None,
    ) -> Pending:
        with self.transaction(conn) as db:
            state = self.load(db, actor, run_id, "request")
            snap = state.view
            if snap.rejected or snap.status in FROZEN | TERMINAL | {"paused"}:
                raise ControlError("blocked")
            if generation not in (None, snap.generation) or requirements_version not in (
                None,
                snap.requirements_version,
            ):
                raise ControlError("stale")
            ticket = Pending(
                kind=kind,
                summary=summary,
                assignee_id=assignee_id,
                pending_id=pending_id or new_ulid(),
                seat_id=seat_id,
                expires_at=expires_at,
                node_id=node_id,
                requirements_version=snap.requirements_version,
            )
            ticket.revision = state.retired.get(ticket.pending_id, 0) + 1
            for collection in (snap.pending, snap.confirmations):
                for old in collection.copy():
                    if old.pending_id == ticket.pending_id and old.seat_id == seat_id:
                        ticket.revision = old.revision + 1
                        collection.remove(old)
            snap.pending.append(ticket)
            refresh_status(snap)
            state.emit(db, "pending", pending=ticket)
            return ticket

    def invalidate(
        self,
        actor: Principal,
        run_id: str,
        *,
        generation: int,
        requirements_version: int,
        conn: Any = None,
    ) -> Snapshot:
        """Retire obsolete draft decisions atomically with a caller's document replacement."""
        with self.transaction(conn) as db:
            state = self.load(db, actor, run_id, "request")
            snap = state.view
            if generation != snap.generation or requirements_version != snap.requirements_version:
                raise ControlError("stale")
            for item in (*snap.pending, *snap.confirmations):
                state.retired[item.pending_id] = max(
                    item.revision, state.retired.get(item.pending_id, 0)
                )
            snap.pending.clear()
            snap.confirmations.clear()
            state.origins = [o for o in state.origins if o.action not in CONFIRMS]
            cancel_claims(snap)
            refresh_status(snap)
            state.emit(db, "invalidated")
            return state.output(db)

    def submit(
        self,
        actor: Principal,
        command: Command,
        *,
        conn: Any = None,
        materials: str = "",
        interrupt: bool = False,
    ) -> Receipt:
        with self.transaction(conn) as db:
            state = self.load(db, actor, command.run_id, command.kind)
            snap = state.view
            if (command.target_type, command.target_id) != (snap.target_type, snap.target_id):
                raise ControlError("forbidden")
            digest = _digest(
                [command.model_dump(), materials] if materials else command.model_dump()
            )
            if interrupt:
                digest = _digest([digest, "interrupt"])
            if prior := _existing(db, actor, command.command_id, digest):
                if command.kind == "reject":
                    prior_item = next(
                        r
                        for r in snap.rejections
                        if r.command_id == command.command_id and r.assignee_id == actor.user_id
                    )
                    self.require(actor, snap.target_type, snap.target_id, APPROVAL[prior_item.kind])
                return prior
            kind = command.kind
            if snap.status in TERMINAL:
                raise ControlError("blocked")
            if command.reviewed_appends and (kind != "resume" or not snap.review_required):
                raise ControlError("invalid")
            if command.generation != snap.generation and not (
                kind == "append"
                and snap.status in FROZEN
                and command.generation + 1 == snap.generation
            ):
                raise ControlError("stale")
            if kind not in ("stop", "append") and command.requirements_version not in (
                None,
                snap.requirements_version,
            ):
                raise ControlError("stale")
            if kind in ("append", "reply") and not command.text.strip():
                raise ControlError("invalid")
            if kind not in ("append", "reply") and command.text:
                raise ControlError("invalid")
            pending = None
            if snap.rejected and kind not in {"append", "stop", "reply"}:
                raise ControlError("blocked")
            question = snap.question
            if command.question_id:
                if (
                    not question
                    or kind != "append"
                    or question.id != command.question_id
                    or snap.status != "waiting"
                    or snap.pending
                    or question.owner != actor.user_id
                    or question.expires_at <= now_ts()
                    or question.generation != snap.generation
                    or question.requirements_version != snap.requirements_version
                ):
                    raise ControlError("stale")
                snap.question = None
            elif question:
                if kind != "stop":
                    raise ControlError("blocked")
                snap.question = None
            if kind == "append":
                # Reissue a fresh ticket for a generic run. The organization scheduler
                # invalidates these copies when replacing a draft in the same transaction.
                snap.pending.extend(
                    Pending.model_validate(r.model_dump())
                    for r in snap.rejections
                    if r.requirements_version == snap.requirements_version
                )
                snap.requirements_version += 1
                snap.appends.append(
                    Append(
                        command_id=command.command_id,
                        text=command.text,
                        materials=materials,
                        interrupt_targets=[s.step_id for s in snap.steps if s.status == "running"]
                        if interrupt
                        else None,
                        question=question.text if question else "",
                        requirements_version=snap.requirements_version,
                    )
                )
                cancel_claims(snap)
                _reopen(state)
                state.gate(actor, kind)
            elif kind == "resume":
                if snap.status not in ("stopped", "paused") or any(
                    s.status in ("unknown", "running") for s in snap.steps
                ):
                    raise ControlError("unconfirmed")
                if command.requirements_version != snap.requirements_version:
                    raise ControlError("stale")
                # A second revocation may race the review screen. Refresh the
                # checkpoint first, never accept a partial or outdated review.
                if self.revoked_origins(state):
                    raise ControlError("stale")
                if snap.review_required:
                    self._review(db, state, actor, command)
                elif snap.status == "stopped":
                    _reopen(state)
                snap.generation += 1
                snap.status = "accepted"
                state.gate(actor, kind)
            elif snap.status in FROZEN:
                raise ControlError("blocked")
            elif kind == "stop":
                snap.generation += 1
                cancel_claims(snap)
                snap.status = "stopping"
                state.origins = [o for o in state.origins if o.action != "resume"]
            elif snap.status == "paused":
                raise ControlError("blocked")
            elif kind == "pause":
                cancel_claims(snap)
                snap.generation += 1
                snap.status = "paused"
            elif kind in CONFIRMS or kind == "reject":
                pending = _ticket(state, actor, command)
                snap.pending.remove(pending)
                if kind == "reject":
                    self.require(actor, snap.target_type, snap.target_id, APPROVAL[pending.kind])
                    # A denial is not an unused grant. Never put it into origins,
                    # confirmations, or the list reopened by a stop/resume cycle.
                    snap.rejections.append(
                        Rejection(
                            **pending.model_dump(),
                            generation=snap.generation,
                            command_id=command.command_id,
                            rejected_at=now_ts(),
                        )
                    )
                    cancel_claims(snap)
                else:
                    pending.confirmed_at = now_ts()
                    snap.confirmations.append(pending)
                    state.gate(actor, kind, pending.node_id)
            elif kind != "reply":
                raise ControlError("invalid")
            refresh_status(snap)
            return _receive(
                db,
                state,
                actor,
                kind,
                command.command_id,
                digest,
                text=command.text,
                pending=pending,
                reviewed_appends=command.reviewed_appends,
            )
