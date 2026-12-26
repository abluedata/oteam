"""Scoped Oteam HTTP tools for Pi. URLs and capability tokens stay in this process."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx

from acp.schema import HttpMcpServer
from octop.infra.agents.acp.pi_rpc import PiError, Record
from octop.infra.agents.acp.turn import LOOPBACK_NAMES

WORKSPACE_SERVER = "octop-team-workspace"


def _endpoint(server: Any) -> bool:
    if not isinstance(server, HttpMcpServer) or server.headers:
        return False
    url = urlsplit(server.url)
    return (
        server.name in LOOPBACK_NAMES
        and url.scheme in ("http", "https")
        and url.hostname in ("localhost", "127.0.0.1", "::1")
        and url.username is None
        and url.password is None
        and url.path == "/api/internal/mcp/" + server.name.removeprefix("octop-")
        and bool(parse_qs(url.query).get("token"))
    )


async def _post(server: HttpMcpServer, method: str, params: Record) -> Record:
    try:
        async with httpx.AsyncClient(
            trust_env=False, timeout=120 if method == "tools/call" else 8
        ) as client:
            response = await client.post(
                server.url, json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params}
            )
            response.raise_for_status()
            result = response.json().get("result")
            if isinstance(result, dict):
                return result
    except (httpx.HTTPError, ValueError, AttributeError):
        pass
    raise PiError("Oteam tool endpoint unavailable")


class PiTools:
    def __init__(self) -> None:
        self.specs: dict[str, Record] = {}
        self.targets: dict[str, tuple[HttpMcpServer, str]] = {}
        self.pending: dict[str, Record] = {}
        self.workspace = False

    @classmethod
    async def create(cls, profile: str, servers: list[Any]) -> PiTools:
        tools = cls()
        if not servers:
            return tools
        from octop.infra.workspaces.assignment_copy import FILE_TOOLS

        for server in servers:
            if profile == "private":
                if len(servers) != 1 or not _endpoint(server) or server.name != WORKSPACE_SERVER:
                    raise PiError("Expected the assigned Oteam workspace")
            elif profile != "managed" or not _endpoint(server):
                continue
            tools.workspace |= server.name == WORKSPACE_SERVER
            result = await _post(server, "tools/list", {})
            for spec in result.get("tools", []):
                if not isinstance(spec, dict):
                    continue
                name = spec.get("name")
                if not isinstance(name, str) or not re.fullmatch(r"[\w.-]+", name):
                    continue
                if profile == "private" and name not in FILE_TOOLS:
                    continue
                key = f"mcp__{server.name}__{name}"
                tools.targets[key] = (server, name)
                tools.specs[key] = {
                    "description": spec.get("description") or name,
                    "parameters": spec.get("inputSchema") or {"type": "object", "properties": {}},
                }
        if tools.workspace and not any(
            s.name == WORKSPACE_SERVER for s, _ in tools.targets.values()
        ):
            raise PiError("No workspace tools available")
        return tools

    def save_specs(self, folder: str) -> str:
        # Tool schemas can exceed the OS environment size limit. No endpoints or secrets here.
        path = Path(folder) / "tools.json"
        path.write_text(json.dumps(self.specs), encoding="utf-8")
        return str(path)

    def describe(self, call: Record) -> Record:
        server, name = self.targets[call["name"]]
        return {
            "toolCallId": call["id"],
            "title": f"{server.name}: {name}",
            "kind": "other",
            "rawInput": {"server": server.name, "tool": name, "arguments": call["args"]},
        }

    async def execute(self, event: Record) -> Record:
        # The extension redeems the exact approved call once, without resubmitting arguments.
        key = event.get("placeholder")
        call = self.pending.pop(key, None) if isinstance(key, str) else None
        if call is None:
            return {"cancelled": True}
        target, name = self.targets[call["name"]]
        try:
            result = await _post(target, "tools/call", {"name": name, "arguments": call["args"]})
        except PiError:
            return {"cancelled": True}
        return {
            "value": json.dumps(
                {"content": result.get("content", []), "isError": bool(result.get("isError"))}
            )
        }
