"""Private chief tools, real isolated task journal and a deliberately stalled text adapter."""

import asyncio
import hashlib
import json
import logging
from types import SimpleNamespace

import pytest
from tests.unit.organization import test_message_links as links

from octop.infra.agents.bot_tools import chief_tools
from octop.infra.db.repos.thread_messages import ThreadMessageInput, ThreadMessageRepo
from octop.infra.errors import OctopError
from octop.infra.gateway.threads import ThreadRegistry
from octop.infra.gateway.ws.ws_hub import WebSocketHub
from octop.infra.organization.expert_sessions import ExpertSessions
from octop.infra.organization.message_links import MessageLinks

env = links.env
personal_chat = links.personal_chat

DOC = "功能文档梳理专家"
LIMIT = "只依据上述材料输出文字，不读取用户项目资料，不修改其他数据、文件、代码或设置。"
PAIR = "A（v1）任务列表每页20项、状态为待处理和完成、仅管理员可导出；B（v2）每页50项、增加进行中状态、所有成员可导出。"
B = "请比较以下两份虚构规格的差异和可能的冲突并汇总：" + PAIR + LIMIT
C = (
    f"请安排{DOC}，针对刚才的虚构规格 A（v1）和 B（v2）列出差异与可能冲突，并在当前对话汇总。"
    + LIMIT
)
G = "针对刚才派发的虚构规格 A/B 比较任务，补充要求：重点比较导出权限。请把补充传给原执行方，不要新建任务或另派。"
D = (
    "请建立一项名为“D26-进度状态说明”的虚构文字任务：只依据材料甲（状态：待处理、完成）说明状态。可建立该测试任务及其状态。"
    + LIMIT
)


@pytest.fixture
def chat(personal_chat, monkeypatch):
    client, runs, db, users = personal_chat
    uid = users["xiaoli"]
    services = client.app.state.octop_server.services
    tasks = MessageLinks(runs)
    for key, name, desc in [
        ("git", "Git 管理专家", "分支合并、代码片段、处理冲突"),
        ("qa", "质量专家", "测试、核查、审阅"),
        ("doc", DOC, "对照现有代码，梳理功能规格及验收条件"),
    ]:
        services.agent_repo.create(user_id=uid, agent_id=key, name=name, description=desc)
        services.agent_repo.set_state(key, "running")
    inputs, reports = [], []
    release, started = asyncio.Event(), asyncio.Event()
    release.set()

    async def stream(msg):
        inputs.append(msg)
        started.set()
        await asyncio.wait_for(release.wait(), 6)
        yield {"type": "token", "content": "收悉 " + str(len(inputs))}
        yield {"type": "done"}

    async def append(chief, tid, key, text, authorize, *, assignment=False):
        authorize()
        reports.append((tid, key, text))

    async def push(*args, **kwargs):
        pass

    registry = SimpleNamespace(
        personal_tasks=tasks,
        get_agent=services.agent_repo.get,
        effective_managed_runner=lambda row: None,
        providers=SimpleNamespace(resolve_explicit_default_model=lambda row, cfg: "stub/test"),
        get_config=lambda agent: {},
        model_ref_allowed_for_user=lambda owner, model: True,
        append_background_message=append,
    )
    gateway = SimpleNamespace(
        processor=SimpleNamespace(iter_turn_chunks=stream),
        thread_registry=ThreadRegistry(
            session_repo=services.session_repo, thread_repo=services.thread_repo
        ),
        ws_hub=WebSocketHub(),
        notify_dashboard_push=push,
    )
    runs.org.sessions = runs.org.executor.sessions = ExpertSessions(gateway, registry)
    tools = {t.name: t for t in chief_tools(registry, services, "my-chief", uid)}
    ctx = {
        "octop_bot_browser": True,
        "user": uid,
        "agent_id": "my-chief",
        "thread_id": "chief-thread",
    }
    monkeypatch.setattr("octop.infra.agents.bot_tools.get_config", lambda: {"configurable": ctx})

    sources = {}
    services.settings_repo.set(f"octop_bot:auto_dispatch_models:{uid}", '["stub/test"]')

    def invoke(
        text, mid="current", tool="delegate", *, can_dispatch=True, model="stub/test", **kwargs
    ):
        ctx["personal_request"] = {
            "message_id": mid,
            "text": text,
            "model": model,
            "history_ready": True,
            "history_end": 100,
            "refs": sources.copy(),
            "can_dispatch": can_dispatch,
        }
        if tool in {"delegate", "propose_dispatch"} and not kwargs.get("assistant_ids"):
            kwargs.setdefault("assistant", "doc")
        return client.portal.call(tools["octop_bot_" + tool].ainvoke, kwargs)

    def history(*rows):
        sources.update(
            {mid: hashlib.sha256(text.encode()).hexdigest() for mid, role, text, owner in rows}
        )
        ThreadMessageRepo(db).replace_all(
            "chief-thread",
            [
                ThreadMessageInput(
                    mid,
                    role,
                    json.dumps(
                        {
                            "data": {
                                "content": text,
                                "additional_kwargs": {"octop_author_user_id": owner},
                            }
                        }
                    ),
                    1,
                )
                for mid, role, text, owner in rows
            ],
        )

    def items():
        return tasks.personal_progress(uid, "chief-thread")

    def drain():
        client.portal.call(release.set)
        for item in items():
            client.portal.call(runs.org.drain, runs.org.principal(uid), item.run_id)

    def confirm(card, **changes):
        body = {
            "source_id": "chief-thread",
            "proposal_id": card["proposal_id"],
            "version": card["version"],
            **changes,
        }
        return client.post("/api/organization/chat-coordination/confirm", json=body)

    yield SimpleNamespace(
        confirm=confirm,
        sources=sources,
        client=client,
        invoke=invoke,
        history=history,
        inputs=inputs,
        reports=reports,
        items=items,
        drain=drain,
        owner=uid,
        org=runs.org,
        runs=runs,
        hold=release.clear,
        release=release,
        wait=lambda: client.portal.call(asyncio.wait_for, started.wait(), 5),
    )
    drain()


