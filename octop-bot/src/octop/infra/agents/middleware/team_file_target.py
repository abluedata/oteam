"""Give a team member the target workspace's file tools for one turn.

The target travels in ``configurable``: the host workspace, or a directory on
the chat initiator. File tools keep their names. Execution goes through
``BackendWorkspace`` (the same path the managed MCP server uses), and
``send_file_to_user`` reads that workspace. Directories the member passes to
deepagents are read from the member workspace and are not writable. This
middleware does not change one-to-one chats.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from typing import Any, cast

from langchain.agents.middleware import AgentMiddleware, ModelRequest, ModelResponse
from langchain_core.messages import ToolCall, ToolMessage
from langchain_core.tools import BaseTool
from langgraph.config import get_config
from langgraph.prebuilt.tool_node import ToolCallRequest
from langgraph.types import Command
from pydantic import ConfigDict

from octop.infra.agents.acp.team_workspace_mcp import TeamWorkspaceScope, run_workspace_tool
from octop.infra.agents.teams.file_target import (
    BRIDGE_TARGET_KEY,
    CAPABILITIES_KEY,
    DIR_KEY,
    EXECUTE_KEY,
    HOST_KEY,
    MEMBER_KEY,
    MOUNTS_KEY,
    ROOM_THREAD_KEY,
    capability_enabled,
    current_turn_file_target,
    mount_for_args,
    mounted_mutation,
    stamp_turn_capabilities,
    workspace_file_args,
)
from octop.infra.agents.teams.file_target_guard import install_file_target_guards
from octop.infra.agents.teams.host_checkpoints import (
    note_team_host_write,
    snapshot_workspace_text,
)
from octop.infra.bridge.local_workspace import lookup_peer_target
from octop.infra.run_control import ControlError
from octop.infra.workspaces.assignment_copy import (
    ASSIGNMENT_KEY,
    FILE_TOOLS,
    AssignmentTarget,
    current_target,
)
from octop.infra.workspaces.assignment_mount_tools import run_mounted_tool

logger = logging.getLogger(__name__)

_MUTATING_FILE_TOOLS = frozenset({"write_file", "edit_file", "delete"})
_SEND_TOOLS = frozenset({"send_file", "send_file_to_user"})
_EXECUTE = "execute"
_WORKSPACE_TOOLS = FILE_TOOLS | _SEND_TOOLS
_ANNOTATED = _WORKSPACE_TOOLS | {_EXECUTE}

install_file_target_guards()


def _tool_name(tool: BaseTool | dict[str, Any]) -> str:
    if isinstance(tool, dict):
        fn = tool.get("function")
        if isinstance(fn, dict) and fn.get("name"):
            return str(fn["name"])
        if tool.get("name"):
            return str(tool["name"])
        return ""
    return str(getattr(tool, "name", "") or "")


def _base(name: str) -> str:
    return name.rsplit("/", 1)[-1]


class TeamFileTargetMiddleware(AgentMiddleware[Any, Any]):
    """Bind file tools to the host workspace stamped on this turn."""

    def __init__(self, *, agent_id: str, lookup: Callable[[str], Any]) -> None:
        super().__init__()
        self._agent_id = agent_id
        self._lookup = lookup

    def wrap_model_call(
        self,
        request: ModelRequest[Any],
        handler: Callable[[ModelRequest[Any]], ModelResponse[Any]],
    ) -> ModelResponse[Any]:
        return handler(self._prepare_tools(request))

    async def awrap_model_call(
        self,
        request: ModelRequest[Any],
        handler: Callable[[ModelRequest[Any]], Awaitable[ModelResponse[Any]]],
    ) -> ModelResponse[Any]:
        return await handler(self._prepare_tools(request))

    def wrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], ToolMessage | Command[Any]],
    ) -> ToolMessage | Command[Any]:
        routed = self._route(request)
        if routed is None:
            return handler(request)
        name, host = routed
        if isinstance(host, ToolMessage):
            return host
        member = self._member_mount(request, name)
        if isinstance(member, ToolMessage):
            return member
        bound = self._bind_workspace_tool(request, name, host, member=member)
        if isinstance(bound, ToolMessage):
            return bound
        capture = self._host_write_capture(bound, name, host, member=member)
        if capture is None:
            return handler(bound)
        _host_id, room, speaker, path, workspace = capture
        before, before_skip = snapshot_workspace_text(workspace, path)
        result = handler(bound)
        self._note_host_write(
            result,
            host_id=_host_id,
            room=room,
            speaker=speaker,
            path=path,
            workspace=workspace,
            tool_name=name,
            before=before,
            before_skip=before_skip,
        )
        return result

    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command[Any]]],
    ) -> ToolMessage | Command[Any]:
        routed = self._route(request)
        if routed is None:
            return await handler(request)
        name, host = routed
        if isinstance(host, ToolMessage):
            return host
        member = self._member_mount(request, name)
        if isinstance(member, ToolMessage):
            return member
        bound = self._bind_workspace_tool(request, name, host, member=member)
        if isinstance(bound, ToolMessage):
            return bound
        capture = self._host_write_capture(bound, name, host, member=member)
        if capture is None:
            return await handler(bound)
        _host_id, room, speaker, path, workspace = capture
        before, before_skip = await asyncio.to_thread(snapshot_workspace_text, workspace, path)
        result = await handler(bound)
        if not before_skip and not _tool_failed(result):
            after, after_skip = await asyncio.to_thread(snapshot_workspace_text, workspace, path)
            if not after_skip:
                note_team_host_write(
                    host_id=_host_id,
                    room_thread=room,
                    speaker_id=speaker,
                    path=path,
                    before=before,
                    after=after,
                    tool_name=name,
                )
        return result

    def _prepare_tools(self, request: ModelRequest[Any]) -> ModelRequest[Any]:
        configurable = _configurable()
        tools = list(request.tools or [])
        has_workspace_override = bool(
            configurable.get(HOST_KEY)
            or configurable.get(BRIDGE_TARGET_KEY)
            or configurable.get(DIR_KEY)
            or CAPABILITIES_KEY in configurable
            or EXECUTE_KEY in configurable
        )
        if has_workspace_override and not capability_enabled(configurable, "execute"):
            tools = [tool for tool in tools if _base(_tool_name(tool)) != _EXECUTE]
        directory = configurable.get(DIR_KEY)
        if isinstance(directory, str) and directory.strip():
            suffix = (
                f" This turn's default workspace is {directory.strip()}. "
                "Relative paths resolve from there, not from your private workspace."
            )
            tools = [_annotate_tool(tool, suffix) for tool in tools]
        if tools == list(request.tools or []):
            return request
        return request.override(tools=tools)

    def _route(self, request: ToolCallRequest) -> tuple[str, Any] | None:
        name = _base(str(request.tool_call.get("name") or ""))
        configurable = _configurable()
        target = current_target()
        if target or configurable.get(ASSIGNMENT_KEY):
            if (
                not target
                or target.agent_id != self._agent_id
                or name not in FILE_TOOLS
                or target.thread_id != configurable.get(ASSIGNMENT_KEY)
                or target.thread_id != configurable.get("thread_id")
            ):
                return name, _error(request, "the private assignment is not available")
            return name, target
        if name not in _WORKSPACE_TOOLS and name != _EXECUTE:
            return None
        bridge_id = configurable.get(BRIDGE_TARGET_KEY)
        if isinstance(bridge_id, str) and bridge_id.strip():
            target = lookup_peer_target(bridge_id.strip())
            if target is None:
                return name, _error(request, "the local workspace is not available")
            return name, target
        if not configurable.get(HOST_KEY):
            return None
        host = self._host_agent()
        if host is None:
            return name, _error(request, "the team host workspace is not available")
        return name, host

    def _member_mount(self, request: ToolCallRequest, name: str) -> bool | ToolMessage:
        """Keep deepagents directories on the member, except in private assignment copies."""
        args = _args(request)
        mounts = [] if current_target() else _mounts()
        if mounted_mutation(name, args, mounts):
            return _error(request, "this directory is read-only")
        return (
            mount_for_args(name, args, mounts) is not None and self._member_workspace() is not None
        )

    def _bind_workspace_tool(
        self,
        request: ToolCallRequest,
        name: str,
        host: Any,
        *,
        member: bool,
    ) -> ToolCallRequest | ToolMessage:
        """Run this call through the selected ``BackendWorkspace``."""
        if member and not isinstance(host, AssignmentTarget):
            workspace, backend = self._member_workspace() or (None, None)
        elif isinstance(host, AssignmentTarget):
            workspace, backend = host.workspace, host.workspace.backend
        elif getattr(host, "bridge_file_target", False):
            workspace = host
            backend = host
        else:
            workspace = getattr(host, "workspace", None)
            backend = getattr(host, "backend", None)
        if workspace is None or backend is None:
            return _error(request, "the team host workspace is not available")
        tool = _WorkspaceTool(
            name=name,
            op=name,
            workspace=workspace,
            backend=backend,
            scope=self._scope(),
            assignment=host if isinstance(host, AssignmentTarget) else None,
        )
        args = _args(request)
        if not member:
            directory = (
                str(host.copy.work)
                if isinstance(host, AssignmentTarget)
                else str(_configurable().get(DIR_KEY) or "")
            )
            args = workspace_file_args(args, target_dir=directory)
        call: ToolCall = {
            "name": str(request.tool_call.get("name") or name),
            "args": args,
            "id": request.tool_call.get("id"),
        }
        return request.override(tool=tool, tool_call=call)

    def _host_write_capture(
        self,
        request: ToolCallRequest,
        name: str,
        host: Any,
        *,
        member: bool,
    ) -> tuple[str, str, str, str, Any] | None:
        """Identity of a host-workspace mutation, or None when it must not be recorded.

        Member mounts and bridge directories are not the host workspace the
        rewind API restores, so their bytes stay out of this buffer.
        """
        if member or name not in _MUTATING_FILE_TOOLS:
            return None
        if getattr(host, "bridge_file_target", False):
            return None
        cfg = _configurable()
        host_id = str(cfg.get(HOST_KEY) or "").strip()
        room = str(cfg.get(ROOM_THREAD_KEY) or "").strip()
        speaker = str(cfg.get(MEMBER_KEY) or "").strip()
        if not host_id or not room or not speaker:
            return None
        path = _capture_path(request)
        workspace = getattr(getattr(request, "tool", None), "workspace", None)
        if not path or workspace is None:
            return None
        return host_id, room, speaker, path, workspace

    def _note_host_write(
        self,
        result: Any,
        *,
        host_id: str,
        room: str,
        speaker: str,
        path: str,
        workspace: Any,
        tool_name: str,
        before: str | None,
        before_skip: bool,
    ) -> None:
        if before_skip or _tool_failed(result):
            return
        after, after_skip = snapshot_workspace_text(workspace, path)
        if after_skip:
            return
        note_team_host_write(
            host_id=host_id,
            room_thread=room,
            speaker_id=speaker,
            path=path,
            before=before,
            after=after,
            tool_name=tool_name,
        )

    def _member_workspace(self) -> tuple[Any, Any] | None:
        try:
            agent = self._lookup(self._agent_id)
        except Exception:
            logger.debug("team file mount member %s is not running", self._agent_id, exc_info=True)
            return None
        workspace = getattr(agent, "workspace", None)
        backend = getattr(agent, "backend", None)
        if workspace is None or backend is None:
            return None
        return workspace, backend

    def _scope(self) -> TeamWorkspaceScope:
        cfg = _configurable()
        return TeamWorkspaceScope(
            host_agent_id=str(cfg.get(HOST_KEY) or ""),
            directory=str(cfg.get(DIR_KEY) or ""),
            execute=capability_enabled(cfg, "execute"),
            bridge_target_id=str(cfg.get(BRIDGE_TARGET_KEY) or ""),
            deliver=True,
        )

    def _host_agent(self) -> Any | None:
        host_id = _configurable().get(HOST_KEY)
        if not isinstance(host_id, str) or not host_id.strip():
            return None
        try:
            return self._lookup(host_id.strip())
        except Exception:
            logger.debug("team file target host %s is not running", host_id, exc_info=True)
            return None


async def run_assignment_tool(target: AssignmentTarget, name: str, args: dict[str, Any]) -> str:
    """Use the same authorization, original-file tracking and write checks on both transports."""
    if name not in FILE_TOOLS:
        raise ControlError("workspace_forbidden")
    if target.mounts is not None:
        return await run_mounted_tool(target, name, args)
    return await _WorkspaceTool(
        name=name,
        op=name,
        workspace=target.workspace,
        backend=target.workspace.backend,
        assignment=target,
    )._go(args)


class _WorkspaceTool(BaseTool):
    """One file or send call against the turn's ``BackendWorkspace``."""

    model_config = ConfigDict(arbitrary_types_allowed=True)

    name: str
    description: str = "Read and write the selected workspace."
    op: str = ""
    workspace: Any = None
    backend: Any = None
    scope: TeamWorkspaceScope | None = None
    assignment: AssignmentTarget | None = None

    def _run(self, *args: Any, **kwargs: Any) -> ToolMessage:
        return self._message(
            asyncio.run(self._go(_call_payload(args, kwargs))), args[0] if args else None
        )

    async def _arun(self, *args: Any, **kwargs: Any) -> ToolMessage:
        return self._message(await self._go(_call_payload(args, kwargs)), args[0] if args else None)

    async def _go(self, payload: dict[str, Any]) -> str:
        path = str(payload.get("file_path") or payload.get("path") or "").strip()
        writing = self.op in _MUTATING_FILE_TOOLS
        if self.assignment:
            if self.assignment.mounts is not None:
                return await run_mounted_tool(self.assignment, self.op or self.name, payload)
            if writing:
                self.assignment.write_failures[path] = "workspace_write_failed"
            try:
                await asyncio.to_thread(self.assignment.copy.before_tool, self.op, path)
            except ControlError as exc:
                if writing:
                    self.assignment.write_failures[path] = exc.code
                return f"Error: {exc.code}"
        result = await run_workspace_tool(
            self.op or self.name,
            payload,
            scope=self.scope or TeamWorkspaceScope(host_agent_id="", directory="", execute=False),
            workspace=self.workspace,
            backend=self.backend,
        )
        if self.assignment and writing and not result.startswith("Error:"):
            self.assignment.write_failures.pop(path, None)
        return result

    def invoke(self, input: Any, config: Any = None, **kwargs: Any) -> ToolMessage:
        del config, kwargs
        return self._message(asyncio.run(self._go(_call_payload(input))), input)

    async def ainvoke(self, input: Any, config: Any = None, **kwargs: Any) -> ToolMessage:
        del config, kwargs
        return self._message(await self._go(_call_payload(input)), input)

    def _message(self, text: str, raw: Any) -> ToolMessage:
        call_id = ""
        if isinstance(raw, dict):
            call_id = str(raw.get("id") or raw.get("tool_call_id") or "")
        return ToolMessage(
            content=text,
            name=self.name,
            tool_call_id=call_id or "workspace",
        )


