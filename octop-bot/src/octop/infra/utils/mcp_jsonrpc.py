"""Canonical JSON-RPC 2.0 MCP message framing helpers shared across Octop MCP servers."""

from __future__ import annotations

from typing import Any

MCP_PROTOCOL_VERSION = "2024-11-05"
JSONRPC_METHOD_NOT_FOUND = -32601
JSONRPC_INVALID_PARAMS = -32602


def mcp_ok(req_id: Any, result: dict[str, Any]) -> dict[str, Any]:
    """Build a JSON-RPC 2.0 success response, or ``{}`` for notifications (``id is None``)."""
    if req_id is None:
        return {}
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def mcp_err(req_id: Any, code: int, message: str) -> dict[str, Any]:
    """Build a JSON-RPC 2.0 error response."""
    return {"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}}


def unwrap_mcp_kwargs(raw: dict[str, Any]) -> dict[str, Any]:
    """Unwrap FastMCP-style ``{"kwargs": {...}}`` single-key envelopes when present."""
    nested = raw.get("kwargs")
    if nested is not None and set(raw.keys()) == {"kwargs"} and isinstance(nested, dict):
        return nested
    return raw


def mcp_arguments(params: Any) -> dict[str, Any]:
    """Extract normalized ``tools/call`` arguments dict from JSON-RPC *params*."""
    if not isinstance(params, dict):
        return {}
    raw = params.get("arguments") or {}
    if not isinstance(raw, dict):
        return {}
    return unwrap_mcp_kwargs(raw)


def mcp_text_result(req_id: Any, text: str, *, failed: bool = False) -> dict[str, Any]:
    """Build a JSON-RPC 2.0 ``tools/call`` text content result."""
    return mcp_ok(req_id, {"content": [{"type": "text", "text": text}], "isError": failed})


def mcp_initialize_result(
    req_id: Any,
    server_name: str,
    *,
    protocol_version: str = MCP_PROTOCOL_VERSION,
    version: str = "0.1.0",
) -> dict[str, Any]:
    """Build a standard ``initialize`` JSON-RPC response for a tool-capable MCP server."""
    return mcp_ok(
        req_id,
        {
            "protocolVersion": protocol_version,
            "capabilities": {"tools": {}},
            "serverInfo": {"name": server_name, "version": version},
        },
    )