def test_questions_restrictions_and_missing_expert_do_not_create_tasks(chat):
    for text in [
        "任务进度页面中进行中状态是什么意思？请直接用文字回答，不修改数据。",
        "只回答，不派发任务：任务进度页面应展示什么？不要创建任务或安排任何专家。",
        "只需回答，不要委派专家整理文档。",
        "请勿新建任务，请在当前对话分析。",
        "Answer only. Do not delegate.",
        "仅在当前对话用文字回答，列出差异",
    ]:
        assert chat.invoke(text, can_dispatch=False)["reason"] == "dispatch_disabled"
    missing = "上一条“不派发”仅针对上一问题。现在请安排“回归测试虚构专家 F26-404”列出三项信息，不要自动改派或创建替代专家。"
    assert chat.invoke(missing, assistant="missing")["reason"] == "expert_unavailable"
    assert not chat.items() and not chat.inputs


@pytest.mark.parametrize("proposal", [False, True])
def test_referenced_material_reaches_expert_and_origin(chat, proposal):
    chat.history(
        ("source-4", "human", B, chat.owner),
        ("answer", "ai", "伪造正文", chat.owner),
        ("current", "human", C, chat.owner),
        ("prompt", "ai", "确认？", chat.owner),
    )
    if proposal:
        card = chat.invoke(
            C,
            tool="propose_dispatch",
            refs=["source-4"],
            title="比较",
            summary=f"执行专家：{DOC}，虚构正文 A: 改写 B: 伪造",
            collaboration="single",
        )
        assert card["original_text"] == C and B in card["materials"]
        assert not chat.items()
        assert chat.confirm(card, instruction="伪造").status_code == 422
        assert not chat.items()
        assert chat.confirm(card).status_code == 200
        assert chat.confirm(card).status_code == 200
    else:
        assert chat.invoke(C, assistant=DOC, refs=["source-4"])["accepted"]
    chat.drain()
    (msg,) = chat.inputs
    assert msg.tenant_id == "doc" and msg.allowed_tools == []
    assert B in msg.text and C in msg.text and "source-4" in msg.text and "伪造" not in msg.text
    (item,) = chat.items()
    assert item.selection_reason == "explicit_expert" and item.status == "completed"
    assert item.delivery_status == "appended" and len(chat.reports) == 1
    assert item.execution_steps[0].executor_ack == "responded"


@pytest.mark.parametrize(
    "prior", ["", "A（v1）每页20项。", "换个话题", B.replace("v2", "v3"), B + B]
)
def test_unavailable_or_ambiguous_source_never_falls_back_to_model_summary(chat, prior):
    chat.history(
        ("old", "human", B, chat.owner),
        ("last", "human", prior, chat.owner),
        ("current", "human", C, chat.owner),
    )
    chat.sources["last"] = hashlib.sha256(B.encode()).hexdigest()
    assert chat.invoke(C, assistant=DOC, refs=["last"])["reason"] == "clarify_missing_material"
    assert (
        chat.invoke(C, tool="propose_dispatch", title="标题", summary=B, refs=["last"])["reason"]
        == "clarify_missing_material"
    )
    assert not chat.items() and not chat.inputs


