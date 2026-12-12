"""The commit point for state, command receipts and ordered output is the run transaction."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager, nullcontext
from typing import Any

from pydantic import BaseModel, Field

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import now_ts
from octop.infra.db.repos.run_control import ControlRepo

from .contracts import Authorize, ControlError, Event, Message, Principal, Receipt, Snapshot


class Origin(BaseModel):
    actor: Principal
    action: str
    node_id: str = ""


class State(BaseModel):
    """Private checkpoint. Never return the dispatch origins or worker leases to clients."""

    view: Snapshot
    retired: dict[str, int] = Field(default_factory=dict)
    origins: list[Origin] = Field(default_factory=list)

    def gate(self, actor: Principal, action: str, node_id: str = "") -> None:
        if actor.device_id:
            origin = Origin(actor=actor, action=action, node_id=node_id)
            if origin not in self.origins:
                self.origins.append(origin)

    def output(self, db: ControlRepo) -> Snapshot:
        result = self.view.model_copy(deep=True)
        result.messages = [
            Message(message_id=r["message_id"], speaker_id=r["speaker_id"], text=r["content"])
            for r in db.messages(result.run_id)
        ]
        for step in result.steps:
            step.claim_id = ""
        return result

    def emit(self, db: ControlRepo, kind: str, **details: Any) -> Event:
        snap = self.view
        snap.through_seq += 1
        if details.get("delta"):
            details["offset"] = db.append(
                snap.run_id, details["message_id"], details["speaker_id"], details["delta"]
            )
        event = Event(
            target_type=snap.target_type,
            target_id=snap.target_id,
            run_id=snap.run_id,
            stream_id=snap.stream_id,
            epoch=snap.epoch,
            seq=snap.through_seq,
            status=snap.status,
            generation=snap.generation,
            requirements_version=snap.requirements_version,
            kind=kind,
            occurred_at=now_ts(),
            **details,
        )
        db.emit(snap.run_id, event.epoch, event.seq, event.model_dump_json())
        db.update(snap.run_id, self.model_dump_json())
        return event


class Journal:
    """Pass conn only when joining an existing DatabasePool.transaction().

    Let exceptions leave the outer transaction, and return receipts only after commit.
    The authorize callback must check live identity, task and device grants, not cached UI state.
    """

    def __init__(self, pool: DatabasePool, authorize: Authorize):
        self.pool = pool
        self.authorize = authorize

    @contextmanager
    def transaction(self, conn: Any = None) -> Iterator[ControlRepo]:
        with self.pool.transaction() if conn is None else nullcontext(conn) as active:
            yield ControlRepo(active, self.pool.dialect)

    def require(self, actor: Principal, target_type: str, target_id: str, action: str) -> None:
        if not self.authorize(actor, target_type, target_id, action):
            raise ControlError("forbidden")

    def load(self, db: ControlRepo, actor: Principal, run_id: str, action: str) -> State:
        raw = db.find(actor.computer_id, run_id)
        if raw is None:
            raise ControlError("not_found")
        state = State.model_validate_json(raw)
        self.require(actor, state.view.target_type, state.view.target_id, action)
        return state

    def current(
        self, actor: Principal, target_type: str, target_id: str, *, conn: Any = None
    ) -> Snapshot | None:
        with self.transaction(conn) as db:
            self.require(actor, target_type, target_id, "read")
            raw = db.current(actor.computer_id, target_type, target_id)
            return State.model_validate_json(raw).output(db) if raw else None

    def snapshot(self, actor: Principal, run_id: str, *, conn: Any = None) -> Snapshot:
        with self.transaction(conn) as db:
            return self.load(db, actor, run_id, "read").output(db)

    def events(
        self,
        actor: Principal,
        run_id: str,
        *,
        after_seq: int,
        epoch: int = 1,
        limit: int = 200,
        stream_id: str = "",
        conn: Any = None,
    ) -> list[Event]:
        with self.transaction(conn) as db:
            snap = self.load(db, actor, run_id, "read").view
            if (
                (stream_id and stream_id != snap.stream_id)
                or epoch != snap.epoch
                or not (0 <= after_seq <= snap.through_seq)
            ):
                raise ControlError("snapshot_required")
            if not (1 <= limit <= 1000):
                raise ControlError("invalid")
            events = [
                Event.model_validate_json(data)
                for data in db.events(run_id, epoch, after_seq, limit)
            ]
            if len(events) != min(limit, snap.through_seq - after_seq) or any(
                event.seq != i or event.stream_id != snap.stream_id or event.epoch != epoch
                for i, event in enumerate(events, after_seq + 1)
            ):
                raise ControlError("snapshot_required")
            return events

    def lookup(self, actor: Principal, command_id: str, *, conn: Any = None) -> Receipt | None:
        with self.transaction(conn) as db:
            row = db.receipt(actor.computer_id, actor.user_id, command_id)
            if not row:
                return None
            if row["device_id"] != actor.device_id:
                raise ControlError("forbidden")
            snap = self.load(db, actor, row["run_id"], "read").view
            receipt = Receipt.model_validate_json(row["receipt_json"])
            receipt.status = snap.status
            receipt.generation = snap.generation
            receipt.requirements_version = snap.requirements_version
            return receipt
