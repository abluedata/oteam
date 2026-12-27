"""A task-panel image must be uploaded to its original expert for this exact task."""

import asyncio
import base64
import hashlib
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from acp.schema import ImageContentBlock

from octop.infra.organization import personal_panel
from tests.integration import test_private_matching_handoff as matching
from tests.integration.test_private_image_handoff import PNG, simulated_acp
from tests.integration.test_private_panel_continuation import URL, request
from tests.unit.organization import test_private_text_turns as turns

private_match = matching.private_match
env = turns.env
personal_chat = turns.personal_chat
chat = turns.chat


async def upload(client, auth, expert, params, *, data=PNG):
    return await client.post(
        f"/api/agents/{expert}/upload",
        headers=auth,
        params=params,
        files={"file": ("pic.png", data, "image/png")},
    )


async def test_explicit_upload_is_frozen_to_expert_and_task_then_replayed_once(
    private_match, monkeypatch, tmp_path
):
    client, auth, manager, chief, owner, tid, expert = private_match
    tasks = manager.personal_tasks
    org = tasks.runs.org
    matching.install_text_adapter(monkeypatch, {matching.REQUEST: matching.REPORT})
    await matching.confirmed_text_handoff(private_match)
    [parent] = tasks.personal_progress(owner, tid)
    params = {"source_id": tid, "task_id": parent.group_id}
    normal = await upload(client, auth, expert, {})
    assert normal.status_code == 200 and "upload_id" not in normal.json()
    for bad in [
        {"task_id": parent.group_id},
        {"source_id": tid},
        {**params, "source_id": "other"},
        {**params, "as_user": owner},
    ]:
        assert (await upload(client, auth, expert, bad)).status_code in (403, 422)
    assert (await upload(client, auth, chief, params)).status_code == 403
    assert (await upload(client, auth, expert, params, data=b"bad")).status_code == 409
    response = await upload(client, auth, expert, params)
    assert response.status_code == 200, response.text
    attachment = {k: response.json()[k] for k in ("workspace_path", "media_type", "upload_id")}
    assert (
        attachment["workspace_path"].startswith("inbound/")
        and attachment["media_type"] == "image/png"
    )
    body = {**request(parent, "请说明新图片的颜色"), "attachments": [attachment]}
    for patch in [
        {"workspace_path": normal.json()["workspace_path"]},
        {"workspace_path": "inbound/../other.png"},
        {"media_type": "image/jpeg"},
        {"upload_id": "fake"},
        {"agent_id": chief},
    ]:
        rejected = await client.post(
            URL, json={**body, "attachments": [{**attachment, **patch}]}, headers=auth
        )
        assert rejected.status_code in (403, 409, 422), rejected.text
    assert len(tasks.personal_progress(owner, tid)) == 1
    conn, _ = simulated_acp(monkeypatch, tmp_path)
    res, simultaneous = await asyncio.gather(
        client.post(URL, json=body, headers=auth),
        client.post(URL, json=body, headers=auth),
    )
    assert res.status_code == 200, res.text
    child = res.json()
    assert simultaneous.status_code == 200 and simultaneous.json()["group_id"] == child["group_id"]
    snap = await asyncio.wait_for(org.drain(org.principal(owner), child["run_id"]), 10)
    assert snap.status == "completed", [(s.status, s.evidence) for s in snap.steps]
    assert child["parent_task_id"] == parent.group_id and child["selected_expert_ids"] == [expert]
    assert child["image_count"] == 1
    assert "upload_id" not in res.text and attachment["workspace_path"] not in res.text
    text, image = conn.prompt.await_args.kwargs["prompt"]
    assert isinstance(image, ImageContentBlock) and base64.b64decode(image.data) == PNG
    assert (
        body["text"] in text.text and matching.REQUEST in text.text and matching.REPORT in text.text
    )
    repeat = await client.post(URL, json=body, headers=auth)
    assert repeat.status_code == 200 and repeat.json()["group_id"] == child["group_id"]
    [current] = [t for t in tasks.personal_progress(owner, tid) if t.group_id == child["group_id"]]
    other = {**request(current, command="fresh"), "attachments": [attachment]}
    assert (await client.post(URL, json=other, headers=auth)).status_code in (403, 409)
    assert current.delivery_status == "appended"
    assert (await upload(client, auth, expert, params)).status_code == 409
    conn.prompt.assert_awaited_once()


