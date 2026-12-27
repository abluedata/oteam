"""One loopback MCP for a managed member's team turn.

This server is the selected workspace: the same read, write, execute, and
send operations, with the directory in every tool description.
``send_file_to_user`` reads that workspace. The runner's own write and shell
tools are denied while a target is stamped; a call that still runs is marked
as the runner workspace.
"""

from __future__ import annotations

import asyncio
import json
import logging
import secrets
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any

from octop.infra.agents.teams.file_target import SERVER_NAME, acall_backend
from octop.infra.errors import OctopError
from octop.infra.utils.mcp_jsonrpc import (
    JSONRPC_METHOD_NOT_FOUND,
    mcp_arguments,
    mcp_err,
    mcp_initialize_result,
    mcp_ok,
    mcp_text_result,
)
from octop.infra.utils.mcp_jsonrpc import (
    MCP_PROTOCOL_VERSION as _PROTOCOL,
)

logger = logging.getLogger(__name__)

_SCOPES: dict[str, TeamWorkspaceScope] = {}
_TOKENS: dict[tuple[str, str, str, bool, bool], str] = {}
_READ_LINES = 2000
_EXECUTE_CAP = 20_000


@dataclass(frozen=True)
class TeamWorkspaceScope:
    host_agent_id: str
    directory: str
    execute: bool
    bridge_target_id: str = ""
    deliver: bool = True
    member_agent_id: str = ""
    mounts: tuple[str, ...] = ()
    shared_owners: tuple[tuple[str, str], ...] = ()
    assignment_tools: frozenset[str] = frozenset()
    assignment_call: Callable[[str, dict[str, Any]], Awaitable[str]] | None = None


@contextmanager
def assignment_scope(
    call: Callable[[str, dict[str, Any]], Awaitable[str]], *, tools: frozenset[str]
) -> Iterator[str]:
    """Never reuse a private assignment capability across turns, even for the same expert."""
    token = secrets.token_urlsafe(32)
    _SCOPES[token] = TeamWorkspaceScope(
        "", ".", execute=False, deliver=False, assignment_call=call, assignment_tools=tools
    )
    try:
        yield token
    finally:
        _SCOPES.pop(token, None)


def team_workspace_scope(token: str) -> TeamWorkspaceScope | None:
    return _SCOPES.get(token)


def retain_team_workspace_scope(scope: TeamWorkspaceScope) -> str:
    """Reuse one token per host and member so the ACP session is not reloaded."""
    key = (
        scope.host_agent_id,
        scope.bridge_target_id,
        scope.member_agent_id,
        scope.execute,
        scope.deliver,
    )
    token = _TOKENS.get(key)
    if token is None:
        token = secrets.token_urlsafe(32)
        _TOKENS[key] = token
    _SCOPES[token] = scope
    return token


def _schema(properties: dict[str, Any], required: list[str]) -> dict[str, Any]:
    return {"type": "object", "properties": properties, "required": required}


def _tools(scope: TeamWorkspaceScope) -> list[dict[str, Any]]:
    directory = scope.directory
    where = (
        f"Default workspace directory: {directory}. "
        "Relative paths resolve from this directory. Prefer these tools."
    )
    path = {"type": "string", "description": f"File or directory path. {where}"}
    tools = [
        {
            "name": "ls",
            "description": f"List a directory in the workspace. {where}",
            "inputSchema": _schema({"path": path}, []),
        },
        {
            "name": "read_file",
            "description": f"Read a file in the workspace. {where}",
            "inputSchema": _schema(
                {
                    "file_path": path,
                    "offset": {"type": "integer", "description": "0-based line offset."},
                    "limit": {"type": "integer", "description": "Maximum lines."},
                },
                ["file_path"],
            ),
        },
        {
            "name": "write_file",
            "description": f"Create a file in the workspace. Fails if it already exists. {where}",
            "inputSchema": _schema(
                {"file_path": path, "content": {"type": "string"}},
                ["file_path", "content"],
            ),
        },
        {
            "name": "edit_file",
            "description": f"Replace text in a workspace file. {where}",
            "inputSchema": _schema(
                {
                    "file_path": path,
                    "old_string": {"type": "string"},
                    "new_string": {"type": "string"},
                    "replace_all": {"type": "boolean"},
                },
                ["file_path", "old_string", "new_string"],
            ),
        },
        {
            "name": "glob",
            "description": f"Find files in the workspace. {where}",
            "inputSchema": _schema(
                {"pattern": {"type": "string"}, "path": path},
                ["pattern"],
            ),
        },
        {
            "name": "grep",
            "description": f"Search file contents in the workspace. {where}",
            "inputSchema": _schema(
                {"pattern": {"type": "string"}, "path": path, "glob": {"type": "string"}},
                ["pattern"],
            ),
        },
        {
            "name": "delete",
            "description": f"Delete a file in the workspace. {where}",
            "inputSchema": _schema({"file_path": path}, ["file_path"]),
        },
    ]
    if scope.assignment_call:
        return [tool for tool in tools if tool["name"] in scope.assignment_tools]
    if scope.deliver:
        tools.append(
            {
                "name": "send_file_to_user",
                "description": (f"Send an existing file from this workspace to the user. {where}"),
                "inputSchema": _schema({"file_path": path}, ["file_path"]),
            }
        )
    if scope.execute:
        tools.append(
            {
                "name": "execute",
                "description": (
                    f"Run a shell command in the workspace. The working directory is {directory}."
                ),
                "inputSchema": _schema(
                    {
                        "command": {"type": "string"},
                        "timeout": {"type": "integer", "description": "Seconds."},
                    },
                    ["command"],
                ),
            }
        )
    return tools