def _call_payload(raw: Any, extra: dict[str, Any] | None = None) -> dict[str, Any]:
    if isinstance(raw, tuple) and raw:
        raw = raw[0]
    if isinstance(raw, dict):
        nested = raw.get("args")
        if isinstance(nested, dict):
            return dict(nested)
        if "name" in raw or "id" in raw or "type" in raw:
            return {}
        return dict(raw)
    if extra:
        return dict(extra)
    return {}


def _annotate_tool(tool: BaseTool | dict[str, Any], suffix: str) -> BaseTool | dict[str, Any]:
    if _base(_tool_name(tool)) not in _ANNOTATED:
        return tool
    if isinstance(tool, dict):
        copied = dict(tool)
        function = copied.get("function")
        if isinstance(function, dict):
            function = dict(function)
            function["description"] = str(function.get("description") or "") + suffix
            copied["function"] = function
            return copied
        copied["description"] = str(copied.get("description") or "") + suffix
        return copied
    description = str(getattr(tool, "description", "") or "")
    clone = getattr(tool, "model_copy", None)
    if not callable(clone):
        return tool
    try:
        return cast(
            "BaseTool | dict[str, Any]",
            clone(update={"description": description + suffix}),
        )
    except Exception:
        logger.debug("team file target could not annotate %s", _tool_name(tool), exc_info=True)
        return tool


