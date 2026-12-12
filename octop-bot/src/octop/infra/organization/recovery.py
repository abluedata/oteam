"""Recovery of committed commands, fenced executions and human reconciliation."""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Literal

from octop.infra.db.lease import RENEW_SECONDS
from octop.infra.db.pool import DatabasePool
from octop.infra.run_control import ControlError, Principal, RunControl, Snapshot
from octop.infra.utils.ulid import new_ulid

from .decisions import project
from .execution import Cancellation

logger = logging.getLogger(__name__)
type Resolution = Literal["completed", "cancelled", "failed"]


class Recovery:
    def __init__(self, db: DatabasePool, control: RunControl):
        self.db = db
        self.control = control
        self.worker_id = new_ulid()

    def checkpoint(self, actor: Principal, rid: str, *, exiting: bool = False) -> Snapshot:
        """Commit any authorization fence before another dispatched step can be selected."""
        with self.db.transaction() as conn:
            snap = self.control.recover(
                actor, rid, lost_worker=self.worker_id if exiting else "", conn=conn
            )
            if snap.review_required:
                conn.execute(
                    """UPDATE organization_decisions SET superseded_at=?
                         WHERE group_id=? AND superseded_at IS NULL""",
                    (int(time.time()), snap.target_id),
                )
            if snap.review_required or snap.status == "stop_unconfirmed":
                project(conn, snap)
            return snap

    def scan(self, *, exiting: bool = False) -> list[Snapshot]:
        """Re-read each selected run under its execution lock before taking any action."""
        status = (
            "r.state_json::jsonb #>> '{view,status}'"
            if self.db.dialect == "postgresql"
            else "json_extract(r.state_json,'$.view.status')"
        )
        # A phone can append to a stopped goal. Recheck unused grants even if
        # there is currently no runnable node; never wake a stopped checkpoint.
        outstanding = (
            """EXISTS (SELECT 1 FROM jsonb_array_elements(r.state_json::jsonb -> 'origins') AS o
                      WHERE o ->> 'action' <> 'create')"""
            if self.db.dialect == "postgresql"
            else """EXISTS (SELECT 1 FROM json_each(r.state_json, '$.origins') AS o
                      WHERE json_extract(o.value, '$.action') <> 'create')"""
        )
        with self.db.connect() as conn:
            rows = conn.execute(
                """SELECT r.run_id,o.owner_id FROM control_runs r
                   JOIN organization_goals o ON o.group_id=r.target_id
                   JOIN bot_groups g ON g.group_id=r.target_id
                   WHERE r.computer_id='local' AND r.target_type='team_task' AND r.current_run=1
                   AND g.archived_at IS NULL AND g.group_kind='task'
                   AND """
                + f"""({status} IN ('accepted','running','stopping','paused','stop_unconfirmed')
                       OR ({status} IN ('stopped','waiting') AND {outstanding}))"""
            ).fetchall()
        ready = []
        for row in rows:
            actor = Principal(user_id=row["owner_id"], computer_id="local")
            rid = row["run_id"]
            try:
                snap = self.checkpoint(actor, rid, exiting=exiting)
                if (
                    not exiting
                    and snap.status == "accepted"
                    and not any(s.status == "claimed" for s in snap.steps)
                ):
                    ready.append(snap)
            except ControlError as exc:
                # A removed device, executor or team membership cannot revive queued work.
                if exc.code not in ("forbidden", "stale", "blocked", "not_found"):
                    logger.exception("Run recovery refused for %s", rid)
            except Exception:
                logger.exception("Could not check dispatcher for %s", rid)
        return ready

    async def heartbeat(
        self, actor: Principal, rid: str, step_id: str, signal: Cancellation
    ) -> None:
        while not signal.is_set():
            await asyncio.sleep(RENEW_SECONDS)
            try:
                if await asyncio.to_thread(self.control.renew, actor, rid, step_id, self.worker_id):
                    continue
            except Exception:
                logger.exception("Could not extend step ownership for %s", rid)
            signal.set()
            await asyncio.to_thread(signal.abort)
            return

    def reconcile(
        self,
        actor: Principal,
        run_id: str,
        step_id: str,
        *,
        generation: int,
        outcome: Resolution,
        evidence: str,
    ) -> Snapshot:
        if actor.device_id:
            raise ControlError("forbidden")
        with self.db.transaction() as conn:
            before = self.control.snapshot(actor, run_id, conn=conn)
            if before.generation != generation or before.status != "stop_unconfirmed":
                raise ControlError("stale")
            after = self.control.reconcile(
                actor, run_id, step_id, outcome=outcome, evidence=evidence, conn=conn
            )
            project(conn, after)
            return after
