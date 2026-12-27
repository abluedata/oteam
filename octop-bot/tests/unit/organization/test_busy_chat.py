"""A second private question must finish before the first turn releases its writer."""

import asyncio
import json
from types import SimpleNamespace

import pytest
from langchain_core.messages import AIMessage
from tests.unit.organization import test_private_text_turns as turns

from octop.infra.gateway.hitl.store import HitlPendingStore
from octop.infra.gateway.steer.coordinator import SteerCoordinator

env = turns.env
personal_chat = turns.personal_chat
chat = turns.chat
URL = "/api/organization/chat-coordination/parallel"
TID = "chief-thread"
CHIEF = "my-chief"


@pytest.fixture
def busy(chat):
    sessions = chat.org.sessions
    server = chat.client.app.state.octop_server
    services = server.services
    registry, gateway = sessions.registry, sessions.gateway
    gateway.steer = SteerCoordinator()
    hub = gateway.ws_hub
    hub.mark_turn_active(TID)
    store = HitlPendingStore()
    gateway.processor.hitl_coordinator = SimpleNamespace(store=store)
    decisions, prompts, saved = [], [], []
    writing = asyncio.Event()
    writing.set()

    async def infer(messages):
        prompts.append(messages)
        choice = decisions.pop(0)
        if callable(choice):
            choice = choice()
        return AIMessage(content=choice if isinstance(choice, str) else json.dumps(choice))

    async def append(chief, tid, mid, text, check, **options):
        if "exchange" in options:
            await writing.wait()
            check()
            saved.append((chief, tid, mid, text, options["exchange"]))
        else:
            check()
            chat.reports.append((tid, mid, text))

    registry._repos = services
    registry.get_row = services.agent_repo.get
    registry.get_thread_model = lambda *_: "stub/test"
    registry.host_models = SimpleNamespace(
        get=lambda model: SimpleNamespace(
            chat_model=SimpleNamespace(ainvoke=infer), model_ref=model
        )
    )
    registry.append_background_message = append

    def post(text, choice=None, *, key=None, headers=None, **kwargs):
        if choice is not None:
            decisions.append(choice)
        return chat.client.post(
            URL,
            headers=headers or {},
            json=dict(
                source_id=TID, text=text, command_id=key or f"{len(prompts) + 1:032x}", **kwargs
            ),
        )

    def pause():
        store.register(
            thread_id=TID,
            agent_id=CHIEF,
            user_id=chat.owner,
            session_key="local",
            channel_type="dashboard",
            action_requests=[{"name": "ask"}],
            review_configs=None,
        )

    yield SimpleNamespace(
        post=post,
        pause=pause,
        prompts=prompts,
        hub=hub,
        saved=saved,
        writing=writing,
        services=services,
        registry=registry,
        decisions=decisions,
    )
    chat.client.portal.call(writing.set)
    chat.client.portal.call(hub.mark_turn_idle, TID)


def test_ordinary_question_finishes_while_writer_locked_and_retries_once(chat, busy):
    busy.writing.clear()
    text = "你刚才提到派活，是什么意思？"
    key = "c" * 32
    try:
        response = busy.post(text, {"action": "answer", "text": "把一项工作交给专家。"}, key=key)
        assert response.status_code == 200, response.text
        assert response.json()["kind"] == "answer"
        assert response.json()["text"] == "把一项工作交给专家。"
        assert busy.hub.is_turn_active(TID) and not chat.items() and not busy.saved
        assert busy.post(text, key=key).json() == response.json()
        assert busy.post("改写原话", key=key).status_code == 409
        assert len(busy.prompts) == 1
    finally:
        chat.client.portal.call(busy.writing.set)
        chat.client.portal.call(busy.hub.mark_turn_idle, TID)

    async def wait_written():
        async with asyncio.timeout(2):
            while not busy.saved:
                await asyncio.sleep(0.01)

    chat.client.portal.call(wait_written)
    (record,) = busy.saved
    assert record[:2] == (CHIEF, TID)
    assert record[3] == response.json()["text"]


def test_natural_dispatch_then_guide_does_not_start_another_expert(chat, busy):
    chat.hold()
    text = "另开一项工作，请功能文档梳理专家列出验收条件。"
    response = busy.post(text, {"action": "delegate", "assistant": "doc"})
    assert response.status_code == 200, response.text
    assert response.json()["kind"] == "accepted"
    chat.wait()
    (task,) = chat.items()
    assert task.source_message_id == response.json()["message_id"]
    assert text in chat.inputs[0].text
    extra = "刚才那份验收条件，再加上导出权限，不要新建任务。"
    reply = busy.post(extra, {"action": "append", "task_id": task.group_id})
    assert reply.status_code == 200 and reply.json()["kind"] == "accepted", reply.text
    (updated,) = chat.items()
    assert updated.group_id == task.group_id
    assert updated.requirements_version > task.requirements_version
    assert busy.hub.is_turn_active(TID)