def _paths(entries: Any) -> str:
    lines: list[str] = []
    for entry in entries or []:
        if isinstance(entry, dict):
            text = str(entry.get("path") or "")
        else:
            text = str(getattr(entry, "path", "") or "")
        if text:
            lines.append(text)
    return "\n".join(lines) if lines else "(empty)"


def _grep_lines(matches: Any) -> str:
    lines: list[str] = []
    for match in matches or []:
        if isinstance(match, dict):
            path = match.get("path") or ""
            line = match.get("line")
            text = match.get("text") or ""
        else:
            path = getattr(match, "path", "")
            line = getattr(match, "line", None)
            text = getattr(match, "text", "")
        if line is None:
            lines.append(f"{path}:{text}")
        else:
            lines.append(f"{path}:{line}:{text}")
    return "\n".join(lines) if lines else "(no matches)"


async def handle_team_workspace_mcp(
    body: dict[str, Any],
    *,
    scope: TeamWorkspaceScope,
    workspace: Any,
    backend: Any,
    member_workspace: Any = None,
    member_backend: Any = None,
    shared_workspaces: dict[str, tuple[Any, Any]] | None = None,
) -> dict[str, Any]:
    """Answer one JSON-RPC request. An empty dict means the caller should return 202."""
    method = str(body.get("method") or "")
    req_id = body.get("id")
    params = body.get("params") or {}
    if method == "initialize":
        return mcp_initialize_result(req_id, SERVER_NAME, protocol_version=_PROTOCOL)
    if method == "notifications/initialized":
        return {}
    if method == "tools/list":
        return mcp_ok(req_id, {"tools": _tools(scope)})
    if method == "ping":
        return mcp_ok(req_id, {})
    if method != "tools/call":
        return mcp_err(req_id, JSONRPC_METHOD_NOT_FOUND, f"Method not found: {method}")
    name = str(params.get("name") or "") if isinstance(params, dict) else ""
    args = mcp_arguments(params)
    if scope.assignment_call:
        if name not in scope.assignment_tools:
            return mcp_text_result(req_id, "Error: workspace_forbidden", failed=True)
        text = await scope.assignment_call(name, args)
        return mcp_text_result(req_id, text, failed=text.startswith("Error:"))
    try:
        text = await run_workspace_tool(
            name,
            args,
            scope=scope,
            workspace=workspace,
            backend=backend,
            member_workspace=member_workspace,
            member_backend=member_backend,
            shared_workspaces=shared_workspaces,
        )
    except Exception as exc:
        return mcp_text_result(req_id, str(exc), failed=True)
    failed = text.startswith("Error:")
    return mcp_text_result(req_id, text, failed=failed)


