"""One-tool MCP server so an external ACP agent can search Octop knowledge bases."""

from __future__ import annotations

from typing import Any

from octop.infra.knowledge.retrieve import retrieve_context
from octop.infra.knowledge.tools import format_search_knowledge_description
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


def knowledge_tool_schema(catalog: list[dict[str, str]]) -> dict[str, Any]:
    """Tool definition advertised by ``tools/list``."""
    return {
        "name": "search_knowledge",
        "description": format_search_knowledge_description(catalog),
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": (
                        "Focused search string: key terms, names, and synonyms. Not a chat reply."
                    ),
                },
                "k": {
                    "type": "integer",
                    "description": "Max passages to return. Defaults to the knowledge retrieval setting.",
                    "minimum": 1,
                    "maximum": 20,
                },
            },
            "required": ["query"],
        },
    }


def _passage_limit(raw: Any) -> int | None:
    try:
        k = int(raw)
    except (TypeError, ValueError):
        return None
    return min(20, max(1, k))


async def handle_knowledge_mcp(
    body: dict[str, Any],
    *,
    user_id: int,
    is_admin: bool,
    knowledge_base_ids: list[str],
    locale: str,
    catalog: list[dict[str, str]],
    services: Any,
) -> dict[str, Any]:
    """Answer one JSON-RPC request. An empty dict means the caller should return 202."""
    method = str(body.get("method") or "")
    req_id = body.get("id")
    params = body.get("params") or {}

    if method == "initialize":
        return mcp_initialize_result(req_id, "octop-knowledge", protocol_version=_PROTOCOL)
    if method == "notifications/initialized":
        return {}
    if method == "tools/list":
        return mcp_ok(req_id, {"tools": [knowledge_tool_schema(catalog)]})
    if method == "ping":
        return mcp_ok(req_id, {})
    if method != "tools/call":
        return mcp_err(req_id, JSONRPC_METHOD_NOT_FOUND, f"Method not found: {method}")

    arguments = mcp_arguments(params)
    name = str(params.get("name") or "") if isinstance(params, dict) else ""
    if name != "search_knowledge":
        return mcp_text_result(req_id, f"Unknown tool: {name}", failed=True)
    query = str(arguments.get("query") or "").strip()
    if not query:
        return mcp_text_result(req_id, "query is required.", failed=True)
    if not knowledge_base_ids:
        text = "No knowledge bases selected for this turn."
    else:
        text = await retrieve_context(
            services,
            user_id=user_id,
            is_admin=is_admin,
            query=query,
            knowledge_base_ids=knowledge_base_ids,
            k=_passage_limit(arguments.get("k")),
            locale=locale,
        )
        if not text:
            text = "No relevant passages found."
    return mcp_text_result(req_id, text, failed=False)