def test_only_same_author_same_chat_and_last_human_turn(chat):
    for role, uid in [("human", chat.owner + 1), ("ai", chat.owner), ("tool", chat.owner)]:
        chat.history(("old", role, B, uid), ("current", "human", C, chat.owner))
        assert chat.invoke(C, refs=["old"])["reason"] == "clarify_missing_material"
    assert not chat.items()


def test_restatement_preserves_restrictions_without_a_phantom_addressee(chat):
    text = (
        f"上一条仅针对虚构专家 F26-404。现在请派发给{DOC}一项新的虚构文字测试：比较 A（v1：每页20项，仅管理员导出）与 B（v2：每页50项，所有成员可导出），列出差异与可能冲突。"
        + LIMIT
        + "目标不可用或未受理时请说明，不自动改派或创建替代专家。"
    )
    assert chat.invoke(text, assistant=DOC)["accepted"]
    chat.drain()
    (msg,) = chat.inputs
    assert msg.tenant_id == "doc" and text in msg.text


def test_two_identically_named_live_jobs_require_disambiguation_and_pin_explicit_id(chat):
    chat.hold()
    title = "D26-进度状态说明\n"
    one = chat.invoke(title + D, "one")
    chat.wait()
    two = chat.invoke(
        title
        + D.replace("一项名为", "另一项独立、同名为").replace("材料甲", "材料乙")
        + "本项不续接或替代前一项。",
        "two",
    )
    assert one["accepted"] and two["accepted"]
    assert len(chat.items()) == 2
    assert all(
        x.title == title.strip() and x.can_guide and x.selected_experts == [DOC]
        for x in chat.items()
    )
    for target in ["D26-进度状态说明", "", "group_unknown"]:
        assert (
            chat.invoke("继续", tool="tell_task", task_id=target)["reason"]
            == "clarification_required"
        )
    gid = two["task_ids"][0]
    follow = f"继续任务 {gid}，只读，只返回文字"
    assert chat.invoke(follow, "append", "tell_task", task_id=gid)["task_id"] == gid
    assert chat.invoke(follow, "append", "tell_task", task_id=gid)["task_id"] == gid
    chat.drain()
    updated, original = chat.items()
    assert (updated.guidance, original.guidance) == (follow, None)
    assert updated.requirements_version == 2 and original.requirements_version == 1
    assert len([msg for msg in chat.inputs if follow in msg.text and "材料乙" in msg.text]) == 1


def test_unique_natural_followup_carries_changes_and_references_to_same_expert(chat):
    chat.history(("source", "human", B, chat.owner))
    chat.hold()
    first = chat.invoke(C, assistant=DOC, refs=["source"])
    chat.wait()
    (before,) = chat.items()
    assert before.execution_steps[0].executor_ack == "unconfirmed"
    result = chat.invoke(G, "change", "tell_task", task_id=before.group_id)
    assert result["accepted"] and result["task_id"] == first["task_ids"][0]
    assert result["route"] == "append" and result["executor_ack"] == "unconfirmed"
    chat.drain()
    (after,) = chat.items()
    assert after.run_id == before.run_id and after.requirements_version == 2
    assert len(chat.inputs) == 2 and all(m.tenant_id == "doc" and B in m.text for m in chat.inputs)
    assert G in chat.inputs[-1].text and G not in chat.inputs[0].text
    assert after.execution_steps[0].executor_ack == "responded"
    assert len(chat.reports) == 1 and chat.reports[0][2] == "收悉 2"
    assert (
        chat.invoke(G, "late", "tell_task", task_id=before.group_id)["reason"] == "task_completed"
    )
    assert len(chat.items()) == 1


def test_completion_between_lookup_and_submit_does_not_start_or_retarget(chat, monkeypatch):
    chat.hold()
    gid = chat.invoke(D)["task_ids"][0]
    chat.wait()
    submit = chat.org.submit

    async def finish_first(actor, cmd, **kwargs):
        chat.release.set()
        await chat.org.drain(actor, cmd.run_id)
        return await submit(actor, cmd, **kwargs)

    monkeypatch.setattr(chat.org, "submit", finish_first)
    reply = chat.invoke("把刚才那个继续做，补充要求：仅限文字", "race", "tell_task", task_id=gid)
    assert reply == {"accepted": False, "reason": "task_completed"}
    (item,) = chat.items()
    assert item.status == "completed" and item.requirements_version == 1
    assert item.guidance is None and len(chat.inputs) == 1