async def run_workspace_tool(
    name: str,
    args: dict[str, Any],
    *,
    scope: TeamWorkspaceScope,
    workspace: Any,
    backend: Any,
    member_workspace: Any = None,
    member_backend: Any = None,
    shared_workspaces: dict[str, tuple[Any, Any]] | None = None,
) -> str:
    """Run one workspace tool. Bridge file ops forward; send stays on this side."""
    from octop.infra.agents.teams.file_target import mount_for_args

    matched_mount = mount_for_args(name, args, scope.mounts)
    if matched_mount is not None:
        if name in {"write_file", "edit_file", "delete"}:
            return "Error: this directory is read-only"
        if shared_workspaces and matched_mount in shared_workspaces:
            workspace, backend = shared_workspaces[matched_mount]
        elif member_workspace is not None:
            workspace = member_workspace
            backend = member_backend or backend
    if name in {"send_file", "send_file_to_user"}:
        return await _send(workspace, backend, args)
    if getattr(backend, "bridge_file_target", False):
        return str(await backend.call_text(name, args))
    return await _call(name, args, scope=scope, workspace=workspace, backend=backend)


async def _call(
    name: str,
    args: dict[str, Any],
    *,
    scope: TeamWorkspaceScope,
    workspace: Any,
    backend: Any,
) -> str:
    if name == "ls":
        result = await workspace.als(str(args.get("path") or "."))
        error = getattr(result, "error", None)
        if result is None or error:
            return f"Error: {error or 'ls failed'}"
        return _paths(getattr(result, "entries", None))
    if name == "read_file":
        return await _read(workspace, str(args.get("file_path") or args.get("path") or ""), args)
    if name == "write_file":
        path = str(args.get("file_path") or "").strip()
        if not path:
            return "Error: file_path is required"
        await workspace.awrite_text(path, str(args.get("content") or ""), force=False)
        return f"Wrote {path}"
    if name == "edit_file":
        return await _edit(workspace, args)
    if name == "glob":
        pattern = str(args.get("pattern") or "").strip()
        if not pattern:
            return "Error: pattern is required"
        result = await workspace.aglob(pattern, str(args.get("path") or "."))
        error = getattr(result, "error", None)
        if result is None or error:
            return f"Error: {error or 'glob failed'}"
        return _paths(getattr(result, "matches", None))
    if name == "grep":
        pattern = str(args.get("pattern") or "").strip()
        if not pattern:
            return "Error: pattern is required"
        result = await workspace.agrep(pattern, str(args.get("path") or "."))
        error = getattr(result, "error", None)
        if result is None or error:
            return f"Error: {error or 'grep failed'}"
        return _grep_lines(getattr(result, "matches", None))
    if name == "delete":
        path = str(args.get("file_path") or "").strip()
        if not path:
            return "Error: file_path is required"
        await workspace.adelete(path)
        return f"Deleted {path}"
    if name == "execute":
        if not scope.execute:
            return "Error: this workspace has no shell; do not call execute"
        command = str(args.get("command") or "").strip()
        if not command:
            return "Error: command is required"
        timeout = args.get("timeout")
        if isinstance(timeout, int) and not isinstance(timeout, bool) and timeout >= 0:
            response = await acall_backend(backend, "aexecute", command, timeout=timeout)
        else:
            response = await acall_backend(backend, "aexecute", command)
        output = str(getattr(response, "output", "") or "")
        if len(output) > _EXECUTE_CAP:
            output = output[-_EXECUTE_CAP:]
        code = getattr(response, "exit_code", None)
        if code is None:
            return output or "(no output)"
        return f"{output}\n[exit code {code}]".strip()
    return f"Error: unknown tool {name}"


class _MaterializedFile:
    """Workspace facade whose only file is the one just fetched over the bridge."""

    def __init__(self, path: Any) -> None:
        self._path = path

    def materialize_local(self, file_path: str) -> Any:
        del file_path
        return self._path


async def _send(workspace: Any, backend: Any, args: dict[str, Any]) -> str:
    """Deliver a file that already lives in the target workspace."""
    path = str(args.get("file_path") or args.get("path") or "").strip()
    if not path:
        return "Error: file_path is required"
    if getattr(backend, "bridge_file_target", False):
        try:
            local = await backend.materialize(path)
        except Exception as exc:
            return f"Error: {exc}"
        workspace = _MaterializedFile(local)
    try:
        from octop_harness.builtin.tools.send_file import build_send_file_to_user_tool

        tool = build_send_file_to_user_tool(workspace)
        result = await asyncio.to_thread(tool.invoke, {"file_path": path})
    except Exception as exc:
        return f"Error: {exc}"
    if not isinstance(result, dict):
        return f"Error: {result}"
    marked = {**result, "octop_delivery": "send_file_to_user"}
    return json.dumps(marked, ensure_ascii=False)