def test_two_independent_jobs_to_one_expert_do_not_block_another_question(chat, busy):
    chat.hold()
    delegate = {"action": "delegate", "assistant": "doc"}
    jobs = ["请功能文档梳理专家起草导出说明", "另开一项，请功能文档梳理专家整理扫码需求"]
    receipts = [busy.post(job, delegate).json() for job in jobs]
    assert all(receipt["kind"] == "accepted" for receipt in receipts)

    async def started():
        async with asyncio.timeout(4):
            while len(chat.inputs) < 2:
                await asyncio.sleep(0.01)

    chat.client.portal.call(started)
    tasks = chat.items()
    assert len(tasks) == 2 and all(item.status == "running" for item in tasks)
    assert {item.source_message_id for item in tasks} == {r["message_id"] for r in receipts}
    assert len({item.run_id for item in tasks}) == 2
    assert len({item.execution_steps[0].session_id for item in tasks}) == 2
    assert all(msg.tenant_id == "doc" for msg in chat.inputs)
    assert all(sum(job in msg.text for job in jobs) == 1 for msg in chat.inputs)
    answer = busy.post("现在进度怎么样？", {"action": "answer", "text": "两项都在执行。"})
    assert answer.json()["kind"] == "answer" and busy.hub.is_turn_active(TID)
    visible = json.loads(busy.prompts[-1][1].content)["context"]["tasks"]
    assert {item["task_id"] for item in visible} == {task.group_id for task in tasks}
    chat.client.portal.call(busy.hub.mark_turn_idle, TID)
    chat.drain()
    assert len(chat.inputs) == len(chat.reports) == 2


def test_busy_batch_keeps_each_job_and_its_shared_limits_with_the_right_expert(chat, busy):
    jobs = ["请功能文档梳理专家整理导出规则", "请质量专家列出扫码用例"]
    text = "分开交办。" + "；".join(jobs) + "。每项限八十字。"
    choice = {"action": "batch", "assistant_ids": ["doc", "qa"], "assignments": jobs}
    for invalid in [
        {"assistant_ids": ["doc", "other"]},
        {"assistant_ids": ["qa", "doc"]},
        {"assignments": [jobs[0], "改写第二项"]},
        {"assistant_ids": ["doc"]},
    ]:
        assert busy.post(text, {**choice, **invalid}).json()["kind"] == "clarify"
        assert not chat.items()
    key = "e" * 32
    response = busy.post(text, choice, key=key).json()
    assert response["kind"] == "accepted" and response["receipt"]["count"] == 2
    assert busy.post(text, key=key).json() == response
    assert busy.hub.is_turn_active(TID)
    chat.client.portal.call(busy.hub.mark_turn_idle, TID)
    chat.drain()
    assert len(chat.inputs) == len(chat.reports) == len(chat.items()) == 2
    assert {item.source_message_id for item in chat.items()} == {response["message_id"]}
    for msg in chat.inputs:
        expected = 0 if msg.tenant_id == "doc" else 1
        assert jobs[expected] in msg.text and jobs[1 - expected] not in msg.text
        assert "每项限八十字" in msg.text


def test_busy_joint_delivery_preserves_approval_and_never_splits_the_result(chat, busy):
    busy.services.settings_repo.set(f"octop_bot:auto_dispatch_models:{chat.owner}", "[]")
    choice = {"action": "team", "assistant_ids": ["doc", "qa"]}
    text = "请功能文档梳理专家和质量专家共同交付一份验收报告"
    answer = busy.post(text, choice).json()
    assert answer["kind"] == "proposal" and not chat.items()
    assert chat.confirm(answer["receipt"]).status_code == 200
    [group] = chat.items()
    assert set(group.selected_expert_ids) == {"doc", "qa"}


def test_partial_batch_does_not_claim_nothing_started_or_resubmit_first_job(
    chat, busy, monkeypatch
):
    tasks = busy.registry.personal_tasks
    coordinate = tasks.coordinate

    async def retract(*args, **kwargs):
        accepted = await coordinate(*args, **kwargs)
        chat.history(("prior", "human", "已撤回", chat.owner))
        return accepted

    chat.history(("prior", "human", "共同依据", chat.owner))
    monkeypatch.setattr(tasks, "coordinate", retract)
    jobs = ["第一项", "第二项"]
    choice = {
        "action": "batch",
        "assistant_ids": ["doc", "qa"],
        "assignments": jobs,
        "refs": ["prior"],
    }
    key = "f" * 32
    result = busy.post("\n".join(jobs), choice, key=key).json()
    assert result["receipt"]["started"] == 1 and "1" in result["text"]
    assert busy.post("\n".join(jobs), key=key).json() == result
    assert len(chat.items()) == 1


