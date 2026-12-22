"""Bind native file-only turns to the owner's isolated assignment copy."""

from __future__ import annotations

from dataclasses import replace
from typing import Any

from octop_harness import HarnessAgentConfig

from octop.infra.db.repos.agents import AgentRow
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.workspaces.assignment_copy import ASSIGNMENT_KEY, FILE_TOOLS, current_target


def is_assignment_turn(agent_id: str, thread_id: str) -> bool:
    target = current_target()
    return bool(target and target.agent_id == agent_id and target.thread_id == thread_id)


def prepare_assignment_request(
    request: dict[str, Any], agent_id: str, thread_id: str, *, in_room: bool
) -> bool:
    """Neither an inbound flag nor an inherited context can enable the route alone."""
    target = current_target()
    assignment = (request.get("configurable") or {}).get(ASSIGNMENT_KEY)
    if not target and not assignment:
        return False
    allowed = FILE_TOOLS.intersection(request.get("allowed_tools") or [])
    if (
        not target
        or not allowed
        or not is_assignment_turn(agent_id, thread_id)
        or assignment != thread_id
        or str(target.copy.owner) != str(request.get("user"))
        or in_room
    ):
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    request["allowed_tools"] = sorted(allowed)
    request["skills"] = []
    request["mcp_servers"] = []
    return True


def native_assignment_config(config: HarnessAgentConfig, row: AgentRow) -> HarnessAgentConfig:
    """Use the same policy and file middleware without inheriting external integrations."""
    if getattr(config, "managed_runner", None):
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    return replace(
        config,
        acp_runners={},
        acp_delegate_enabled=False,
        mcp_server_configs={},
        tools=None,
        bootstrap_enabled=False,
        system_prompt=row.system_prompt,
        memory=(),
        memory_enabled=False,
        memory_capture_enabled=False,
        memory_recall_inject_enabled=False,
    )
