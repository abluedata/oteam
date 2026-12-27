"""Expose the same computer-owned runs to the desktop and the authenticated phone."""

from __future__ import annotations

import asyncio
import time
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

from pydantic import ValidationError

from octop.i18n import tr
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.users import UserRepo
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.organization.conversations import Conversations
from octop.infra.organization.expert_sessions import ExpertSessions
from octop.infra.organization.goals import Goal, module_allowed
from octop.infra.organization.policy import RULE_NODE, rules_for
from octop.infra.organization.runtime import Organization
from octop.infra.organization.transaction import RunPool
from octop.infra.run_control import Command, ControlError, Snapshot
from octop.infra.run_control.commands import APPROVAL
from octop.infra.run_control.journal import State
from octop.infra.utils.locale import resolve_user_locale

from .contracts import Payload
from .devices import DeviceAccess, denied, enabled
from .phone_chat import PhoneChat
from .views import visible_rules


@contextmanager
def control_errors(*, private_turn: bool = False) -> Iterator[None]:
    try:
        yield
    except ControlError as exc:
        if exc.code in {"forbidden", "not_found"}:
            raise denied() from exc
        engine_error = {
            "model_unavailable": ErrorCode.TASK_MODEL_UNAVAILABLE,
            "external_auth_required": ErrorCode.EXTERNAL_AGENT_AUTH_REQUIRED,
            "external_forbidden": ErrorCode.EXTERNAL_AGENT_POLICY_BLOCKED,
            "uncontrolled_engine": ErrorCode.EXTERNAL_AGENT_UNAVAILABLE,
            "workspace_engine_changed": ErrorCode.EXTERNAL_AGENT_UNAVAILABLE,
        }.get(exc.code)
        if not private_turn and (engine_error or exc.code.startswith("external_")):
            raise OctopError.localized(
                engine_error or ErrorCode.EXTERNAL_AGENT_UNAVAILABLE,
                status=409,
                details={"reason": exc.code},
            ) from exc
        error = ErrorCode.SLASH_BAD_ARGS if exc.code == "invalid" else ErrorCode.THREAD_TURN_ACTIVE
        if private_turn and exc.code != "invalid":
            error = {
                "confirmation_required": ErrorCode.PRIVATE_TASK_CONFIRMATION_REQUIRED,
                "model_unavailable": ErrorCode.PRIVATE_TASK_MODEL_UNAVAILABLE,
            }.get(exc.code, ErrorCode.PRIVATE_TASK_CHANGED)
        raise OctopError(
            error,
            exc.code,
            details={"reason": exc.code},
            status=422 if exc.code == "invalid" else 409,
        ) from exc


def _capabilities(goal: Goal, uid: int, snap: Snapshot) -> list[str]:
    actions = ["pair"] if enabled() else []
    if goal.revoked or snap.status in ("failed", "completed"):
        return actions
    if snap.question:
        # Only the originating private turn may answer an expert's question.
        return [*actions, "stop"] if uid == goal.owner_id else actions
    if uid == goal.owner_id:
        actions.append("append")
        if snap.status not in ("stopping", "stopped", "stop_unconfirmed"):
            actions.append("stop")
        if snap.status in ("stopped", "paused"):
            actions.append("resume")
        elif snap.status in ("accepted", "running", "waiting"):
            actions.append("pause")
            if goal.plan.intent.build_contract:
                actions.append("authorize_execution")
    if snap.status in ("accepted", "running", "waiting"):
        if uid in {goal.owner_id, goal.plan.decider}:
            actions.append("reply")
        if uid == goal.plan.decider:
            actions.extend(["confirm_prototype", "confirm_decision", "accept_delivery"])
    if snap.rejected:
        return [a for a in actions if a in {"append", "reply", "stop", "pair"}]
    if any(
        item.assignee_id == uid
        and APPROVAL[item.kind] in actions
        and item.requirements_version == snap.requirements_version
        and (not item.expires_at or item.expires_at > time.time())
        for item in snap.pending
    ):
        actions.append("reject")
    return actions