@pytest.mark.parametrize(
    "text,choice",
    [
        ("把那个也改一下", {"action": "clarify", "text": "请指定要补充的任务。"}),
        ("补充说明", {"action": "append", "task_id": "unrelated"}),
        ("查下进度", {"action": "delegate", "assistant": "nonexistent"}),
        ("不要派活，解释一下", {"action": "delegate", "assistant": "doc"}),
        ("试一下", {"action": "delegate", "assistant": "doc", "text": "伪造命令"}),
        ("先不要执行", "not a routing decision"),
    ],
)
def test_uncertainty_or_invalid_output_never_dispatches(chat, busy, text, choice):
    response = busy.post(text, choice)
    assert response.status_code == 200 and response.json()["kind"] == "clarify", response.text
    assert not chat.items() and not chat.inputs


def test_permission_idle_and_hitl_are_checked_before_inference(chat, busy):
    assert busy.post("问", headers={"x-test-user": "xiaozhang_demo"}).status_code == 403
    assert busy.post("问", task_id="foreign").status_code == 422
    busy.hub.mark_turn_idle(TID)
    assert busy.post("问").json()["kind"] == "inactive"
    busy.hub.mark_turn_active(TID)
    busy.pause()
    assert busy.post("问").status_code == 409
    assert not busy.prompts and not chat.items()


def test_pending_preview_is_private_read_only_and_expires_with_the_write(chat, busy):
    question = "检查进度"
    answer = busy.post(question, {"action": "answer", "text": "还在处理。"}).json()
    path = URL + "?source_id=" + TID
    assert chat.client.get(path, headers={"x-test-user": "xiaozhang_demo"}).status_code == 403
    for _ in range(2):
        preview = chat.client.get(path)
        assert preview.status_code == 200
        assert "no-store" in preview.headers["cache-control"]
        [turn] = preview.json()
        assert turn["message_id"] == answer["message_id"]
        assert turn["text"] == question and turn["reply"] == answer
    assert len(busy.prompts) == 1 and not chat.items()
    chat.client.portal.call(busy.hub.mark_turn_idle, TID)

    async def written():
        async with asyncio.timeout(2):
            while not busy.saved:
                await asyncio.sleep(0.01)

    chat.client.portal.call(written)
    assert chat.client.get(path).json() == []


def test_pause_appearing_during_inference_prevents_side_effects(chat, busy):
    def decision():
        busy.pause()
        return {"action": "delegate", "assistant": "doc"}

    assert busy.post("请安排专家", decision).status_code == 409
    assert not chat.items()


def test_confirmation_is_not_granted_by_a_parallel_turn(chat, busy):
    busy.services.settings_repo.set(f"octop_bot:auto_dispatch_models:{chat.owner}", "[]")
    response = busy.post("请文档专家梳理验收条件", {"action": "delegate", "assistant": "doc"})
    assert response.status_code == 200 and response.json()["kind"] == "proposal", response.text
    assert not chat.items()
    assert chat.confirm(response.json()["receipt"]).status_code == 200
    assert len(chat.items()) == 1


def test_auto_selection_cannot_claim_a_preapproved_model(chat, busy):
    busy.registry.providers.list_auto_route_candidates = lambda **kw: [
        SimpleNamespace(ref="stub/manual")
    ]
    busy.services.settings_repo.set(f"octop_bot:auto_dispatch_models:{chat.owner}", '["auto"]')
    response = busy.post(
        "请文档专家起草验收条件", {"action": "delegate", "assistant": "doc"}, model_ref="auto"
    )
    assert response.status_code == 200 and response.json()["kind"] == "proposal", response.text
    assert not chat.items()


def test_model_alias_cannot_read_the_private_briefing_with_a_revoked_model(chat, busy):
    busy.registry.model_ref_allowed_for_user = lambda owner, model: model != "stub/revoked"
    get = busy.registry.host_models.get
    busy.registry.host_models.get = lambda model: get("stub/revoked")
    response = busy.post("问个问题", {"action": "answer", "text": "无权回答"}, model_ref="alias")
    assert response.status_code == 403, response.text
    assert not busy.prompts and not chat.items()


