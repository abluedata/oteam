"""A private task panel can address only the current, authorized expert turn."""

import asyncio
import json
from concurrent.futures import ThreadPoolExecutor

import pytest

from tests.integration import test_private_matching_handoff as matching
from tests.unit.organization import test_private_text_turns as turns

env = turns.env
personal_chat = turns.personal_chat
chat = turns.chat
private_match = matching.private_match
URL = "/api/organization/chat-coordination/continue"


def request(item, text="腾讯的那个", command="cmd"):
    return {
        "source_id": item.source_id,
        "task_id": item.group_id,
        "expert_id": item.selected_expert_ids[0],
        "run_id": item.run_id,
        "generation": item.generation,
        "requirements_version": item.requirements_version,
        "command_id": command,
        "text": text,
    }


def start(chat, *, hold=False):
    if hold:
        chat.hold()
    assert chat.invoke("  查一下这两家发布的工具，保留版本号。\n", "first")["accepted"]
    if hold:
        chat.wait()
    else:
        chat.drain()
    return chat.items()[0]


def test_completed_panel_replay_and_previous_branch_are_distinct(chat):
    original = start(chat)
    body = request(original, "  腾讯的那个\n")
    response = chat.client.post(URL, json=body)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    child = response.json()
    assert child["parent_task_id"] == original.group_id and child["group_id"] != original.group_id
    assert child["request_text"] == body["text"] and child["selected_expert_ids"] == ["doc"]
    chat.drain()
    latest, previous = chat.items()
    assert previous.run_id == original.run_id and previous.result_excerpt == original.result_excerpt
    assert latest.delivery_status == "appended" and len(chat.reports) == 2
    prompt = chat.inputs[-1]
    assert prompt.tenant_id == "doc" and not prompt.allowed_tools
    for part in (original.request_text, original.result_excerpt, body["text"]):
        assert part in prompt.text
    replay = chat.client.post(URL, json=body)
    assert replay.status_code == 200 and replay.json()["group_id"] == child["group_id"]
    for update in ({"text": "改变内容"}, {"command_id": "another"}, {"generation": 3}):
        assert chat.client.post(URL, json={**body, **update}).status_code == 409
    assert len(chat.inputs) == len(chat.items()) == 2


def test_running_appends_replay_after_completion_and_consecutive_guidance(chat):
    first = start(chat, hold=True)
    add = request(first)
    response = chat.client.post(URL, json=add)
    assert response.status_code == 200, response.text
    assert response.json()["group_id"] == first.group_id
    assert response.json()["requirements_version"] == first.requirements_version + 1
    assert chat.client.post(URL, json={**add, "command_id": "stale"}).status_code == 409
    second = request(chat.items()[0], "不用表格", "extra")
    changed = chat.client.post(URL, json=second)
    assert changed.status_code == 200, changed.text
    chat.drain()
    [final] = chat.items()
    assert final.status == "completed" and final.requirements_version == 3
    assert final.guidance_history == [add["text"], second["text"]]
    for body in (add, second):
        assert body["text"] in chat.inputs[-1].text
        receipt = chat.client.post(URL, json=body)
        assert receipt.status_code == 200 and receipt.json()["group_id"] == final.group_id
    assert len(chat.items()) == len(chat.reports) == 1


def test_waiting_expert_requires_the_real_question_id(chat, monkeypatch):
    async def ask(msg):
        chat.inputs.append(msg)
        value = '{"question":"哪个季度？"}' if len(chat.inputs) == 1 else "已完成"
        yield {"type": "token", "content": value}
        yield {"type": "done"}

    monkeypatch.setattr(chat.org.sessions.gateway.processor, "iter_turn_chunks", ask)
    item = start(chat)
    assert item.status == "waiting" and item.question_id
    body = request(item, "第三季度")
    for q in ["", "other"]:
        assert chat.client.post(URL, json={**body, "question_id": q}).status_code == 409
    body["question_id"] = item.question_id
    assert chat.client.post(URL, json=body).status_code == 200
    chat.drain()
    [answered] = chat.items()
    assert answered.question_history == ["哪个季度？"]
    assert answered.guidance_history == ["第三季度"] and "第三季度" in chat.inputs[-1].text
    assert chat.client.post(URL, json=body).status_code == 200 and len(chat.inputs) == 2


