"""Expose only one private copy to the assigned expert's temporary ACP session."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import TYPE_CHECKING, Any

from octop.infra.agents.acp.team_workspace_mcp import assignment_scope
from octop.infra.agents.middleware.team_file_target import run_assignment_tool
from octop.infra.connectors.builder import team_workspace_mcp_url
from octop.infra.run_control import ControlError
from octop.infra.workspaces.assignment_copy import assignment_file_tools, bind_assignment

if TYPE_CHECKING:
    from octop.infra.agents.manager import AgentManager

    from .execution import Cancellation
    from .personal_experts import ExpertRef


@asynccontextmanager
async def workspace_tools(
    registry: AgentManager, expert: ExpertRef, cancel: Cancellation, authorize: Callable[[], None]
) -> AsyncIterator[None]:
    if not cancel.workspace:
        yield
        return
    copy = cancel.workspace
    selection = cancel.workspace_engine
    if not selection or not expert.runner or selection.runner != expert.runner:
        raise ControlError("external_forbidden")
    with bind_assignment(copy, cancel.expert_thread_id, expert.agent_id) as target:
        assert target is not None
        lock = asyncio.Lock()

        async def call(name: str, args: dict[str, Any]) -> str:
            async with lock:
                if not cancel.workspace_mcp_active or cancel.is_set():
                    return "Error: workspace_revoked"
                try:
                    await asyncio.to_thread(authorize)
                    await asyncio.to_thread(selection.check, copy.db)
                    if not cancel.workspace_mcp_active or cancel.is_set():
                        return "Error: workspace_revoked"
                    result = await run_assignment_tool(target, name, args)
                except ControlError as exc:
                    return f"Error: {exc.code}"
                except Exception:
                    return "Error: workspace operation failed"
                if not result.startswith("Error:"):
                    cancel.workspace_activity = (cancel.workspace_activity[0] + 1, name)
                if len(result) > 64000:
                    return result[:64000] + "\n[truncated]"
                return result

        with assignment_scope(call, tools=assignment_file_tools(copy)) as token:
            cancel.workspace_mcp_url = team_workspace_mcp_url(
                config=registry.octop_config, token=token
            )
            try:
                yield
            finally:
                cancel.workspace_mcp_active = False
                cancel.workspace_mcp_url = ""
                # Drain any in-flight operation even if the turn failed or was cancelled.
                async with lock:
                    pass
        await asyncio.to_thread(copy.root)
        await asyncio.to_thread(selection.check, copy.db)
        if target.write_failures:
            raise ControlError(next(iter(target.write_failures.values())))