@pytest.mark.parametrize("mode", ["ask", "plan"])
def test_read_only_mode_enforced_from_both_composer_and_thread(chat, busy, mode):
    decision = {"action": "delegate", "assistant": "doc"}
    assert busy.post("查进度", decision, read_only=True).json()["kind"] == "clarify"
    busy.services.thread_repo.update_composer(TID, conversation_mode=mode)
    assert busy.post("再查进度", decision, read_only=False).json()["kind"] == "clarify"
    assert busy.post("问题", {"action": "answer", "text": "答案"}).json()["kind"] == "answer"
    assert not chat.items()


def test_guide_reply_only_targets_live_question_and_preserves_original(chat, busy, monkeypatch):
    async def ask(msg):
        chat.inputs.append(msg)
        content = '{"question":"采用哪一版？"}' if len(chat.inputs) == 1 else "已采用"
        yield {"type": "token", "content": content}
        yield {"type": "done"}

    monkeypatch.setattr(chat.org.sessions.gateway.processor, "iter_turn_chunks", ask)
    gid = chat.invoke(turns.D)["task_ids"][0]
    chat.drain()
    (waiting,) = chat.items()
    assert waiting.status == "waiting"
    decision = {"action": "reply", "task_id": gid, "question_id": "old"}
    assert busy.post("采用第二版", decision).json()["kind"] == "clarify"
    assert len(chat.inputs) == 1
    decision["question_id"] = waiting.question_id
    accepted = busy.post("改用第一版，请保留摘要", decision)
    assert accepted.json()["kind"] == "accepted", accepted.text
    chat.client.portal.call(busy.hub.mark_turn_idle, TID)
    chat.drain()
    (finished,) = chat.items()
    assert finished.group_id == gid and finished.status == "completed"
    assert "改用第一版，请保留摘要" in chat.inputs[1].text


def test_archived_task_not_in_choices_and_not_reopened(chat, busy):
    gid = chat.invoke(turns.D)["task_ids"][0]
    chat.drain()
    (done,) = chat.items()
    body = {
        "source_id": TID,
        "task_id": gid,
        "link_id": done.link_id,
        **done.version_snapshot(),
        "archived": True,
    }
    response = chat.client.post("/api/organization/chat-coordination/archive", json=body)
    assert response.status_code == 200, response.text
    decision = {"action": "reopen", "task_id": gid}
    assert busy.post("再来一轮", decision).json()["kind"] == "clarify"
    assert not json.loads(busy.prompts[0][1].content)["context"]["tasks"]
    assert len(chat.inputs) == 1 and not chat.items()


def test_active_mode_and_execution_engine_are_rechecked(chat, busy):
    def change():
        busy.registry.effective_managed_runner = lambda _: "codex"
        return {"action": "delegate", "assistant": "doc"}

    response = busy.post("请文档专家起草", change)
    assert response.status_code == 409, response.text
    assert not chat.items()


def test_parallel_answers_are_context_but_not_dispatch_instructions(chat, busy):
    assert busy.post("解释 A", {"action": "answer", "text": "A 是第一版"}).status_code == 200
    assert busy.post("它是哪一版？", {"action": "answer", "text": "第一版"}).status_code == 200
    second = json.loads(busy.prompts[-1][1].content)
    assert second["request"] == "它是哪一版？"
    assert "A 是第一版" in json.dumps(second["context"], ensure_ascii=False)
    assert not chat.items()


def test_same_thread_visible_material_and_unknown_ref_cannot_be_swapped(chat, busy):
    chat.history(
        ("source", "human", turns.B, chat.owner), ("other", "human", "不能外发", chat.owner + 1)
    )
    choice = {"action": "delegate", "assistant": "doc", "refs": ["other"]}
    assert busy.post(turns.C, choice).json()["kind"] == "clarify"
    assert not chat.items()
    choice["refs"] = ["source"]
    assert busy.post(turns.C, choice).json()["kind"] == "accepted"
    chat.client.portal.call(busy.hub.mark_turn_idle, TID)
    chat.drain()
    assert len(chat.inputs) == 1 and turns.B in chat.inputs[0].text
    assert "不能外发" not in chat.inputs[0].text
    assert "不能外发" not in busy.prompts[0][1].content


def test_stream_read_only_survives_client_mode_change(chat, busy):
    steer = chat.org.sessions.gateway.steer
    steer.begin_turn(TID, user_id=chat.owner)
    steer.remember_context(TID, {"conversation_mode": "plan"})
    response = busy.post("请起草", {"action": "delegate", "assistant": "doc"})
    assert response.json()["kind"] == "clarify"
    assert not chat.items()


def test_closing_stops_pending_history_without_new_work(chat, busy):
    busy.writing.clear()
    busy.post("问题", {"action": "answer", "text": "答案"})
    chat.client.portal.call(chat.org.sessions.parallel_chat.shutdown)
    assert busy.post("再问").status_code == 409
    assert not busy.saved and not chat.items()