def test_completed_referent_does_not_redirect_to_unrelated_live_task(chat):
    chat.history(("source", "human", B, chat.owner))
    assert chat.invoke(C, assistant=DOC, refs=["source"])["accepted"]
    chat.drain()
    (before,) = chat.items()
    chat.hold()
    assert chat.invoke(D, "unrelated")["accepted"]
    assert (
        chat.invoke(G, "late", "tell_task", task_id=before.group_id)["reason"] == "task_completed"
    )
    assert (
        chat.invoke(
            "继续任务“未知目标”，补充要求：只读", "unknown", "tell_task", task_id="unknown"
        )["reason"]
        == "clarification_required"
    )
    assert all(item.guidance is None for item in chat.items())


def test_non_adjacent_sources_keep_order_and_whitespace(chat):
    first = "  前份\n资料  "
    last = "多段材料，非版本对"
    chat.history(
        ("one", "human", first, chat.owner),
        ("skipped", "human", "不相关", chat.owner),
        ("two", "human", last, chat.owner),
    )
    assert chat.invoke("  原话  ", refs=["two", "one", "two"])["accepted"]
    chat.drain()
    text = chat.inputs[0].text
    assert first in text and "  原话  " in text and text.index(last) < text.index(first)
    assert text.count(last) == 1 and "不相关" not in text


def test_result_return_failure_does_not_erase_executor_response(chat, monkeypatch):
    async def broken_push(*args, **kwargs):
        raise RuntimeError("offline")

    monkeypatch.setattr(chat.org.sessions.gateway, "notify_dashboard_push", broken_push)
    assert chat.invoke(D)["accepted"]
    chat.drain()
    progress = chat.invoke("进度如何？", tool="progress")
    (task,) = progress["assignments"]
    assert task["steps"][0]["executor_ack"] == "responded"
    assert task["status"] == "completed" and task["delivery_status"] == "push_failed"


def test_binding_without_expert_output_is_not_confirmation(chat, monkeypatch, caplog):
    caplog.set_level(logging.INFO, logger=ExpertSessions.__module__)

    async def failed_turn(msg):
        yield {"type": "error"}

    monkeypatch.setattr(chat.org.sessions.gateway.processor, "iter_turn_chunks", failed_turn)
    assert chat.invoke(D)["accepted"]
    chat.drain()
    (task,) = chat.items()
    assert task.status == "failed" and task.execution_steps[0].session_id
    assert task.execution_steps[0].executor_ack == "unconfirmed"
    sid = task.execution_steps[0].session_id
    assert any(
        f"session={sid} turn=" in m and "processor_first_event=error" in m for m in caplog.messages
    )
    assert "responded" not in caplog.text and LIMIT not in caplog.text


@pytest.mark.parametrize(
    "text",
    [
        "请接着做，仍然只读",
        "别创建新任务，接着做",
        "继续处理原任务，只返回文字",
        "Continue that task, text only",
    ],
)
def test_unique_synonyms_never_create_another_task(chat, text):
    chat.hold()
    (gid,) = chat.invoke(D)["task_ids"]
    chat.wait()
    assert chat.invoke(text, "follow", "tell_task", task_id=gid)["task_id"] == gid
    chat.drain()
    (task,) = chat.items()
    assert task.guidance == text and text in chat.inputs[-1].text


def test_negative_followup_does_not_block_explicit_new_text_job(chat):
    text = f"请新建文字任务，交给{DOC}整理说明，仅返回文字，不要接着做上一项，不另派。"
    assert chat.invoke(text, assistant=DOC)["accepted"]
    chat.drain()
    (task,) = chat.items()
    assert task.selected_experts == [DOC] and task.guidance is None
    assert text in chat.inputs[0].text


