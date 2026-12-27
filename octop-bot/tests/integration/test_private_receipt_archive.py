"""Real private task history, receipt selection, and reversible queue archival."""

import json
from concurrent.futures import ThreadPoolExecutor

from octop.infra.agents.middleware.team_dispatch import CONFIG_KEY
from octop.infra.db.repos.thread_messages import ThreadMessageRepo
from octop.infra.organization.message_links import MessageLinks
from tests.integration import test_private_panel_continuation as panel

env = panel.env
personal_chat = panel.personal_chat
chat = panel.chat
ARCHIVE = "/api/organization/chat-coordination/archive"
MESSAGES = "/api/organization/message-links"
PERSONAL = "/api/organization/personal-tasks"
OTHER = {"x-test-user": "xiaozhang_demo"}


def archive(item, archived=True):
    return {
        "source_id": item.source_id,
        "task_id": item.group_id,
        "link_id": item.link_id,
        **item.version_snapshot(),
        "archived": archived,
    }


def quote(item):
    return {
        **panel.request(item, "续做这份，保留出处。", command="quote-" + item.group_id),
        "quote": {
            "link_id": item.link_id,
            "message_id": f"handoff:{item.run_id}:{item.generation}:{item.requirements_version}",
        },
    }


def projected(chat):
    # The test adapter captures appended messages instead of publishing a dashboard projection.
    chat.history(*[(mid, "ai", text, chat.owner) for _, mid, text in chat.reports])


def listed(chat, item, *, include=False, other=False, personal=False):
    params = {"include_archived": include}
    if not personal:
        params.update(source_kind="chat_thread", source_id=item.source_id)
    response = chat.client.get(
        PERSONAL if personal else MESSAGES, params=params, headers=OTHER if other else {}
    )
    assert response.status_code == 200, response.text
    return response.json()["items"]


def test_quote_same_text_targets_the_selected_receipt_only(chat, monkeypatch):
    async def identical(msg):
        chat.inputs.append(msg)
        yield {"type": "token", "content": "核对完成"}
        yield {"type": "done"}

    monkeypatch.setattr(chat.org.sessions.gateway.processor, "iter_turn_chunks", identical)
    for i in [1, 2]:
        assert chat.invoke(f"只看文档 {i}", f"job-{i}")["accepted"]
        chat.drain()
    newer, older = chat.items()
    assert older.result_excerpt == newer.result_excerpt
    projected(chat)
    body = quote(older)
    conflict = {**body, "quote": quote(newer)["quote"]}
    assert chat.client.post(panel.URL, json=conflict).status_code == 409
    reply = chat.client.post(panel.URL, json=body)
    assert reply.status_code == 200, reply.text
    assert reply.json()["parent_task_id"] == older.group_id
    chat.drain()
    assert older.request_text in chat.inputs[-1].text
    assert newer.request_text not in chat.inputs[-1].text
    assert chat.client.post(panel.URL, json=body).json()["group_id"] == reply.json()["group_id"]
    assert chat.client.post(panel.URL, json={**body, "command_id": "fork"}).status_code == 409
    assert len(chat.items()) == len(chat.inputs) == 3


def test_untrusted_receipts_cannot_target_another_task_or_user(chat):
    item = panel.start(chat)
    body = quote(item)
    assert chat.client.post(panel.URL, json=body, headers=OTHER).status_code == 403
    assert chat.client.post(panel.URL, json={**body, "source_id": "other"}).status_code == 403
    for override in [
        {"message_id": "unrelated"},
        {"link_id": item.link_id + 1},
        {"message_id": f"handoff:{item.run_id}:1:2"},
    ]:
        forged = {**body, "quote": {**body["quote"], **override}}
        assert chat.client.post(panel.URL, json=forged).status_code == 409
    chat.history((body["quote"]["message_id"], "human", "不可信发言", chat.owner))
    assert chat.client.post(panel.URL, json=body).status_code == 409
    projected(chat)
    repo = ThreadMessageRepo(chat.org.db)
    repo.mark_projection(item.source_id, "pending")
    assert chat.client.post(panel.URL, json=body).status_code == 409
    repo.mark_projection(item.source_id, "ready")
    chat.client.portal.call(chat.org.revoke, chat.owner, item.group_id)
    assert chat.client.post(panel.URL, json=body).status_code == 403
    assert len(chat.inputs) == 1