def test_wrong_source_owner_expert_and_scope_never_create_a_task(chat):
    first = start(chat)
    body = request(first)
    services = chat.client.app.state.octop_server.services
    services.thread_repo.insert(
        thread_id="another",
        agent_id="my-chief",
        user_id=chat.owner,
        channel_type="dashboard",
        session_key="other",
    )
    assert (
        chat.client.post(URL, json=body, headers={"x-test-user": "xiaozhang_demo"}).status_code
        == 403
    )
    for change in [{"source_id": "another"}, {"expert_id": "qa"}, {"task_id": "missing"}]:
        assert chat.client.post(URL, json={**body, **change}).status_code == 403
    for change in [
        {"run_id": "other"},
        {"generation": 2},
        {"requirements_version": 2},
        {"question_id": "q"},
    ]:
        assert chat.client.post(URL, json={**body, **change}).status_code == 409
    for change in [
        {"owner": chat.owner},
        {"workspace": "private"},
        {"refs": ["x"]},
        {"interrupt": True},
        {"text": "  "},
        {"command_id": ""},
        {"generation": True},
    ]:
        assert chat.client.post(URL, json={**body, **change}).status_code == 422
    assert len(chat.inputs) == len(chat.items()) == 1


@pytest.mark.parametrize("same_command", [True, False])
def test_concurrent_reopen_accepts_only_one_successor(chat, same_command):
    first = start(chat)

    def send(command):
        return chat.client.post(URL, json=request(first, command=command))

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(send, ["a", "a" if same_command else "b"]))
    assert sorted(r.status_code for r in responses) == ([200, 200] if same_command else [200, 409])
    if same_command:
        assert responses[0].json()["group_id"] == responses[1].json()["group_id"]
    chat.drain()
    assert len(chat.inputs) == len(chat.items()) == 2


@pytest.mark.parametrize("changed", ["workspace", "expert", "revoked", "binding", "origin"])
def test_panel_rechecks_frozen_scope_before_acceptance(chat, changed):
    first = start(chat)
    services = chat.client.app.state.octop_server.services
    if changed == "expert":
        services.agent_repo.set_state("doc", "stopped")
    elif changed == "binding":
        services.settings_repo.set("private-scope:" + first.group_id, "changed")
    elif changed == "revoked":
        chat.client.portal.call(chat.org.revoke, chat.owner, first.group_id)
    else:
        with services.db.transaction() as conn:
            if changed == "origin":
                conn.execute(
                    "UPDATE organization_message_links SET created_by=? WHERE group_id=?",
                    (chat.owner + 1, first.group_id),
                )
            else:
                raw = conn.execute(
                    "SELECT plan_json FROM organization_goals WHERE group_id=?", (first.group_id,)
                ).fetchone()
                plan = json.loads(raw["plan_json"])
                plan["execution"]["workspace_id"] = "unavailable"
                conn.execute(
                    "UPDATE organization_goals SET plan_json=? WHERE group_id=?",
                    (json.dumps(plan), first.group_id),
                )
    denied = chat.client.post(URL, json=request(first))
    assert denied.status_code in {403, 409}, denied.text
    assert len(chat.inputs) == 1 and not services.settings_repo.with_prefix("private-panel:")


def test_panel_cannot_fork_after_a_chief_continuation(chat):
    original = start(chat)
    assert chat.invoke("下一轮", "next", "tell_task", task_id=original.group_id, mode="reopen")[
        "accepted"
    ]
    chat.drain()
    assert chat.client.post(URL, json=request(original)).status_code == 409
    assert len(chat.items()) == len(chat.inputs) == 2


async def test_external_panel_continuation_reaches_same_expert_and_source(
    private_match, monkeypatch
):
    client, auth, manager, chief, owner, tid, active = private_match
    tasks = manager.personal_tasks
    org = tasks.runs.org
    followup = "请只保留第二版的冲突。"
    answer = "第二版同时要求所有人导出和仅管理员导出。"
    prompts = []
    calls = matching.install_text_adapter(
        monkeypatch, {matching.REQUEST: matching.REPORT, followup: answer}, prompts=prompts
    )
    await matching.confirmed_text_handoff(private_match)
    [parent] = tasks.personal_progress(owner, tid)
    body = request(parent, followup)
    response = await client.post(URL, headers=auth, json=body)
    assert response.status_code == 200, response.text
    link = response.json()
    snap = await asyncio.wait_for(org.drain(org.principal(owner), link["run_id"]), 10)
    assert snap.status == "completed"
    replay = await client.post(URL, headers=auth, json=body)
    assert replay.json()["group_id"] == link["group_id"]
    assert link["parent_task_id"] == parent.group_id and link["selected_expert_ids"] == [active]
    assert link["request_text"] == followup
    assert len(set(calls)) == len(prompts) == 2
    assert followup in prompts[-1]
    for text in (matching.REQUEST, matching.REPORT):
        assert prompts[-1].count(text) == 1

    async def history(agent, thread):
        messages = await client.get(f"/api/agents/{agent}/threads/{thread}/history", headers=auth)
        return messages.json()["messages"]

    original, report = await history(chief, tid)
    assert original["content"][0]["text"] == matching.REPORT
    assert (
        report["id"] == f"handoff:{link['run_id']}:1:1" and report["content"][0]["text"] == answer
    )
    sent, reply = await history(active, calls[-1])
    assert sent["role"] == "user" and followup in sent["content"][0]["text"]
    assert reply["content"][0]["text"] == answer