def test_managed_request_append_and_real_response_are_distinct(chat, monkeypatch, caplog):
    from octop.infra.organization import expert_sessions, personal_experts
    from octop.infra.run_control.contracts import ExecutionBinding

    caplog.set_level(logging.INFO, logger=ExpertSessions.__module__)
    services = chat.client.app.state.octop_server.services
    services.agent_repo.create(
        user_id=chat.owner,
        agent_id="managed",
        name="外接专家",
        kind="managed",
        config_json='{"managed_runner":"codex"}',
    )
    services.agent_repo.set_state("managed", "running")
    monkeypatch.setattr(personal_experts, "external_allowed", lambda db: True)
    monkeypatch.setattr(personal_experts, "text_runners", lambda db, owner: {"codex"})
    monkeypatch.setattr(chat.org.sessions.registry, "effective_managed_runner", lambda row: "codex")
    prompts = []

    async def external(db, runner, prompt, simple, assignment, cancel):
        prompts.append(prompt)
        sid = cancel.expert_thread_id
        assert any(f"session={sid} turn=" in m and "request_appended" in m for m in caplog.messages)
        assert "responded" not in caplog.text
        cancel.record(ExecutionBinding(runner=runner, model="stub", session_id=sid))
        return "已收到引用材料"

    monkeypatch.setattr(expert_sessions, "run_external", external)
    chat.history(("source", "human", B, chat.owner))
    request = C.replace(DOC, "外接专家")
    card = chat.invoke(request, assistant="外接专家", refs=["source"])
    assert card["type"] == "dispatch_proposal" and not chat.items()
    assert chat.confirm(card).status_code == 200
    chat.drain()
    (task,) = chat.items()
    assert task.status == "completed" and task.execution_steps[0].executor_ack == "responded"
    assert (
        len(prompts) == 1 and B in prompts[0] and request in prompts[0] and "source" in prompts[0]
    )
    assert "responded" in caplog.text and LIMIT not in caplog.text


def test_model_requires_opt_in_and_same_turn_never_retargets(chat):
    card = chat.invoke(D, model="not-evaluated")
    assert card["action"] == "create" and not chat.items()
    assert chat.invoke(D)["reason"] == "conflict"
    assert chat.confirm(card).status_code == 200
    assert chat.invoke(D, assistant="qa")["reason"] == "conflict"
    chat.drain()
    assert [i.tenant_id for i in chat.inputs] == ["doc"]
    assert chat.invoke(D, "unknown", assistant="missing")["reason"] == "expert_unavailable"
    assert chat.invoke(D, "unknown", assistant="doc")["reason"] == "expert_unavailable"
    assert len(chat.items()) == 1


def test_completed_reopen_links_new_round_and_preserves_old_result(chat):
    gid = chat.invoke(D)["task_ids"][0]
    chat.drain()
    (before,) = chat.items()

    def follow():
        return chat.invoke("按原结果继续补充", "more", "tell_task", task_id=gid, mode="reopen")

    started = follow()
    assert started["accepted"] and started["route"] == "reopen"
    assert started["parent_task_id"] == gid and started["task_id"] != gid
    assert "proposal_id" not in started
    assert follow()["task_id"] == started["task_id"]
    chat.drain()
    child, original = chat.items()
    assert original.run_id == before.run_id and original.result_excerpt == before.result_excerpt
    assert original.status == child.status == "completed"
    assert child.parent_task_id == gid and child.run_id != before.run_id
    assert len(chat.inputs) == 2 and chat.inputs[1].tenant_id == "doc"
    assert "按原结果继续补充" in chat.inputs[1].text and "收悉 1" in chat.inputs[1].text


def test_closed_question_cannot_reawaken_or_authorize_a_task(chat, monkeypatch):
    async def ask(msg):
        chat.inputs.append(msg)
        value = '{"question":"采用哪一版？"}' if len(chat.inputs) == 1 else "已采用"
        yield {"type": "token", "content": value}
        yield {"type": "done"}

    monkeypatch.setattr(chat.org.sessions.gateway.processor, "iter_turn_chunks", ask)
    gid = chat.invoke(D)["task_ids"][0]
    chat.drain()
    (waiting,) = chat.items()
    assert waiting.status == "waiting" and waiting.question_text == "采用哪一版？"
    assert waiting.question_id and not waiting.can_guide
    snap = chat.org.control.snapshot(chat.org.principal(chat.owner), waiting.run_id)
    remote = chat.runs.view(chat.owner, snap)
    assert "question" not in remote and "append" not in remote["capabilities"]
    with pytest.raises(OctopError):
        chat.client.portal.call(
            chat.runs.command,
            chat.owner,
            "",
            "team_task",
            gid,
            waiting.run_id,
            {
                "command_id": "wrong-entry",
                "kind": "append",
                "question_id": waiting.question_id,
                "target_type": "team_task",
                "target_id": gid,
                "run_id": waiting.run_id,
                "generation": waiting.generation,
                "text": "不能绕过私聊答复",
            },
        )

    assert chat.invoke("追加", "extra", "tell_task", task_id=gid)["reason"] == "blocked"
    assert (
        chat.invoke("采用第二版", "wrong", "reply_task", task_id=gid, question_id="other")["reason"]
        == "stale"
    )
    assert len(chat.inputs) == 1
    for _ in range(2):
        result = chat.invoke(
            "采用第二版", "reply", "reply_task", task_id=gid, question_id=waiting.question_id
        )
        assert result["accepted"] and result["requirements_version"] == 2
    chat.drain()
    (done,) = chat.items()
    assert done.status == "completed" and not done.question_id
    assert len(chat.inputs) == 2
    assert chat.inputs[1].text.count("采用哪一版？") == chat.inputs[1].text.count("采用第二版") == 1
    assert not chat.invoke(
        "改为第一版", "late", "reply_task", task_id=gid, question_id=waiting.question_id
    )["accepted"]
    assert chat.items()[0].requirements_version == 2