def test_archive_and_restore_entire_conversation_without_reviving_old_candidates(chat):
    assert chat.invoke("另一件事", "independent")["accepted"]
    chat.drain()
    other = chat.items()[0]
    parent = panel.start(chat)
    assert chat.client.post(panel.URL, json=panel.request(parent)).status_code == 200
    chat.drain()
    child = chat.items()[0]
    projected(chat)
    assert chat.client.post(ARCHIVE, json=archive(parent)).status_code == 409
    body = archive(child)
    response = chat.client.post(ARCHIVE, json=body)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    archived = {parent.group_id, child.group_id}
    assert {i["group_id"] for i in response.json()["items"]} == archived
    assert chat.client.post(ARCHIVE, json=body).json() == response.json()
    for personal in [True, False]:
        assert [i["group_id"] for i in listed(chat, child, personal=personal)] == [other.group_id]
        history = listed(chat, child, personal=personal, include=True)
        assert len(history) == 3
        hidden = [i for i in history if i.get("archived_at")]
        assert {i["group_id"] for i in hidden} == archived
        assert all(i["result_excerpt"] and not i["can_guide"] and not i["can_stop"] for i in hidden)
        assert not listed(chat, child, personal=personal, include=True, other=True)
    assert [i.group_id for i in chat.items()] == [other.group_id]
    links = MessageLinks(chat.runs)
    assert links.personal_progress(chat.owner, child.source_id, limit=1) == [other]
    assert not chat.org.goals.allows(chat.owner, child.group_id, "read")
    assert chat.client.post(panel.URL, json=quote(child)).status_code == 403
    assert (
        chat.client.post(panel.URL, json=panel.request(child, command="manual")).status_code == 403
    )
    assert not chat.invoke("重开", "next", "tell_task", task_id=child.group_id, mode="reopen")[
        "accepted"
    ]
    assert len(chat.inputs) == 3
    restore = archive(child, False)
    assert chat.client.post(ARCHIVE, json=restore, headers=OTHER).status_code == 403
    assert chat.client.post(ARCHIVE, json=restore).status_code == 200
    assert [i.group_id for i in chat.items()] == [child.group_id, parent.group_id, other.group_id]
    assert chat.client.post(panel.URL, json=quote(child)).status_code == 200
    chat.drain()
    assert chat.items()[0].parent_task_id == child.group_id
    assert parent.request_text in chat.inputs[-1].text


def test_archive_requires_matching_user_private_thread_link_and_current_version(chat):
    item = panel.start(chat)
    body = archive(item)
    assert chat.client.post(ARCHIVE, json=body, headers=OTHER).status_code == 403
    assert chat.client.post(ARCHIVE, json={**body, "source_id": "elsewhere"}).status_code == 403
    for change in [
        {"link_id": item.link_id + 1},
        {"run_id": "other"},
        {"generation": 2},
        {"requirements_version": 2},
    ]:
        assert chat.client.post(ARCHIVE, json={**body, **change}).status_code == 409
    for change in [{"owner_id": chat.owner}, {"archived": "false"}, {"generation": True}]:
        assert chat.client.post(ARCHIVE, json={**body, **change}).status_code == 422
    assert chat.items() == [item]
    chat.client.portal.call(chat.org.revoke, chat.owner, item.group_id)
    assert chat.client.post(ARCHIVE, json=body).status_code == 403


def test_archive_does_not_hide_running_work(chat):
    item = panel.start(chat, hold=True)
    response = chat.client.post(ARCHIVE, json=archive(item))
    chat.drain()
    assert response.status_code == 409
    assert chat.items()[0].status == "completed"


def test_archive_and_continuation_cannot_both_commit(chat):
    item = panel.start(chat)
    with ThreadPoolExecutor(max_workers=2) as pool:
        archiving = pool.submit(chat.client.post, ARCHIVE, json=archive(item))
        continuing = pool.submit(chat.client.post, panel.URL, json=panel.request(item))
        statuses = archiving.result().status_code, continuing.result().status_code
    assert statuses in {(200, 403), (200, 409), (409, 200)}, statuses
    chat.drain()
    assert len(chat.items()) == (0 if statuses[0] == 200 else 2)


def test_a_finished_task_with_a_successor_cannot_be_reopened_by_chief(chat):
    parent = panel.start(chat)
    assert chat.client.post(panel.URL, json=panel.request(parent)).status_code == 200
    chat.drain()
    attempted = chat.invoke(
        "继续原任务", "fork", "tell_task", task_id=parent.group_id, mode="reopen"
    )
    assert not attempted["accepted"]
    assert len(chat.items()) == len(chat.inputs) == 2


