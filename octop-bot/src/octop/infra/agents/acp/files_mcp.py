"""Loopback MCP so a managed runner can call ``send_file_to_user``.

The runner is another process, so it cannot use the in-process tool. This
server reads the file through that expert's workspace and returns the same
media block the chat and IM channels already push.
"""

from __future__ import annotations

import asyncio
import json
import secrets
from dataclasses import dataclass
from typing import Any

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

_DELIVERY = "send_file_to_user"

_SCOPES: dict[str, FileScope] = {}
_TOKENS: dict[str, str] = {}

_TOOL = {
    "name": _DELIVERY,
    "description": (
        "Send an existing workspace file to the user in this chat and on "
        "connected messaging channels. Pass the path the file was written to."
    ),
    "inputSchema": {
        "type": "object",
        "properties": {
            "file_path": {
                "type": "string",
                "description": "Workspace path of a file that already exists.",
            },
        },
        "required": ["file_path"],
    },
}


@dataclass(frozen=True)
class FileScope:
    agent_id: str


def file_scope(token: str) -> FileScope | None:
    return _SCOPES.get(token)


def retain_file_scope(agent_id: str) -> str:
    """Reuse one token per expert so the ACP session is not reloaded each turn."""
    token = _TOKENS.get(agent_id)
    if token is None:
        token = secrets.token_urlsafe(32)
        _TOKENS[agent_id] = token
    _SCOPES[token] = FileScope(agent_id=agent_id)
    return token


async def handle_files_mcp(body: dict[str, Any], *, workspace: Any) -> dict[str, Any]:
    """Answer one JSON-RPC request. An empty dict means the caller should return 202."""
    method = str(body.get("method") or "")
    req_id = body.get("id")
    params = body.get("params") or {}

    if method == "initialize":
        return mcp_initialize_result(req_id, "octop-files", protocol_version=_PROTOCOL)
    if method == "notifications/initialized":
        return {}
    if method == "tools/list":
        return mcp_ok(req_id, {"tools": [_TOOL]})
    if method == "ping":
        return mcp_ok(req_id, {})
    if method != "tools/call":
        return mcp_err(req_id, JSONRPC_METHOD_NOT_FOUND, f"Method not found: {method}")

    name = str(params.get("name") or "") if isinstance(params, dict) else ""
    if name != _DELIVERY:
        return mcp_text_result(req_id, f"Unknown tool: {name}", failed=True)
    file_path = str(mcp_arguments(params).get("file_path") or "").strip()
    if not file_path:
        return mcp_text_result(req_id, "file_path is required.", failed=True)

    from octop_harness.builtin.tools.send_file import build_send_file_to_user_tool

    tool = build_send_file_to_user_tool(workspace)
    result = await asyncio.to_thread(tool.invoke, {"file_path": file_path})
    if not isinstance(result, dict):
        return mcp_text_result(req_id, str(result), failed=True)
    marked = {**result, "octop_delivery": _DELIVERY}
    return mcp_text_result(req_id, json.dumps(marked, ensure_ascii=False))
