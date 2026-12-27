"""Validate explicit private tool arguments without classifying the user's words."""

from __future__ import annotations

from typing import Any, Literal

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.run_control import ControlError

from .goals import module_allowed
from .personal_actions import action_key, reject_target
from .personal_experts import expert_by_id_or_name, personal_experts, private_chief_thread
from .personal_routing import TaskOptions


def validate_turn(db: DatabasePool, owner: int, tid: str, turn: dict[str, Any]) -> None:
    mid, text = turn.get("message_id"), turn.get("text")
    if (
        not tid
        or not isinstance(mid, str)
        or not 0 < len(mid.strip()) <= 256
        or not isinstance(text, str)
        or not text.strip()
        or len(text) > 4000
    ):
        raise ControlError("requires_private_text_turn")
    chief = private_chief_thread(db, owner, tid)
    if not module_allowed(db, owner) or any(
        turn.get(k, v) != v
        for k, v in (("owner_id", owner), ("thread_id", tid), ("chief_id", chief.agent_id))
    ):
        raise ControlError("forbidden")
    if turn.get("can_dispatch", True) is not True:
        raise ControlError("dispatch_disabled")
    if SettingsRepo(db).get(action_key(owner, tid, mid)) == "expert_unavailable":
        raise ControlError("expert_unavailable")


def selected_options(
    db: DatabasePool,
    owner: int,
    tid: str,
    turn: dict[str, Any],
    assistant: str,
    assistant_ids: list[str] | None,
    collaboration: Literal["single", "team"],
    workspace: bool,
) -> TaskOptions:
    ids = assistant_ids or []
    if collaboration == "team":
        if assistant or not 2 <= len(ids) <= 5 or len(set(ids)) != len(ids):
            raise ControlError("requires_distinct_experts")
    elif ids or not assistant:
        raise ControlError("assistant_required")
    roster = personal_experts(db, owner, bound=not workspace)
    try:
        if assistant:
            if turn.get("version") == 2:
                if assistant not in turn["assistant_ids"]:
                    matches = [
                        key
                        for key, name in turn.get("assistant_names", {}).items()
                        if name == assistant
                    ]
                    if (
                        len(matches) != 1
                        or expert_by_id_or_name(assistant, roster).agent_id != matches[0]
                    ):
                        raise ControlError("expert_unavailable")
                    assistant = matches[0]
            else:
                assistant = expert_by_id_or_name(assistant, roster).agent_id
        selected = set(ids or [assistant])
        if not selected <= {r.agent_id for r in roster} or (
            turn.get("version") == 2 and not selected <= set(turn["assistant_ids"])
        ):
            raise ControlError("expert_unavailable")
    except ControlError:
        reject_target(db, owner, tid, turn["message_id"])
        raise
    return TaskOptions(assistant=assistant, assistant_ids=ids, collaboration=collaboration)


def distinct_jobs(text: str, assignments: list[str] | None) -> tuple[str, ...]:
    """Only split an explicitly delimited list if it preserves every substantive character."""
    if assignments is None:
        return (text,)
    parts = tuple(s.strip() for s in assignments)
    if not 2 <= len(parts) <= 5 or len(set(parts)) != len(parts):
        raise ControlError("requires_distinct_requests")
    if any(not part or part not in text for part in parts):
        raise ControlError("requires_verbatim_requests")
    original = tuple(line for line in text.splitlines() if line.strip())
    if tuple(line.strip() for line in original) != parts:
        raise ControlError("requires_intact_text")
    return original