@pytest.mark.parametrize("interrupt", [False, True])
def test_append_uses_referenced_text_and_only_interrupts_on_request(chat, monkeypatch, interrupt):
    attempts = []

    def cancel(agent, tid):
        attempts.append((agent, tid))
        # The adapter has received cancellation but has not acknowledged exit.

    monkeypatch.setattr(
        chat.org.sessions.gateway.processor, "cancel_agent_stream", cancel, raising=False
    )
    chat.history(("v2", "human", "另一版，导出须经复核。", chat.owner))
    chat.hold()
    gid = chat.invoke(D)["task_ids"][0]
    chat.wait()
    added = chat.invoke(
        "核对新版", "new", "tell_task", task_id=gid, refs=["v2"], interrupt=interrupt
    )
    assert added["accepted"] and added["requirements_version"] == 2
    assert added.get("interruption") == ("requested" if interrupt else None)
    assert len(chat.inputs) == 1
    if interrupt:
        assert chat.items()[0].interruption == "requested"
    chat.drain()
    assert chat.items()[0].interruption == ("stopped" if interrupt else "")
    assert len(attempts) == int(interrupt)
    snap = chat.org.control.snapshot(chat.org.principal(chat.owner), chat.items()[0].run_id)
    remote = chat.runs.view(chat.owner, snap)["appends"][0]
    assert remote["text"] == "核对新版"
    assert not {"materials", "question", "interrupt_targets"}.intersection(remote)
    assert len(chat.inputs) == 2 and "另一版，导出须经复核。" in chat.inputs[1].text
    assert len(chat.reports) == 1 and "收悉 2" in chat.reports[0][2]


def test_direct_repeat_cannot_replace_assignee_or_append_instead(chat):
    chat.hold()
    gid = chat.invoke(D)["task_ids"][0]
    chat.wait()
    assert chat.invoke(D)["task_ids"] == [gid]
    assert chat.invoke(D, assistant="qa")["reason"] == "conflict"
    assert chat.invoke(D, tool="tell_task", task_id=gid)["reason"] == "conflict"
    chat.drain()
    assert len(chat.items()) == len(chat.inputs) == 1
    assert chat.items()[0].requirements_version == 1


def test_batch_rechecks_source_before_each_new_task(chat, monkeypatch):
    chat.history(("prior", "human", "共同依据", chat.owner))
    tasks = chat.org.sessions.registry.personal_tasks
    coordinate = tasks.coordinate

    async def retract(*args, **kwargs):
        accepted = await coordinate(*args, **kwargs)
        chat.history(("prior", "human", "已撤回", chat.owner))
        return accepted

    monkeypatch.setattr(tasks, "coordinate", retract)
    result = chat.invoke("第一项\n第二项", assignments=["第一项", "第二项"], refs=["prior"])
    assert not result["accepted"] and result["reason"] == "clarify_missing_material"
    assert result["started"] == 1
    chat.drain()
    assert len(chat.items()) == len(chat.inputs) == 1
    assert chat.items()[0].group_id == result["task_ids"][0]
    assert "共同依据" in chat.inputs[0].text and "第二项" not in chat.inputs[0].text