class ControlAdapter:
    def __init__(
        self,
        db: DatabasePool,
        gateway: Any = None,
        *,
        timezone: str = "UTC",
        sessions: ExpertSessions | None = None,
    ):
        self.timezone = timezone
        scoped = RunPool(db)
        self.org = Organization(
            scoped,
            sessions=sessions,
            device_check=DeviceAccess(scoped).authorized,
        )
        self.conversations = Conversations(db, gateway=gateway)

        self.chat = PhoneChat(self.conversations)
        self.chat_lock = asyncio.Lock()

    async def phone_targets(self, uid: int) -> Payload:
        result = await self.targets(uid)
        if enabled() and await asyncio.to_thread(module_allowed, self.org.db, uid, "chat"):
            assistants = await asyncio.to_thread(self.chat.assistants, uid)
            if assistants:
                for item in result["items"]:
                    if item["target_type"] == "thread" and item["status"] == "completed":
                        item["capabilities"].append("reply")
                result["items"].extend(assistants)
        return result

    def _targets(self, uid: int) -> Payload:
        items: list[Payload] = []
        goals = self.org.goals.list_for(uid)
        private = {
            g.group_id
            for g in goals
            if g.owner_id == uid and g.plan.personal_chat and not g.revoked
        }
        follow_up_title = ""
        if any(g.plan.parent_task_id for g in goals):
            locale = resolve_user_locale(user_repo=UserRepo(self.org.db), user_id=uid)
            follow_up_title = tr("octop_bot.follow_up_title", locale)
        with self.org.db.connect() as conn:
            for goal in goals:
                # Summaries never load the message bodies or acquire the run's write lock.
                row = conn.execute(
                    """SELECT state_json FROM control_runs WHERE computer_id='local'
                       AND target_type='team_task' AND target_id=? AND current_run=1""",
                    (goal.group_id,),
                ).fetchone()
                if not row:
                    continue
                snap = State.model_validate_json(row["state_json"]).view
                parent = goal.plan.parent_task_id
                items.append(
                    {
                        **(
                            {"parent_task_id": parent}
                            if goal.group_id in private and parent in private
                            else {}
                        ),
                        "target_type": snap.target_type,
                        "target_id": snap.target_id,
                        # Previous titles can contain a parent ID outside the device grant.
                        **({"is_follow_up": True} if parent else {}),
                        "title": follow_up_title if parent else goal.name,
                        "run_id": snap.run_id,
                        "status": snap.status,
                        "capabilities": _capabilities(goal, uid, snap),
                        "updated_at": goal.created_at,
                        "pending_count": len(snap.pending)
                        if snap.status == "waiting" and not goal.revoked
                        else 0,
                    }
                )
        if module_allowed(self.org.db, uid, "chat"):
            for item in self.conversations.targets(uid):
                if not enabled():
                    item["capabilities"] = []
                items.append(item)
        return {"items": items}

    async def targets(self, user_id: int) -> Payload:
        with control_errors():
            return await asyncio.to_thread(self._targets, user_id)

    def _authorize(self, uid: int, typ: str, tid: str, rid: str) -> bool:
        if typ == "assistant":
            return (
                not rid
                and module_allowed(self.org.db, uid, "chat")
                and any(a["target_id"] == tid for a in self.chat.assistants(uid))
            )
        if typ != "team_task":
            return module_allowed(self.org.db, uid, "chat") and self.conversations.authorize(
                uid, typ, tid, rid
            )
        if not rid or not self.org.goals.allows(uid, tid, "read"):
            return False
        with self.org.db.connect() as conn:
            return (
                conn.execute(
                    """SELECT 1 FROM control_runs WHERE computer_id='local' AND target_type=?
                   AND target_id=? AND run_id=?""",
                    (typ, tid, rid),
                ).fetchone()
                is not None
            )

    async def authorize(self, user_id: int, target_type: str, target_id: str, run_id: str) -> bool:
        return await asyncio.to_thread(self._authorize, user_id, target_type, target_id, run_id)

    def view(self, uid: int, snap: Snapshot, *, include_archived: bool = False) -> Payload:
        goal = self.org.goals.read(uid, snap.target_id, include_archived=include_archived)
        data = snap.model_dump(
            exclude={
                "question": True,
                "appends": {"__all__": {"materials", "question", "interrupt_targets"}},
            }
        )
        if not goal.revoked:
            # Never expose arbitrary evidence or provider diagnostics to remote clients.
            visible = (
                {
                    "expert_not_running",
                    "expert_unavailable",
                    "external_region_unsupported",
                    "image_unavailable",
                    "image_not_supported",
                }
                if goal.plan.personal_chat
                else {
                    "review_unresolved",
                    "invalid_review",
                    "model_unavailable",
                    "model_failed",
                    "external_region_unsupported",
                    "external_unavailable",
                    "external_forbidden",
                    "external_auth_required",
                    "external_timeout",
                    "external_quota_limited",
                    "external_network_error",
                    "external_protocol_error",
                    "external_tool_blocked",
                    "external_approval_unverified",
                    "workspace_engine_changed",
                    "incomplete_output",
                }
            )
            for step in data["steps"]:
                if step["status"] == "failed" and step["evidence"] in visible:
                    step["error"] = step["evidence"]
        actions = [] if goal.archived_at is not None else _capabilities(goal, uid, snap)
        for item in data["rejections"]:
            # Historical refusals are not active rule proposals. Do not send their text,
            # even if the user can currently see the matching candidate.
            if item["node_id"] == RULE_NODE:
                item["summary"] = ""
        if any(item.node_id == RULE_NODE for item in (*snap.pending, *snap.confirmations)):
            with self.org.db.connect() as conn:
                rules = rules_for(conn, goal, snap)
            for ticket in (*data["pending"], *data["confirmations"]):
                if ticket["node_id"] != RULE_NODE:
                    continue
                if (
                    goal.revoked
                    or rules.outdated
                    or uid not in {goal.owner_id, goal.plan.decider}
                    or ticket["summary"] != rules.summary
                ):
                    ticket["summary"] = (
                        rules.summary
                        if rules.outdated
                        and uid in {goal.owner_id, goal.plan.decider}
                        and not goal.revoked
                        else ""
                    )
            if rules.outdated or rules.conflicts and not rules.selectable:
                actions = [
                    a
                    for a in actions
                    if a
                    not in {
                        "confirm_decision",
                        "confirm_prototype",
                        "accept_delivery",
                        "authorize_execution",
                        "reject",
                    }
                ]
            if any(p.node_id == RULE_NODE for p in snap.pending):
                data["pending"] = [p for p in data["pending"] if p["node_id"] == RULE_NODE]
        # The phone-only site never exposes the general settings endpoint.
        return {**data, "capabilities": actions, "server_timezone": self.timezone}

    def _rule_summaries(self, uid: int, tid: str, rid: str) -> tuple[str, ...]:
        # Reproject the checkpoint only. Loading the whole transcript per fragment
        # would turn large downloads into quadratic reads.
        control = self.org.control
        with control.transaction() as db:
            snap = control.load(db, self.org.principal(uid), rid, "read").view
        if (snap.target_type, snap.target_id) != ("team_task", tid):
            raise denied()
        return visible_rules(self.view(uid, snap))

    async def rule_summaries(self, user_id: int, target_id: str, run_id: str) -> tuple[str, ...]:
        with control_errors():
            return await asyncio.to_thread(self._rule_summaries, user_id, target_id, run_id)

    def _snapshot(self, uid: int, typ: str, tid: str, rid: str) -> Payload:
        if typ != "team_task":
            result = self.conversations.snapshot(uid, typ, tid, rid)
            if not enabled():
                result["capabilities"] = []
            return result
        snap = self.org.control.snapshot(self.org.principal(uid), rid)
        if (snap.target_type, snap.target_id) != (typ, tid):
            raise denied()
        return self.view(uid, snap)

    async def snapshot(
        self, user_id: int, target_type: str, target_id: str, run_id: str
    ) -> Payload:
        with control_errors():
            return await asyncio.to_thread(self._snapshot, user_id, target_type, target_id, run_id)

    async def events(
        self,
        user_id: int,
        target_type: str,
        target_id: str,
        run_id: str,
        after_seq: int,
        epoch: int,
    ) -> list[Payload]:
        with control_errors():
            if target_type != "team_task":
                return await asyncio.to_thread(
                    self.conversations.events,
                    user_id,
                    target_type,
                    target_id,
                    run_id,
                    after_seq,
                    epoch,
                )
            batch = await asyncio.to_thread(
                self.org.control.events,
                self.org.principal(user_id),
                run_id,
                after_seq=after_seq,
                epoch=epoch,
            )
            if any((e.target_type, e.target_id) != (target_type, target_id) for e in batch):
                raise denied()
            # Rule content can be withdrawn after an event is recorded. Only the
            # freshly authorized snapshot can disclose it, never a journal replay.
            for e in batch:
                if e.pending and e.pending.node_id == RULE_NODE:
                    e.pending.summary = ""
            return [e.model_dump() for e in batch]

    async def command(
        self,
        user_id: int,
        device_id: str,
        target_type: str,
        target_id: str,
        run_id: str,
        command: Payload,
    ) -> Payload:
        if target_type in ("thread", "assistant"):
            async with self.chat_lock:
                cid = command["command_id"]
                existing = await self.lookup(
                    user_id, device_id, target_type, target_id, run_id, cid
                )
                if existing:
                    return existing
                with control_errors():
                    inbound = await asyncio.to_thread(
                        self.chat.prepare,
                        user_id,
                        device_id,
                        target_type,
                        target_id,
                        run_id,
                        command,
                    )
                if not await asyncio.to_thread(
                    DeviceAccess(self.conversations.db).account_access, device_id, user_id
                ):
                    raise denied()
                self.chat.gateway.channel_manager.enqueue(inbound.channel_id, inbound)
                receipt = {
                    "target_type": target_type,
                    "target_id": target_id,
                    "run_id": run_id or inbound.metadata["thread_id"],
                    "command_id": cid,
                    "kind": command["kind"],
                    "generation": 1,
                    "requirements_version": 1,
                    "status": "accepted",
                    "received_at": int(time.time()),
                }
                if len(self.chat.receipts) >= 4096:
                    self.chat.receipts.pop(next(iter(self.chat.receipts)))
                self.chat.receipts[(device_id, cid)] = receipt
                return receipt
        if target_type != "team_task":
            raise denied()
        try:
            cmd = Command.model_validate(command)
        except ValidationError as exc:
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "invalid", status=422) from exc
        if cmd.question_id or cmd.command_id.startswith("guide-"):
            raise denied()
        if (cmd.target_type, cmd.target_id, cmd.run_id) != (target_type, target_id, run_id):
            raise denied()
        with control_errors():
            result = await self.org.submit(self.org.principal(user_id, device_id), cmd)
            return result.model_dump()

    async def lookup(
        self,
        user_id: int,
        device_id: str,
        target_type: str,
        target_id: str,
        run_id: str,
        command_id: str,
    ) -> Payload | None:
        if target_type in ("thread", "assistant"):
            if not await asyncio.to_thread(
                DeviceAccess(self.conversations.db).account_access, device_id, user_id
            ):
                raise denied()
            saved = self.chat.receipts.get((device_id, command_id))
            if saved and (
                saved["target_type"] != target_type
                or saved["target_id"] != target_id
                or (run_id and saved["run_id"] != run_id)
            ):
                raise denied()
            return saved
        if target_type != "team_task":
            raise denied()
        with control_errors():
            found = await asyncio.to_thread(
                self.org.control.lookup, self.org.principal(user_id, device_id), command_id
            )
            if not found:
                return None
            if (found.target_type, found.target_id, found.run_id) != (
                target_type,
                target_id,
                run_id,
            ):
                raise denied()
            return found.model_dump()