def test_archiving_a_failure_preserves_history_and_rejects_replay_of_initial_command(
    chat, monkeypatch
):
    async def fail(msg):
        chat.inputs.append(msg)
        yield {"type": "error"}

    monkeypatch.setattr(chat.org.sessions.gateway.processor, "iter_turn_chunks", fail)
    failed = panel.start(chat)
    assert failed.status == "failed"
    assert chat.client.post(ARCHIVE, json=archive(failed)).status_code == 200
    assert not chat.items()
    assert not chat.invoke(failed.request_text, "first")["accepted"]
    assert len(chat.inputs) == 1
    assert listed(chat, failed, include=True)[0]["status"] == "failed"
    assert chat.client.post(ARCHIVE, json=archive(failed, False)).status_code == 200
    assert chat.items() == [failed]


def test_quoted_round_preserves_model_images_and_owner_can_review_archived_materials(
    chat, monkeypatch
):
    import hashlib
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from octop.infra.organization.personal_panel import authorize_upload
    from tests.integration.test_private_image_handoff import PNG

    parent = panel.start(chat)
    projected(chat)
    reg = chat.org.sessions.registry
    target = authorize_upload(
        reg.personal_tasks, chat.owner, "doc", parent.source_id, parent.group_id, None
    )
    path = "inbound/photo.png"
    upload_id = target.issue(
        chat.org.db, chat.owner, path, "image/png", hashlib.sha256(PNG).hexdigest()
    )
    original = reg.get_agent
    download = AsyncMock(return_value=PNG)
    runtime = SimpleNamespace(workspace=SimpleNamespace(adownload_bytes=download))
    monkeypatch.setattr(reg, "get_agent", lambda key: runtime if key == "doc" else original(key))
    reg.providers.is_model_ref_multimodal = lambda model: True
    reg.is_auto_route_model_available = lambda model: model == "stub/next"
    body = {
        **quote(parent),
        "round_model": {"model": "stub/next"},
        "attachments": [
            {"workspace_path": path, "media_type": "image/png", "upload_id": upload_id}
        ],
    }
    result = chat.client.post(panel.URL, json=body)
    assert result.status_code == 200, result.text
    chat.drain()
    child = chat.items()[0]
    assert child.execution_steps[0].model == "stub/next"
    assert child.image_count == 1 and child.parent_task_id == parent.group_id
    assert chat.client.post(ARCHIVE, json=archive(child)).status_code == 200
    preview = f"/api/organization/chat-coordination/{child.group_id}/materials/0?source_id={child.source_id}"
    assert chat.client.get(preview, headers=OTHER).status_code == 403
    assert chat.client.get(preview).content == PNG
    assert not chat.org.goals.allows(chat.owner, child.group_id, "execute")


private_match = panel.private_match


async def test_managed_chief_history_round_trips_the_receipt_and_hides_archived_candidates(
    private_match, monkeypatch
):
    client, auth, manager, chief, owner, tid, _ = private_match
    tasks = manager.personal_tasks
    match = panel.matching
    followup = "续做这份，保留出处。"
    match.install_text_adapter(monkeypatch, {match.REQUEST: match.REPORT, followup: "可复查。"})
    await match.confirmed_text_handoff(private_match)
    [root] = tasks.personal_progress(owner, tid)
    response = await client.post(panel.URL, json=quote(root), headers=auth)
    assert response.status_code == 200, response.text
    org = tasks.runs.org
    snap = await org.drain(org.principal(owner), response.json()["run_id"])
    assert snap.status == "completed"
    child, _ = tasks.personal_progress(owner, tid)
    archived = await client.post(ARCHIVE, json=archive(child), headers=auth)
    assert archived.status_code == 200, archived.text
    after = await match.turn(manager, chief, owner, tid, "after", "查看进度")
    assert after["configurable"]["personal_request"]["tasks"] == {}
    history = await client.get(f"/api/agents/{chief}/threads/{tid}/history", headers=auth)
    assert [m["id"] for m in history.json()["messages"]] == [
        quote(item)["quote"]["message_id"] for item in (root, child)
    ]
    restored = await client.post(ARCHIVE, json=archive(child, False), headers=auth)
    assert restored.status_code == 200, restored.text
    assert [i.group_id for i in tasks.personal_progress(owner, tid)] == [
        child.group_id,
        root.group_id,
    ]
    active = await match.turn(manager, chief, owner, tid, "restored", "查看进度")
    previews = json.loads(active["configurable"][CONFIG_KEY].splitlines()[-1])["tasks"]
    actions = {preview["task_id"]: preview["actions"] for preview in previews}
    assert "reopen" in actions[child.group_id]
    assert actions[root.group_id] == ["progress"]