@pytest.mark.parametrize("status", ["running", "waiting"])
def test_running_and_question_turns_cannot_drop_an_uploaded_image(chat, monkeypatch, status):
    if status == "waiting":

        async def question(msg):
            chat.inputs.append(msg)
            yield {"type": "token", "content": '{"question":"哪一版？"}'}
            yield {"type": "done"}

        monkeypatch.setattr(chat.org.sessions.gateway.processor, "iter_turn_chunks", question)
    else:
        chat.hold()
    assert chat.invoke("请分析版本")["accepted"]
    if status == "running":
        chat.wait()
    else:
        chat.drain()
    [item] = chat.items()
    assert item.status == status
    body = {
        **request(item),
        "question_id": item.question_id,
        "attachments": [
            {"workspace_path": "inbound/p.png", "media_type": "image/png", "upload_id": "test"}
        ],
    }
    rejected = chat.client.post(URL, json=body)
    assert rejected.status_code == 409, rejected.text
    assert rejected.json()["error"]["details"]["reason"] == "image_not_supported"
    assert chat.items()[0].requirements_version == item.requirements_version


@pytest.mark.parametrize(
    "case", ["changed", "expired", "stopped", "duplicate", "altered_during_dispatch", "direct"]
)
def test_panel_image_input_grant_and_bytes_checked_again_at_dispatch(chat, monkeypatch, case):
    assert chat.invoke("请比较这两个版本")["accepted"]
    chat.drain()
    [parent] = chat.items()
    body = request(parent, "看图")
    reg = chat.org.sessions.registry
    target = personal_panel.authorize_upload(
        reg.personal_tasks, chat.owner, "doc", parent.source_id, parent.group_id, None
    )
    path = "inbound/upload.png"
    upload_id = target.issue(
        chat.org.db, chat.owner, path, "image/png", hashlib.sha256(PNG).hexdigest()
    )
    body["attachments"] = [
        {"workspace_path": path, "media_type": "image/png", "upload_id": upload_id}
    ]
    lookup = reg.get_agent
    download = AsyncMock(return_value=PNG)
    runtime = SimpleNamespace(workspace=SimpleNamespace(adownload_bytes=download))
    monkeypatch.setattr(reg, "get_agent", lambda key: runtime if key == "doc" else lookup(key))
    reg.providers.is_model_ref_multimodal = lambda model: True
    if case == "changed":
        download.return_value = PNG + b"changed"
    elif case == "expired":
        monkeypatch.setattr(personal_panel, "time", SimpleNamespace(time=lambda: 10**11))
    elif case == "stopped":
        chat.client.app.state.octop_server.services.agent_repo.set_state("doc", "stopped")
    elif case == "duplicate":
        body["attachments"] *= 2
    elif case == "altered_during_dispatch":
        download.side_effect = [PNG, PNG + b"replaced"]
    sent = chat.client.post(URL, json=body)
    if case in {"altered_during_dispatch", "direct"}:
        assert sent.status_code == 200, sent.text
        chat.drain()
        child, _ = chat.items()
        assert download.await_count == 2
        if case == "direct":
            assert child.status == "completed" and len(chat.inputs) == 2
            msg = chat.inputs[-1]
            assert msg.tenant_id == "doc" and msg.allowed_tools == []
            assert base64.b64decode(msg.content[1].data) == PNG
        else:
            assert child.status == "failed" and len(chat.inputs) == 1
            assert child.execution_steps[0].error == "image_unavailable"
        return
    assert sent.status_code in {403, 409}, sent.text
    assert len(chat.inputs) == len(chat.items()) == 1
    if case != "changed":
        download.assert_not_awaited()
