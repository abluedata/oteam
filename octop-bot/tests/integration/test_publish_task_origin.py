"""Publish from 小 O to a project. The conversation and task commit together."""

import pytest

from octop.infra.bot_groups.ai_team_domain import create_deliverable_version, deliverables
from tests.integration.test_remote_control_sync import LocalModel
from tests.support.auth import resolve_user_id

LINKS = "/api/organization/message-links"
TASKS = "/api/octop-bot/ai-team/tasks"
GOALS = "/api/organization/goals"


@pytest.fixture
async def origin(env_admin_alice):
    client, srv, auth, other = env_admin_alice
    uid = await resolve_user_id(client, auth, "admin")
    chief = (await client.get("/api/octop-bot/workspace", headers=auth)).json()["chief_id"]
    tid = srv.app_runtime.gateway.thread_registry.create_thread(
        agent_id=chief, user_id=uid, channel_type="dashboard", session_key="origin"
    )
    client._octop_app.state.remote_runs.org.executor = LocalModel()
    return (
        client,
        srv.services.db,
        auth,
        other,
        uid,
        {"source_id": tid, "agent_id": chief, "source_message_id": "m-anchor"},
    )


async def messages(client, auth, source):
    res = await client.get(
        LINKS, headers=auth, params={"source_kind": "chat_thread", "source_id": source["source_id"]}
    )
    assert res.status_code == 200, res.text
    return res.json()["items"]


async def test_publish_ordinary_and_controlled_to_same_chat(origin, monkeypatch):
    client, db, auth, other, uid, source = origin
    task = await client.post(TASKS, headers=auth, json={"name": "普通", "chat_source": source})
    assert task.status_code == 200, task.text
    gid = task.json()["group"]["group_id"]
    (card,) = await messages(client, auth, source)
    assert card["ordinary"] and card["group_id"] == gid and card["source_message_id"] == "m-anchor"
    assert card["status"] == "waiting" and not card.get("result_excerpt")
    assert not card["can_stop"] and not card["pending"] and not card["run_id"]
    create_deliverable_version(
        db, group_id=gid, caller_user_id=uid, title="第一稿", content_md="尚未验收"
    )
    assert not (await messages(client, auth, source))[0].get("result_excerpt")
    create_deliverable_version(
        db, group_id=gid, caller_user_id=uid, title="第二稿", content_md="验收版 PAY-409"
    )
    monkeypatch.setattr(deliverables, "_EXEC_COUNTDOWN_SECONDS", 0.01)
    monkeypatch.setattr(deliverables, "_EXEC_STEP_SECONDS", 0.01)
    await deliverables.approve_deliverable_version_async(
        db, caller_user_id=uid, group_id=gid, version=2
    )
    from octop.infra.bot_groups.ai_team_domain import drain_execution_timers

    await drain_execution_timers()
    (card,) = await messages(client, auth, source)
    assert card["requirements_version"] == 2 and card["status"] == "completed"
    assert card["result_excerpt"] == "验收版 PAY-409"
    body = {
        "command_id": "origin-1",
        "intent": {"goal": "核对申请", "decision": "确认要求"},
        "chat_source": source,
    }
    first = await client.post(GOALS, headers=auth, json=body)
    assert first.status_code == 200, first.text
    second = await client.post(GOALS, headers=auth, json=body)
    assert first.json()["target_id"] == second.json()["target_id"]
    cards = await messages(client, auth, source)
    assert len(cards) == 2 and {c["group_id"] for c in cards} == {gid, first.json()["target_id"]}
    assert len({c["link_id"] for c in cards}) == 2
    assert not await messages(client, other, source)
    assert not await messages(client, auth, {**source, "source_id": "other"})
    with db.transaction() as conn:
        conn.execute("UPDATE bot_groups SET archived_at=9 WHERE group_id=?", (gid,))
    assert [c["group_id"] for c in await messages(client, auth, source)] == [
        first.json()["target_id"]
    ]


@pytest.mark.parametrize("controlled", [False, True])
async def test_bad_chat_source_rolls_back_entire_publish(origin, controlled):
    client, db, auth, _, _, source = origin
    with db.connect() as conn:
        before = conn.execute("SELECT COUNT(*) AS n FROM bot_groups").fetchone()["n"]
    request = (
        {"command_id": "atomic", "intent": {"goal": "审批", "decision": "确认条件"}}
        if controlled
        else {"name": "普通"}
    )
    for key in ("source_id", "agent_id"):
        failed = await client.post(
            GOALS if controlled else TASKS,
            headers=auth,
            json={**request, "chat_source": {**source, key: "wrong"}},
        )
        assert failed.status_code == 403, failed.text
    with db.connect() as conn:
        assert before == conn.execute("SELECT COUNT(*) AS n FROM bot_groups").fetchone()["n"]
        assert not conn.execute(
            "SELECT * FROM organization_goals WHERE command_id='atomic'"
        ).fetchone()
    assert not await messages(client, auth, source)


async def test_blocked_project_returns_safe_reason_to_chat_without_rejected_draft(origin):
    client, _, auth, _, uid, source = origin
    org = client._octop_app.state.remote_runs.org

    async def negative(goal, node, prompt, write, cancel):
        if node.action == "review":
            return '{"verdict":"needs_fix","summary":"库存错误","fixed_gap":"应改成 17"}'
        return "不应交付的草稿 25-8=19"

    org.executor = negative
    response = await client.post(
        GOALS,
        headers=auth,
        json={
            "command_id": "blocked",
            "intent": {"goal": "核对库存", "independent_review": True, "prototype_first": False},
            "chat_source": source,
        },
    )
    assert response.status_code == 200, response.text
    snap = await org.drain(org.principal(uid), response.json()["run_id"])
    assert snap.status == "failed"
    (card,) = await messages(client, auth, source)
    assert card["status"] == "failed" and not card.get("result_excerpt")
    assert card["failure_reason"] == "review_unresolved"
    assert "25-8=19" not in str(card)


async def test_changed_text_after_approval_is_never_marked_as_the_accepted_document(
    origin, monkeypatch
):
    client, db, auth, _, uid, source = origin
    task = await client.post(
        TASKS, headers=auth, json={"name": "验收待核对文案", "chat_source": source}
    )
    gid = task.json()["group"]["group_id"]
    create_deliverable_version(
        db, group_id=gid, caller_user_id=uid, title="待核对", content_md="原件"
    )
    monkeypatch.setattr(deliverables, "_EXEC_COUNTDOWN_SECONDS", 0.2)
    monkeypatch.setattr(deliverables, "_EXEC_STEP_SECONDS", 0.01)
    await deliverables.approve_deliverable_version_async(
        db, caller_user_id=uid, group_id=gid, version=1
    )
    with db.transaction() as c:
        c.execute("UPDATE deliverable_versions SET content_md='修改稿' WHERE group_id=?", (gid,))
    from octop.infra.bot_groups.ai_team_domain import drain_execution_timers

    await drain_execution_timers()
    with db.connect() as c:
        assert tuple(
            c.execute(
                "SELECT pipeline_stage,execution_json FROM bot_groups WHERE group_id=?", (gid,)
            ).fetchone()
        ) == ("awaiting_human", None)
        assert (
            c.execute(
                "SELECT human_status FROM deliverable_versions WHERE group_id=?", (gid,)
            ).fetchone()[0]
            == "pending"
        )
    (card,) = await messages(client, auth, source)
    assert card["status"] == "waiting" and not card.get("result_excerpt")