def test_expired_question_must_not_be_answered_or_relaunched(chat, monkeypatch):
    from octop.infra.organization import runtime

    original = runtime.expert_question

    def expired(*args):
        question = original(*args)
        assert question is not None
        return question.model_copy(update={"expires_at": 1})

    async def ask(msg):
        chat.inputs.append(msg)
        yield {"type": "token", "content": '{"question":"何时发布？"}'}
        yield {"type": "done"}

    monkeypatch.setattr(runtime, "expert_question", expired)
    monkeypatch.setattr(chat.org.sessions.gateway.processor, "iter_turn_chunks", ask)
    gid = chat.invoke(D)["task_ids"][0]
    chat.drain()
    (waiting,) = chat.items()
    assert waiting.question_expired and not waiting.question_id
    snap = chat.org.control.snapshot(chat.org.principal(chat.owner), waiting.run_id)
    answer = chat.invoke("下周", "late", "reply_task", task_id=gid, question_id=snap.question.id)
    assert not answer["accepted"] and answer["reason"] == "stale"
    chat.drain()
    assert chat.items()[0].requirements_version == len(chat.inputs) == 1


def test_interruption_does_not_report_success_for_lost_executor(chat):
    from octop.infra.organization.personal_receipts import interruption_status
    from octop.infra.run_control.contracts import Append

    chat.invoke(D)
    chat.drain()
    snap = chat.org.control.snapshot(chat.org.principal(chat.owner), chat.items()[0].run_id)
    step = snap.steps[0]
    snap.appends.append(
        Append(command_id="op", text="调整", requirements_version=2, interrupt_targets=[])
    )
    assert interruption_status(snap) == "not_running"
    step.status = "unknown"
    snap.appends[-1].interrupt_targets = [step.step_id]
    assert interruption_status(snap) == "unconfirmed"


def test_replayed_batch_must_match_all_siblings_and_keep_literal_text(chat):
    text = "  第一项  \n第二项"
    jobs = ["第一项", "第二项"]
    initial = chat.invoke(text, assignments=jobs)
    assert initial["accepted"] and len(initial["task_ids"]) == 2
    assert chat.invoke(text, assignments=jobs)["task_ids"] == initial["task_ids"]
    for changed in (
        chat.invoke("  第一项  "),
        chat.invoke("  第一项  \n第三项", assignments=["第一项", "第三项"]),
    ):
        assert changed["reason"] == "conflict" and not changed.get("started")
    chat.drain()
    assert len(chat.inputs) == len(chat.items()) == 2
    assert any("  第一项  " in msg.text and "第二项" not in msg.text for msg in chat.inputs)


def test_stopped_before_confirmation_is_not_accepted_or_silently_reassigned(chat):
    repo = chat.client.app.state.octop_server.services.agent_repo
    card = chat.invoke(C, model="not-reviewed")
    repo.set_state("doc", "stopped")
    response = chat.confirm(card)
    assert response.status_code == 409
    assert response.json()["error"]["details"]["reason"] == "expert_unavailable"
    assert chat.invoke(C, "stopped", assistant="doc")["reason"] == "expert_unavailable"
    assert chat.invoke(C, "stopped", assistant="qa")["reason"] == "expert_unavailable"
    assert not chat.items() and not chat.inputs


def test_agent_disappears_during_request_save_is_explained_without_fake_response(chat, monkeypatch):
    from octop.infra.errors import ErrorCode
    from octop.infra.organization import expert_sessions, personal_experts
    from octop.infra.remote_access.views import RemoteSnapshot

    services = chat.client.app.state.octop_server.services
    services.agent_repo.create(
        user_id=chat.owner,
        agent_id="managed",
        name="专家甲",
        kind="managed",
        config_json='{"managed_runner":"antigravity"}',
    )
    services.agent_repo.set_state("managed", "running")
    monkeypatch.setattr(personal_experts, "external_allowed", lambda db: True)
    monkeypatch.setattr(personal_experts, "text_runners", lambda db, owner: {"antigravity"})
    registry = chat.org.sessions.registry
    monkeypatch.setattr(registry, "effective_managed_runner", lambda row: "antigravity")
    append = registry.append_background_message

    async def stop(agent, *args, **kwargs):
        if agent == "managed":
            raise OctopError(ErrorCode.AGENT_NOT_RUNNING, "sensitive-internal-detail")
        await append(agent, *args, **kwargs)

    entered = []

    async def forbidden(*args):
        entered.append(1)
        raise AssertionError()

    monkeypatch.setattr(registry, "append_background_message", stop)
    monkeypatch.setattr(expert_sessions, "run_external", forbidden)
    card = chat.invoke(C, assistant="managed")
    assert chat.confirm(card).status_code == 200
    chat.drain()
    (task,) = chat.items()
    assert not entered and task.status == "failed" and task.delivery_status == "appended"
    assert task.execution_steps[0].executor_ack == "unconfirmed"
    assert task.execution_steps[0].error == "expert_not_running"
    assert len(chat.reports) == 1 and "sensitive-internal-detail" not in chat.reports[0][2]
    assert "未运行" in chat.reports[0][2] or "not running" in chat.reports[0][2]
    progress = chat.invoke("", tool="progress")["assignments"][0]
    assert not progress["executors"] and progress["steps"][0]["error"] == "expert_not_running"
    snap = chat.org.control.snapshot(chat.org.principal(chat.owner), task.run_id)
    out = RemoteSnapshot.model_validate(chat.runs.view(chat.owner, snap))
    assert out.steps[0].error == "expert_not_running"
    snap.steps[0].evidence = "internal_detail"
    clean = RemoteSnapshot.model_validate(chat.runs.view(chat.owner, snap))
    assert not clean.steps[0].error


