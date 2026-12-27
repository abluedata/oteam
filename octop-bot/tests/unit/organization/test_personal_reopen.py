"""Reopen a confirmed private assignment without losing prior user constraints."""

import pytest
from tests.unit.organization import test_private_text_turns as turns

from octop.infra.organization.personal_actions import parent_material
from octop.infra.run_control import ControlError

env = turns.env
personal_chat = turns.personal_chat
chat = turns.chat


def test_short_reopens_retain_prior_questions_sources_changes_and_results(chat):
    question = "  帮我查材料中哪项符合要求，只输出文字。\n"
    constraint = "约束甲  只能依据以下文字，不读取本地文件。"
    details = "案例乙：腾讯与网易。"
    change = "追加丙：保留年份，不要列表。"
    chat.history(
        ("policy", "human", constraint, chat.owner),
        ("cases", "human", details, chat.owner),
        ("excluded", "human", "不应附带的其他用户材料", chat.owner),
    )
    chat.hold()
    root = chat.invoke(question, "first", refs=["policy"])["task_ids"][0]
    chat.wait()
    reply = chat.invoke(change, "add", "tell_task", task_id=root, refs=["cases"])
    assert reply["accepted"] and reply["requirements_version"] == 2
    chat.drain()
    (original,) = chat.items()
    assert original.status == "completed"
    previous = [question, constraint, details, change, original.result_excerpt]
    gid = root
    for n, text in enumerate(("腾讯的那个", "再精简一点"), start=1):
        for _ in range(2):
            receipt = chat.invoke(text, f"more-{n}", "tell_task", task_id=gid, mode="reopen")
            assert receipt["accepted"] and receipt["parent_task_id"] == gid
            assert "proposal_id" not in receipt
        chat.drain()
        latest, *parents = chat.items()
        assert latest.status == "completed" and latest.parent_task_id == gid
        assert latest.group_id != gid and len(parents) == n
        assert parents[-1].run_id == original.run_id
        assert parents[-1].result_excerpt == original.result_excerpt
        payload = chat.inputs[-1]
        assert payload.tenant_id == "doc" and text in payload.text
        assert "不应附带" not in payload.text
        for part in previous:
            assert payload.text.count(part) == 1
        previous.extend([text, latest.result_excerpt])
        gid = latest.group_id


def test_reopen_preserves_expert_clarification_and_answer(chat, monkeypatch):
    async def ask(msg):
        chat.inputs.append(msg)
        value = '{"question":"选哪个季度？"}' if len(chat.inputs) == 1 else "数据已确认"
        yield {"type": "token", "content": value}
        yield {"type": "done"}

    monkeypatch.setattr(chat.org.sessions.gateway.processor, "iter_turn_chunks", ask)
    gid = chat.invoke("按季度汇总")["task_ids"][0]
    chat.drain()
    question_id = chat.items()[0].question_id
    assert chat.invoke("第二季度", "reply", "reply_task", task_id=gid, question_id=question_id)[
        "accepted"
    ]
    chat.drain()
    receipt = chat.invoke("腾讯的那个", "more", "tell_task", task_id=gid, mode="reopen")
    assert receipt["accepted"] and receipt["parent_task_id"] == gid
    chat.drain()
    for part in ("按季度汇总", "选哪个季度？", "第二季度", "数据已确认"):
        assert chat.inputs[-1].text.count(part) == 1


def test_reopen_over_budget_never_dispatches_a_truncated_request(chat):
    chat.history(("policy", "human", "x" * 46000, chat.owner))
    gid = chat.invoke("只用指定材料", refs=["policy"])["task_ids"][0]
    chat.drain()
    result = chat.invoke("更多细节" * 250, "more", "tell_task", task_id=gid, mode="reopen")
    assert result["reason"] == "context_budget"
    assert len(chat.items()) == len(chat.inputs) == 1


def test_reopen_checks_same_thread_and_expert_and_rechecks_material_on_confirm(chat):
    services = chat.client.app.state.octop_server.services
    services.thread_repo.insert(
        thread_id="other",
        agent_id="my-chief",
        user_id=chat.owner,
        channel_type="dashboard",
        session_key="second",
    )
    gid = chat.invoke("原始问题")["task_ids"][0]
    chat.drain()
    for tid, agent in (("other", "doc"), ("chief-thread", "qa")):
        with pytest.raises(ControlError) as exc:
            parent_material(services.db, chat.owner, tid, gid, agent)
        assert exc.value.code == "forbidden"
    chat.history(("extra", "human", "新材料", chat.owner))
    card = chat.invoke("接着做", "more", "tell_task", task_id=gid, mode="reopen", refs=["extra"])
    assert not card["accepted"] and card["action"] == "reopen"
    with services.db.transaction() as conn:
        conn.execute("UPDATE bot_groups SET memory=? WHERE group_id=?", ("changed", gid))
    assert chat.confirm(card).status_code == 409
    assert len(chat.items()) == len(chat.inputs) == 1


def test_legacy_result_only_parent_recovers_earlier_turn_and_checks_the_entire_chain(chat):
    services = chat.client.app.state.octop_server.services
    chat.history(("policy", "human", "最新限制：保留单位。", chat.owner))
    root = chat.invoke("按年份列出公司名称。")["task_ids"][0]
    chat.drain()
    (first,) = chat.items()
    card = chat.invoke(
        "腾讯的那个", "short", "tell_task", task_id=root, mode="reopen", refs=["policy"]
    )
    assert chat.confirm(card).status_code == 200
    chat.drain()
    child, _ = chat.items()
    old = f"\n[parent_task_id={root} run={first.run_id} version=1]\n收悉 1"
    with services.db.transaction() as conn:
        conn.execute(
            "UPDATE bot_groups SET memory=? WHERE group_id=?",
            (card["materials"] + old, child.group_id),
        )
    chat.history(("extra", "human", "更多材料", chat.owner))
    next_card = chat.invoke(
        "再核对一次", "verify", "tell_task", task_id=child.group_id, mode="reopen", refs=["extra"]
    )
    context = next_card["parent_result"]
    parts = ["按年份列出公司名称。", "收悉 1", "腾讯的那个", "最新限制：保留单位。", "收悉 2"]
    assert all(context.count(part) == 1 for part in parts)
    assert [context.index(part) for part in parts] == sorted(context.index(part) for part in parts)

    with services.db.transaction() as conn:
        conn.execute(
            "UPDATE organization_message_links SET source_id='other' WHERE group_id=?", (root,)
        )
    assert chat.confirm(next_card).status_code in {403, 409}
    assert len(chat.inputs) == 2