def _mounts() -> list[str]:
    raw = _configurable().get(MOUNTS_KEY)
    if not isinstance(raw, list):
        return []
    return [str(item) for item in raw if isinstance(item, str) and item.strip()]


def _configurable() -> dict[str, Any]:
    try:
        raw = get_config().get("configurable") or {}
    except RuntimeError:
        raw = {}
    cfg = dict(raw) if isinstance(raw, dict) else {}
    turn = current_turn_file_target()
    if turn is None:
        return cfg
    if turn.directory and not str(cfg.get(DIR_KEY) or "").strip():
        cfg[DIR_KEY] = turn.directory
    if turn.bridge_token and not str(cfg.get(BRIDGE_TARGET_KEY) or "").strip():
        cfg[BRIDGE_TARGET_KEY] = turn.bridge_token
    if turn.host_id and not str(cfg.get(HOST_KEY) or "").strip():
        cfg[HOST_KEY] = turn.host_id
    if turn.room_thread and not str(cfg.get(ROOM_THREAD_KEY) or "").strip():
        cfg[ROOM_THREAD_KEY] = turn.room_thread
    if turn.speaker_id and not str(cfg.get(MEMBER_KEY) or "").strip():
        cfg[MEMBER_KEY] = turn.speaker_id
    if CAPABILITIES_KEY not in cfg and EXECUTE_KEY not in cfg:
        stamp_turn_capabilities(cfg, execute=turn.execute)
    return cfg


def _args(request: ToolCallRequest) -> dict[str, Any]:
    raw = request.tool_call.get("args")
    return dict(raw) if isinstance(raw, dict) else {}


def _capture_path(request: ToolCallRequest) -> str:
    args = _args(request)
    for key in ("file_path", "path", "filepath"):
        value = args.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip().lstrip("/")
    return ""


def _tool_failed(result: Any) -> bool:
    if isinstance(result, ToolMessage) and getattr(result, "status", None) == "error":
        return True
    content = getattr(result, "content", None)
    return isinstance(content, str) and content.startswith("Error:")


def _call_id(request: ToolCallRequest) -> str:
    raw = request.tool_call.get("id") or request.tool_call.get("tool_call_id") or ""
    return str(raw)


def _error(request: ToolCallRequest, text: str) -> ToolMessage:
    return ToolMessage(
        content=f"Error: {text}",
        name=_base(str(request.tool_call.get("name") or "execute")),
        tool_call_id=_call_id(request),
        status="error",
    )


__all__ = ["TeamFileTargetMiddleware"]
