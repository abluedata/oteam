"""Use Oteam auth, real plugin loading and a deterministic fake CLI."""

from __future__ import annotations

import io
import json
import zipfile
from typing import Any

from octop.infra.agents.acp.plugins_mcp import plugin_tools, retain_plugin_scope

BASE = "/api/browser/ego"
ADAPTER = """
import json
from contextvars import ContextVar
trusted_host=ContextVar("trusted",default=False)
async def ego_dispatch(payload:str)->str:
    assert trusted_host.get()
    req=json.loads(payload)
    return json.dumps(dict(ok=True,tab_id="tab",image="AAAA",mime="image/png",width=30,height=20,
        frame_id="abc",popup_url="https://portal.example/remote",matched=True))
def setup(ctx):
    ctx.tool("ego_dispatch",ego_dispatch,description="internal")
"""


async def test_shared_scope(env_with_provider: Any) -> None:
    client, server, auth = env_with_provider
    zip_data = io.BytesIO()
    with zipfile.ZipFile(zip_data, "w") as z:
        z.writestr(
            "plugin.yaml", "id: plugin-ego-lite\nversion: 0.2.0\nkind: tool\nentry: main.py\n"
        )
        z.writestr("main.py", ADAPTER)
    installed = await client.post(
        "/api/plugins/upload",
        headers=auth,
        files={"file": ("ego.zip", zip_data.getvalue(), "application/zip")},
    )
    assert installed.status_code == 200, installed.text
    response = await client.post(
        "/api/agents",
        headers=auth,
        json={
            "name": "ego test",
            "config": {"providers": ["openai"], "default_model": "openai:gpt-4o-mini"},
        },
    )
    aid = response.json()["agent_id"]
    registry = server.app_runtime.agent_registry
    uid = registry.get_row(aid).user_id
    server.services.thread_repo.insert(
        thread_id="thread", agent_id=aid, user_id=uid, channel_type="web", session_key="ego"
    )
    scope = {"agent_id": aid, "thread_id": "thread"}
    page_id = (
        await client.post(
            BASE + "/pages",
            headers=auth,
            json={"name": "portal", "url": "https://portal.example/app", "resource": "prod-db"},
        )
    ).json()["page_id"]
    start = dict(**scope, page_id=page_id)
    assert (await client.post(BASE + "/bindings", headers=auth, json=start)).status_code == 403
    grant = {"agent_id": aid, "page_id": page_id, "access": "control"}
    assert (await client.put(BASE + "/grants", headers=auth, json=grant)).status_code == 200
    tools = plugin_tools(
        registry, registry.get_config(aid), agent_id=aid, user_id=uid, thread_id="thread"
    )
    assert "ego_dispatch" not in [t.name for t in tools]
    tool = next(t for t in tools if t.name == "ego_browser")
    first = json.loads(await tool.ainvoke({"op": "open", "page_id": page_id}))
    assert first["state"] == "confirm"
    base = BASE + "/bindings/" + first["session_id"]
    assert (await client.get(base + "/frame", headers=auth)).status_code == 409
    confirm = {"action": "confirm", "control_epoch": first["control_epoch"]}
    ready = (await client.post(base + "/control", headers=auth, json=confirm)).json()
    assert ready["state"] == "ready"
    assert (await client.post(base + "/control", headers=auth, json=confirm)).status_code == 409
    assert (await client.get(BASE + "/state", headers=auth, params=scope)).json()[
        "session"
    ] == ready
    assert (await client.get(base + "/frame", headers=auth)).json()["width"] == 30
    assert "vision_not_authorized" in await tool.ainvoke({"op": "frame"})
    vision = {"action": "vision", "control_epoch": ready["control_epoch"], "allow_vision": True}
    assert (await client.post(base + "/control", headers=auth, json=vision)).status_code == 200
    token = retain_plugin_scope(aid, ("ego_browser",), user_id=uid, thread_id="thread")
    body = {
        "jsonrpc": "2.0",
        "method": "tools/call",
        "id": 1,
        "params": {"name": "ego_browser", "arguments": {"op": "frame"}},
    }
    result = await client.post("/api/internal/mcp/plugins", params={"token": token}, json=body)
    assert result.status_code == 200, result.text
    assert result.json()["result"]["content"][1]["type"] == "image"
    draft = json.loads(await tool.ainvoke({"op": "prepare_shortcut"}))
    assert draft["review_steps"] == 0
    await tool.ainvoke({"op": "click", "x": 1, "y": 2, "frame_id": "abc"})
    draft = json.loads(await tool.ainvoke({"op": "prepare_shortcut"}))
    assert draft["review_steps"] == 1
    assert (
        await client.put(BASE + "/grants", headers=auth, json={**grant, "access": "deny"})
    ).status_code == 200
    assert (await client.get(base + "/frame", headers=auth)).status_code == 403