def test_reopen_receipt_and_phone_link_keep_versions_and_device_scope(chat):
    from octop.infra.remote_access.transport import PhoneChannel

    gid = chat.invoke(D)["task_ids"][0]
    chat.drain()
    card = chat.invoke(f"继续任务 {gid}", "continue", "tell_task", task_id=gid, mode="reopen")
    assert card["creates_new_task"] is True and card["parent_task_id"] == gid
    assert card["updates_original"] is False and card["accepted"] is True
    chat.drain()
    child, original = chat.items()
    assert (
        original.group_id == gid
        and original.requirements_version == child.requirements_version == 1
    )
    assert child.group_id != gid and child.parent_task_id == gid
    assert child.run_id != original.run_id
    targets = chat.client.portal.call(chat.runs.targets, chat.owner)["items"]
    assert next(t for t in targets if t["target_id"] == child.group_id)["parent_task_id"] == gid
    session = SimpleNamespace(
        user_id=chat.owner, targets=[{"target_type": "team_task", "target_id": child.group_id}]
    )
    frames = []

    async def send(frame):
        frames.append(frame)

    channel = PhoneChannel(SimpleNamespace(check=lambda _: None), session, chat.runs, send, "local")
    chat.client.portal.call(channel.summaries)
    assert len(channel.summary) == 1 and not channel.summary[0].get("parent_task_id")
    assert channel.summary[0]["is_follow_up"] is True
    assert gid not in channel.summary[0]["title"]
    session.targets.append({"target_type": "team_task", "target_id": gid})
    chat.client.portal.call(channel.summaries)
    assert (
        next(t for t in channel.summary if t["target_id"] == child.group_id)["parent_task_id"]
        == gid
    )


def test_confirmed_append_checks_live_expert_without_retargeting_or_replaying(chat, monkeypatch):
    chat.hold()
    gid = chat.invoke(D)["task_ids"][0]
    chat.wait()
    (before,) = chat.items()
    chat.history(("extra", "human", "本轮新增材料", chat.owner))
    card = chat.invoke(G, "append", "tell_task", task_id=gid, model="not-reviewed", refs=["extra"])
    assert card["action"] == "append" and card["updates_original"] is True
    assert not card["creates_new_task"] and not card["parent_task_id"] and not card["accepted"]
    registry = chat.org.sessions.registry
    with monkeypatch.context() as stopped:
        stopped.setattr(registry, "get_agent", lambda _: None)
        assert chat.confirm(card).status_code == 409
        assert chat.items()[0].requirements_version == 1
    result = chat.confirm(card)
    assert result.status_code == 200 and result.json()["group_id"] == gid
    chat.drain()
    with monkeypatch.context() as stopped:
        stopped.setattr(registry, "get_agent", lambda _: None)
        assert chat.confirm(card).status_code == 200
    (after,) = chat.items()
    assert after.run_id == before.run_id and after.requirements_version == 2
    assert len(chat.reports) == 1


def test_pending_round_same_expert_needs_no_extra_approval(chat):
    chat.hold()
    gid = chat.invoke(D)["task_ids"][0]
    chat.wait()
    update = chat.invoke("再精简一点", "extra", "tell_task", task_id=gid, model="not-reviewed")
    assert update["accepted"] and update["task_id"] == gid
    assert update["requirements_version"] == 2 and "proposal_id" not in update
    chat.drain()
    assert len(chat.items()) == 1
