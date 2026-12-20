"""Image uploads must reach the external transport, not disappear from the prompt."""

import asyncio
import base64
import json
import sys
from io import BytesIO

import pytest
from PIL import Image
from tests.unit.api.test_local_sessions import (
    PATH,
    cli,
    register,
)
from tests.unit.api.test_local_sessions import (
    hub as hub,
)
from tests.unit.api.test_local_sessions import (
    workspace_server as workspace_server,
)


def image_payload():
    data = BytesIO()
    Image.new("RGB", (2, 2), "red").save(data, format="PNG")
    return {
        "name": "screenshot.png",
        "mime_type": "image/png",
        "data": base64.b64encode(data.getvalue()).decode(),
    }


def test_image_support_contract(hub):
    response = hub.client.get(f"{PATH}/image-support")
    assert response.status_code == 200
    assert response.json() == {"supported": True}


@pytest.mark.parametrize("provider", ["codex", "claude_code"])
def test_create_and_resume_deliver_images(hub, tmp_path, monkeypatch, provider):
    workspace_id = register(hub, tmp_path / "repo", "Repo")
    child = """
import json,sys,base64,os
from pathlib import Path
payload=sys.stdin.read()
args=sys.argv[1:]
images=[]
for idx,arg in enumerate(args):
    if arg == "--image":
        images.append(base64.b64encode(Path(args[idx+1]).read_bytes()).decode())
Path("received").write_text(json.dumps({"args":args,"payload":payload,"images":images}))
if "--json" in args:
    log=Path(os.environ["OCTOP_CODEX_SESSIONS_DIR"])/"image-native.jsonl"
    blocks=[{"type":"input_text","text":payload}]+[{"type":"input_image","image_url":"data:image/png;base64,"+data} for data in images]
    entries=[{"type":"session_meta","payload":{"id":"image-native","cwd":os.getcwd()}},{"type":"response_item","payload":{"type":"message","role":"user","content":blocks}}]
    log.parent.mkdir(parents=True,exist_ok=True)
    with log.open("a") as stream:
        for entry in entries:
            stream.write(json.dumps(entry)+chr(10))
    print(json.dumps({"type":"thread.started","thread_id":"image-native"}),flush=True)
else:
    print(json.dumps({"type":"system","subtype":"init","session_id":"image-native"}),flush=True)
"""
    monkeypatch.setattr(cli, "executable", lambda _: [sys.executable, "-u", "-c", child])
    image = image_payload()
    response = hub.client.post(
        f"{PATH}/create",
        json={
            "provider": provider,
            "workspace_id": workspace_id,
            "prompt": "describe",
            "images": [image],
        },
    )
    assert response.status_code == 200, response.text
    key = response.json()["session_key"]
    hub.client.get(f"{PATH}/turn-stream", params={"session_key": key})

    def assert_received():
        received = json.loads((tmp_path / "repo" / "received").read_text())
        if provider == "codex":
            assert received["images"] == [image["data"]]
            assert received["payload"] == "describe"
        else:
            assert "--input-format" in received["args"]
            blocks = json.loads(received["payload"])["message"]["content"]
            assert blocks[0]["text"] == "describe"
            assert blocks[1]["source"] == {
                "type": "base64",
                "media_type": "image/png",
                "data": image["data"],
            }

    assert_received()
    if provider == "codex":
        history = hub.client.get(f"{PATH}/detail", params={"session_key": key})
        assert history.status_code == 200, history.text
        assert f"data:image/png;base64,{image['data']}" in history.json()["messages"][-1]["content"]
    response = hub.client.post(
        f"{PATH}/send",
        json={
            "session_key": key,
            "prompt": "describe",
            "images": [image],
        },
    )
    assert response.status_code == 200, response.text
    hub.client.get(f"{PATH}/turn-stream", params={"session_key": key})
    assert_received()
    if provider == "codex":
        history = hub.client.get(f"{PATH}/detail", params={"session_key": key})
        assert history.status_code == 200, history.text
        assert f"data:image/png;base64,{image['data']}" in history.json()["messages"][-1]["content"]
    response = hub.client.post(
        f"{PATH}/send",
        json={
            "session_key": key,
            "prompt": "",
            "images": [image],
        },
    )
    assert response.status_code == 200, response.text
    hub.client.get(f"{PATH}/turn-stream", params={"session_key": key})


