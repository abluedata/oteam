"""Offer only the current user's actionable task versions from this private turn."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from octop.infra.run_control import ControlError

from .manual_dispatch import declines_dispatch
from .personal_actions import fingerprint
from .personal_continuation import single_text_task
from .personal_intent import validate_turn

if TYPE_CHECKING:
    from .message_links import LinkedTaskMessage, MessageLinks


def choice_action(item: LinkedTaskMessage) -> str:
    if item.revoked or item.archived_at or item.workspace_name or item.workspace_mounts:
        return ""
    if item.status == "waiting" and item.question_id and not item.question_expired:
        return "reply"
    if item.can_guide:
        return "append"
    return "reopen" if item.status == "completed" else ""


def task_choices(
    links: MessageLinks, owner: int, tid: str, turn: dict[str, Any]
) -> dict[str, Any] | None:
    """No model-supplied IDs or instructions. One command key covers every button."""
    if not turn.get("can_dispatch") or turn.get("attachments") or turn.get("version") != 2:
        return None
    try:
        validate_turn(links.db, owner, tid, turn)
    except ControlError:
        return None
    text = turn["text"]
    if declines_dispatch(text, creating=False):
        return None
    versions = turn.get("tasks") or {}
    if not versions:
        return None
    items = links.personal_progress(owner, tid, limit=len(versions) + 1)
    superseded = {i.parent_task_id for i in items}
    choices = []
    for item in items:
        action = choice_action(item)
        if (
            not action
            or item.group_id in superseded
            or versions.get(item.group_id) != item.version_snapshot()
            or item.strategy != "single"
            or len(item.selected_expert_ids) != 1
            or (action == "reopen" and declines_dispatch(text))
        ):
            continue
        goal = links.runs.org.goals.read(owner, item.group_id)
        if not single_text_task(goal):
            continue
        choices.append(
            {
                **item.version_snapshot(),
                "task_id": item.group_id,
                "expert_id": item.selected_expert_ids[0],
                "expert_name": goal.plan.experts[0].name,
                "title": item.title[:160],
                "action": action,
                **(
                    {"question_id": item.question_id, "question_text": item.question_text[:240]}
                    if action == "reply"
                    else {}
                ),
            }
        )
    if not choices:
        return None
    return {
        "type": "task_choice",
        "command_id": fingerprint("choice", owner, tid, turn["message_id"]),
        "source_id": tid,
        "original_text": text,
        "choices": choices,
    }


def progress(item: LinkedTaskMessage) -> dict[str, Any]:
    return {
        "task_id": item.group_id,
        "title": item.title,
        "workspace": item.workspace_name,
        "conflicts": item.workspace_conflicts,
        "status": item.status,
        "parent_task_id": item.parent_task_id,
        "requirements_version": item.requirements_version,
        "can_guide": item.can_guide and not item.workspace_name and not item.workspace_mounts,
        "delivery_status": item.delivery_status,
        "delivery_error": item.delivery_error,
        "selection_reason": item.selection_reason,
        "selected": item.selected_experts,
        "interruption": item.interruption,
        "question_expired": item.question_expired,
        "question_id": item.question_id,
        "question_text": item.question_text,
        "executors": list(
            dict.fromkeys(
                s.expert_name
                for s in item.execution_steps
                if s.expert_name and s.executor_ack == "responded"
            )
        ),
        "steps": [
            {
                "name": s.expert_name,
                "runner": s.runner,
                "step": s.node,
                "task": s.assignment,
                "status": s.status,
                "executor_ack": s.executor_ack,
                "error": s.error,
            }
            for s in item.execution_steps
        ],
        "result": item.result_excerpt,
    }