async def _read(workspace: Any, path: str, args: dict[str, Any]) -> str:
    if not path.strip():
        return "Error: file_path is required"
    text = await workspace.aread_text(path)
    if text is None:
        return f"Error: no such file: {path}"
    lines = str(text).splitlines()
    offset = args.get("offset")
    start = offset if isinstance(offset, int) and not isinstance(offset, bool) and offset > 0 else 0
    limit = args.get("limit")
    count = (
        limit
        if isinstance(limit, int) and not isinstance(limit, bool) and limit > 0
        else _READ_LINES
    )
    window = lines[start : start + count]
    return "\n".join(window)


async def _edit(workspace: Any, args: dict[str, Any]) -> str:
    path = str(args.get("file_path") or "").strip()
    old = args.get("old_string")
    new = args.get("new_string")
    if not path or not isinstance(old, str) or not isinstance(new, str):
        return "Error: file_path, old_string, and new_string are required"
    if old == new:
        return "Error: old_string and new_string must differ"
    text = await workspace.aread_text(path)
    if text is None:
        return f"Error: no such file: {path}"
    found = str(text).count(old)
    if found == 0:
        return "Error: old_string was not found"
    replace_all = args.get("replace_all") is True
    if not replace_all and found != 1:
        return f"Error: old_string matched {found} times; pass replace_all to change all"
    updated = str(text).replace(old, new) if replace_all else str(text).replace(old, new, 1)
    await workspace.awrite_text(path, updated, force=True)
    return f"Edited {path}"


class _LocalDirReadOnly:
    """Read-only workspace/backend adapter for a registered local directory mount."""

    def __init__(self, root_dir: str) -> None:
        from pathlib import Path

        from deepagents.backends.filesystem import FilesystemBackend

        self._root = str(Path(root_dir).resolve()).replace("\\", "/").rstrip("/")
        self._backend = FilesystemBackend(root_dir=self._root, virtual_mode=True)

    def _rel(self, path: str) -> str:
        text = str(path or ".").strip().replace("\\", "/")
        if text in {"", ".", "/"}:
            return "/"
        if text == self._root or text.rstrip("/") == self._root:
            return "/"
        prefix = self._root + "/"
        if text.startswith(prefix):
            return "/" + text[len(prefix) :].lstrip("/")
        return text if text.startswith("/") else "/" + text

    async def als(self, path: str = ".") -> Any:
        return await self._backend.als(self._rel(path))

    async def aread_text(self, path: str) -> str:
        res = await self._backend.aread(self._rel(path))
        if getattr(res, "error", None):
            raise RuntimeError(str(res.error))
        data = getattr(res, "file_data", None)
        if isinstance(data, dict):
            return str(data.get("content") or "")
        return str(data or getattr(res, "content", "") or "")

    async def aglob(self, pattern: str, path: str = ".") -> Any:
        return await self._backend.aglob(pattern, path=self._rel(path))

    async def agrep(self, pattern: str, path: str = ".") -> Any:
        return await self._backend.agrep(pattern, path=self._rel(path))


async def resolve_shared_workspaces(
    registry: Any, scope: TeamWorkspaceScope
) -> dict[str, tuple[Any, Any]]:
    shared_workspaces: dict[str, tuple[Any, Any]] = {}
    for mount_path, owner_id in scope.shared_owners:
        if not owner_id:
            adapter = _LocalDirReadOnly(mount_path)
            shared_workspaces[mount_path] = (adapter, adapter)
            continue
        try:
            owner_agent = await asyncio.to_thread(registry.get_agent, owner_id)
            shared_workspaces[mount_path] = (owner_agent.workspace, owner_agent.backend)
        except OctopError:
            continue
    return shared_workspaces


async def resolve_member_workspace(registry: Any, member_agent_id: str) -> tuple[Any, Any]:
    """Member workspace for read-only deepagents mounts, or ``(None, None)``."""
    if not member_agent_id.strip():
        return None, None
    try:
        agent = await asyncio.to_thread(registry.get_agent, member_agent_id.strip())
    except Exception:
        logger.debug("team workspace mount member %s is not running", member_agent_id)
        return None, None
    return getattr(agent, "workspace", None), getattr(agent, "backend", None)
