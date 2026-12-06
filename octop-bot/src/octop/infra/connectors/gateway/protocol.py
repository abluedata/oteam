"""MCP JSON-RPC protocol handlers for internal gateway endpoints."""

from __future__ import annotations

import logging
from typing import Any

from octop.infra.connectors.gateway.registry import call_gateway_tool, mcp_tools_for_kind
from octop.infra.utils.mcp_jsonrpc import (
    JSONRPC_METHOD_NOT_FOUND,
    MCP_PROTOCOL_VERSION,
    mcp_arguments,
    mcp_err,
    mcp_initialize_result,
    mcp_ok,
    mcp_text_result,
)

logger = logging.getLogger(__name__)


def handle_mcp_request(
    *,
    kind: str,
    creds: dict[str, Any],
    body: dict[str, Any],
) -> dict[str, Any]:
    method = body.get("method")
    req_id = body.get("id")
    params = body.get("params") or {}

    if method == "initialize":
        return mcp_initialize_result(req_id, f"octop-{kind}", protocol_version=MCP_PROTOCOL_VERSION)

    if method == "notifications/initialized":
        return {}

    if method == "tools/list":
        return mcp_ok(req_id, {"tools": mcp_tools_for_kind(kind)})

    if method == "tools/call":
        name = (params.get("name") or "") if isinstance(params, dict) else ""
        arguments = mcp_arguments(params)
        try:
            text = call_gateway_tool(kind, creds, str(name), arguments)
            return mcp_text_result(req_id, text, failed=False)
        except Exception as exc:
            logger.exception("internal mcp tool %s failed", name)
            return mcp_text_result(req_id, str(exc), failed=True)

    if method == "ping":
        return mcp_ok(req_id, {})

    return mcp_err(req_id, JSONRPC_METHOD_NOT_FOUND, f"Method not found: {method}")