@pytest.mark.parametrize(
    "change",
    [
        {"data": "not-base64"},
        {"mime_type": "image/svg+xml"},
        {"data": base64.b64encode(b"not an image").decode()},
        {"mime_type": "image/jpeg"},
    ],
)
def test_reject_invalid_image_before_starting_engine(hub, tmp_path, change):
    workspace_id = register(hub, tmp_path / "repo", "Repo")
    response = hub.client.post(
        f"{PATH}/create",
        json={
            "provider": "codex",
            "workspace_id": workspace_id,
            "prompt": "describe",
            "images": [{**image_payload(), **change}],
        },
    )
    assert response.status_code == 422, response.text


def test_reject_too_many_images(hub, tmp_path):
    workspace_id = register(hub, tmp_path / "repo", "Repo")
    response = hub.client.post(
        f"{PATH}/create",
        json={
            "provider": "codex",
            "workspace_id": workspace_id,
            "prompt": "describe",
            "images": [image_payload()] * 5,
        },
    )
    assert response.status_code == 422, response.text


@pytest.mark.parametrize("kind", ["codex", "claude_code"])
def test_image_only_history_is_visible(kind):
    from octop.infra.workspaces.local_sessions_history import _message

    image = image_payload()
    url = f"data:{image['mime_type']};base64,{image['data']}"
    block = (
        {"type": "input_image", "image_url": url}
        if kind == "codex"
        else {
            "type": "image",
            "source": {"type": "base64", "media_type": image["mime_type"], "data": image["data"]},
        }
    )
    result = _message("user", [block], {}, 1, "")
    assert result is not None
    assert url in result.content


async def test_antigravity_image_blocks(monkeypatch, tmp_path):
    from contextlib import asynccontextmanager
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, Mock

    from octop.infra.workspaces import local_sessions_acp as acp
    from octop.infra.workspaces.local_sessions_images import LocalSessionImage

    conn = AsyncMock()
    conn.new_session.return_value = SimpleNamespace(session_id="image-session")

    @asynccontextmanager
    async def connect(*args, **kwargs):
        yield conn

    monkeypatch.setattr(acp, "connection", connect)
    monkeypatch.setattr(acp, "apply_stage_session_options", AsyncMock(return_value=""))
    image = LocalSessionImage(**image_payload())
    await acp.prompt_antigravity(
        str(tmp_path), None, "describe", None, None, Mock(), Mock(), images=[image]
    )
    blocks = conn.prompt.call_args.kwargs["prompt"]
    assert blocks[0].text == "describe"
    assert blocks[1].type == "image"
    assert blocks[1].data == image.data
    assert blocks[1].mime_type == "image/png"

    await acp.prompt_antigravity(
        str(tmp_path), "image-session", "", None, None, Mock(), Mock(), images=[image]
    )
    conn.resume_session.assert_awaited_once_with(cwd=str(tmp_path), session_id="image-session")
    conn.new_session.assert_awaited_once()
    assert conn.prompt.call_args.kwargs["session_id"] == "image-session"
    label, screenshot = conn.prompt.call_args.kwargs["prompt"]
    assert label.text == "[image]"
    assert screenshot.data == image.data

    conn.prompt.return_value = SimpleNamespace(stop_reason="cancelled")
    with pytest.raises(asyncio.CancelledError):
        await acp.prompt_antigravity(
            str(tmp_path), "image-session", "", None, None, Mock(), Mock(), images=[image]
        )
    conn.cancel.assert_not_awaited()


async def test_acp_history_retains_image_chunks():
    from types import SimpleNamespace
    from unittest.mock import Mock

    from octop.infra.workspaces.local_sessions_acp import SessionClient

    image = image_payload()
    emit = Mock()
    client = SessionClient(emit)
    await client.session_update(
        "s",
        SimpleNamespace(
            session_update="user_message_chunk",
            content=SimpleNamespace(type="image", data=image["data"], mime_type=image["mime_type"]),
        ),
    )
    emit.assert_called_once()
    assert emit.call_args.args[0] == "user"
    assert f"data:image/png;base64,{image['data']}" in emit.call_args.args[1]
