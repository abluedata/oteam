"""Router projections share the real scheduler and persisted run journal."""

import io
import json
import time
from uuid import uuid4

import pytest

from octop.infra.agents.settings import execution_engine
from octop.infra.bot_groups import ai_team_domain as team
from octop.infra.bot_groups.ai_team_domain.threads import (
    promote_my_ai_rule,
    update_or_revoke_requirement,
)
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.errors import OctopError
from octop.infra.organization.coordination import Coordination, RouterInbox
from octop.infra.organization.goals import NewGoal
from octop.infra.organization.routing import Intent
from octop.infra.organization.runtime import Organization
from octop.infra.run_control import Command, ControlError


@pytest.fixture
def db(tmp_path):
    pool = SqlitePool(tmp_path / "coordination.db")
    try:
        run_migrations(pool)
        team.ensure_demo_seeded(pool)
        with pool.transaction() as c:
            c.execute("UPDATE users SET permissions=?", ('["octop_bot"]',))
        yield pool
    finally:
        pool.close()


class Writer:
    def __init__(self):
        self.calls = []

    async def __call__(self, goal, node, prompt, write, cancel):
        self.calls.append(json.loads(prompt))
        if node.action == "review":
            return '{"verdict":"passed","summary":"逐项核对一致"}'
        return f"草稿 {node.node_id}"


async def start(org, *, decider_id=1, materials="", project_id="default", **intent):
    initial = await org.create(
        1,
        NewGoal(
            command_id=str(uuid4()),
            intent=Intent(goal="核查", **intent),
            materials=materials,
            project_id=project_id,
            decider_id=decider_id,
        ),
    )
    return await org.drain(org.principal(1), initial.run_id)


def cmd(snap, kind, text=""):
    extra = {}
    if kind in ("confirm_decision", "confirm_prototype", "accept_delivery"):
        p = snap.pending[0]
        extra.update(pending_id=p.pending_id, revision=p.revision, seat_id=p.seat_id)
    return Command(
        command_id=str(uuid4()),
        kind=kind,
        run_id=snap.run_id,
        target_id=snap.target_id,
        target_type="team_task",
        generation=snap.generation,
        text=text,
        requirements_version=snap.requirements_version,
        **extra,
    )


async def apply(org, snap, kind, text="", user=1):
    await org.submit(org.principal(user), cmd(snap, kind, text))
    return await org.drain(org.principal(1), snap.run_id)


@pytest.mark.parametrize("reported", [False, True])
async def test_draft_only_records_provider_reported_usage(db, monkeypatch, reported):
    team.save_llm_config(db, base_url="https://model.invalid", model="text", api_key="test")
    stream = b'data: {"choices":[{"delta":{"content":"draft"}}]}\n'
    if reported:
        stream += b'data: {"choices":[],"usage":{"prompt_tokens":47,"completion_tokens":6}}\n'
    monkeypatch.setattr("urllib.request.urlopen", lambda *a, **kw: io.BytesIO(stream))
    snap = await start(Organization(db), visibility="private")
    assert snap.status == "waiting"
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT input_tokens, output_tokens FROM usage_log WHERE thread_id=?",
            (f"ai_team:{snap.target_id}",),
        ).fetchall()
    assert [tuple(row) for row in rows] == ([(47, 6)] if reported else [])


async def test_external_global_default_does_not_authorize_a_controlled_draft(db, monkeypatch):
    execution_engine.set_external_execution_engine(SettingsRepo(db), "antigravity")
    monkeypatch.setattr(execution_engine, "external_agent_policy_allowed_strict", lambda *_: True)
    with pytest.raises(ControlError, match="uncontrolled_engine"):
        await start(Organization(db), visibility="private")
    with db.connect() as conn:
        assert not conn.execute("SELECT 1 FROM organization_goals").fetchone()


async def test_distinct_routers_consultation_and_approval_cycle(db):
    writer = Writer()
    org = Organization(db, executor=writer)
    inbox = Coordination(db)
    snap = await start(org, decider_id=2, decision="只在初审前撤回", independent_review=True)
    gid = snap.target_id
    entry = inbox.inbox(2, kind="personal", group_id=gid)
    assert isinstance(entry, RouterInbox)
    (assigned,) = entry.items
    assert assigned.can_act and assigned.assignee_id == 2 and assigned.router_id == "personal:2"
    assert assigned.pending_id == snap.pending[0].pending_id and assigned.event == "decision"
    assert {i.kind for i in inbox.inbox(3).items} == {"organization"}
    assert not inbox.inbox(4).items and not inbox.inbox(2, workspace_id="other").items
    assert not any(i.can_act for i in inbox.inbox(1).items)
    agents = inbox.inbox(1, kind="agent").items
    assert {i.agent_id for i in agents} == {"ai-checker", "ai-executor"}
    assert all(i.event == "blocked" and i.node_id for i in agents)
    snap = await apply(org, snap, "reply", "建议允许代批")
    assert not writer.calls
    assert {i.event for i in inbox.inbox(2, kind="personal").items} == {"decision", "consultation"}
    assert "建议允许代批" not in inbox.inbox(3).model_dump_json()
    assert "只在初审前撤回" not in inbox.inbox(3).model_dump_json()
    snap = await apply(org, snap, "confirm_decision", user=2)
    assert writer.calls[0]["confirmed"] == ["只在初审前撤回"]
    assert writer.calls[0]["consultation"] == ["建议允许代批"]
    assert {i.event for i in Coordination(db).inbox(2, kind="personal").items} >= {
        "approved",
        "delivery",
    }
    assert all(i.event == "completed" for i in inbox.inbox(1, kind="agent").items)
    snap = await apply(org, snap, "append", "增加禁用场景")
    entries = inbox.inbox(2, kind="personal").items
    assert "rerouted" in {i.event for i in entries}
    assert len({i.entry_id for i in entries}) == len(entries)
    assert sum(i.can_act for i in entries) == 1 and snap.pending[0].revision > 1
    with db.transaction() as c:
        c.execute("DELETE FROM user_group_member WHERE user_id=2")
    assert not inbox.inbox(2).items
    assert "revoked" in {i.event for i in inbox.inbox(1).items}
    with pytest.raises(ControlError):
        await apply(org, snap, "confirm_decision", user=2)


async def test_private_expiry_halt_and_revocation(db):
    org = Organization(db, executor=Writer())
    snap = await start(org, visibility="private", decision="机密")
    inbox = Coordination(db)
    assert not inbox.inbox(2).items and not inbox.inbox(1, kind="organization").items
    org.control.request(
        org.principal(1),
        snap.run_id,
        kind="decision",
        summary="更新",
        pending_id=snap.pending[0].pending_id,
        assignee_id=1,
        expires_at=int(time.time()) - 1,
    )
    (expired,) = inbox.inbox(1, kind="personal").items
    assert expired.event == "expired" and not expired.can_act
    snap = await apply(org, snap, "stop")
    assert not any(i.can_act for i in inbox.inbox(1).items)
    await org.revoke(1, snap.target_id)
    assert {i.event for i in inbox.inbox(1).items} == {"revoked"}
    assert "更新" not in inbox.inbox(1).model_dump_json()


async def test_bound_version_changes_hold_approval_and_preserve_citations(db):
    writer = Writer()
    org = Organization(db, executor=writer)
    s = await start(org, project_id="customer-a")
    rule = writer.calls[0]["rules"][0]
    key = "R-POINTS-IDEMPOTENCY"
    assert rule["req_id"] == key and rule["confirmed_by"] == 2 and rule["source_msg_pk"] > 0
    assert "客户 A 确认" not in json.dumps(writer.calls, ensure_ascii=False)
    result = update_or_revoke_requirement(
        db, caller_user_id=2, req_id=key, new_statement="必须提供幂等记录"
    )
    assert s.target_id in result["alerted_groups"]
    inbox = Coordination(db)
    for user in [1, 2, 3]:
        assert any(i.event == "rule_changed" and key in i.rule_ids for i in inbox.inbox(user).items)
    assert not any(i.can_act for i in inbox.inbox(1).items)
    approval = cmd(s, "accept_delivery")
    with pytest.raises(ControlError, match="stale"):
        await org.submit(org.principal(1), approval)
    assert org.control.lookup(org.principal(1), approval.command_id) is None
    s = await apply(org, s, "append", "依据新规则重做")
    assert writer.calls[-1]["rules"][0]["version"] == 2
    assert all(i.event != "rule_changed" for i in inbox.inbox(1).items)
    s = await apply(org, s, "reply", "草稿 draft-0")
    s = await apply(org, s, "accept_delivery")
    assert s.status == "completed"
    with db.connect() as c:
        version = c.execute(
            "SELECT citations_json,author_agent_id FROM deliverable_versions WHERE group_id=?",
            (s.target_id,),
        ).fetchone()
    assert version["author_agent_id"] == "ai-executor"
    (citation,) = json.loads(version["citations_json"])
    assert (
        citation["requirement_id"] == key
        and citation["version"] == 2
        and citation["owner_user_id"] == 2
    )


@pytest.mark.parametrize("mode", ["private", "ai", "cross_team"])
async def test_private_assistant_or_foreign_thread_cannot_be_authoritative(db, mode):
    with db.transaction() as c:
        if mode == "private":
            c.execute("UPDATE threads SET visibility='private'")
        elif mode == "ai":
            c.execute("UPDATE thread_messages SET role='assistant'")
        else:
            c.execute("UPDATE threads SET user_group_id=NULL")
    writer = Writer()
    s = await start(Organization(db, executor=writer), project_id="customer-a")
    assert writer.calls[0]["rules"] == [] and s.pending[0].kind == "delivery"


async def test_conflicting_rules_require_selection_and_separate_decider_approval(db):
    writer = Writer()
    org = Organization(db, executor=writer)
    rule = promote_my_ai_rule(
        db,
        caller_user_id=2,
        project_id="customer-a",
        title="积分兑换必须防止重复扣减",
        statement="按订单号去重",
    )
    s = await start(org, project_id="customer-a", decider_id=2)
    assert not writer.calls and s.pending[0].kind == "decision"
    assert "按订单号去重" in s.pending[0].summary and "相同请求" in s.pending[0].summary
    assert any(i.event == "rule_conflict" for i in Coordination(db).inbox(1).items)
    choice = f"采用规则 {rule['req_id']} v1"
    s = await apply(org, s, "reply", choice, user=2)
    with pytest.raises(ControlError):
        await apply(org, s, "confirm_decision", user=2)
    s = await apply(org, s, "append", choice)
    assert "按订单号去重" in s.pending[0].summary and "相同请求" not in s.pending[0].summary
    with pytest.raises(ControlError):
        await apply(org, s, "confirm_decision")
    s = await apply(org, s, "confirm_decision", user=2)
    assert s.pending[0].kind == "delivery" and len(writer.calls) == 1
    (selected,) = writer.calls[0]["rules"]
    assert selected["statement"] == "按订单号去重"
    assert any(i.event == "approved" for i in Coordination(db).inbox(2).items)


async def test_bounded_independent_drafts_and_synthesis(db):
    writer = Writer()
    org = Organization(db, executor=writer)
    a, b = "# 甲\n" + "甲" * 13000 + "\n", "# 乙\n" + "乙" * 14500
    s = await start(org, materials=a + b, allow_delegate=True, independent_inputs=True)
    first, second, summary = writer.calls
    assert first["materials"] == a and second["materials"] == b and not second["previous"]
    assert summary["materials"] == "" and summary["previous"] == ["草稿 draft-0", "草稿 draft-1"]
    assert "草稿 synthesis" in s.pending[0].summary


@pytest.mark.parametrize(
    ("intent", "materials", "reason"),
    [
        ({"required_tools": ["publish"]}, "", "missing_tool"),
        ({"independent_inputs": True, "allow_delegate": True}, "不可拆分" * 6000, "context_budget"),
    ],
    ids=["missing_tool", "context_budget"],
)
async def test_missing_tools_and_unsafe_boundaries_do_not_invoke_model(
    db, intent, materials, reason
):
    writer = Writer()
    org = Organization(db, executor=writer)
    s = await start(org, materials=materials, **intent)
    assert not writer.calls and s.status == "failed"
    assert any(step.evidence == reason for step in s.steps)


async def test_withdrawn_rule_origin_redacts_stale_candidate_and_blocks_receipt(db):
    promote_my_ai_rule(
        db,
        caller_user_id=2,
        project_id="customer-a",
        title="积分兑换必须防止重复扣减",
        statement="按订单号去重",
    )
    writer = Writer()
    org = Organization(db, executor=writer)
    s = await start(org, project_id="customer-a")
    s = await apply(org, s, "append", "采用规则 R-POINTS-IDEMPOTENCY v1")
    assert "相同请求" in s.pending[0].summary
    with db.transaction() as c:
        c.execute("UPDATE threads SET visibility='private'")
    inbox = Coordination(db).inbox(1)
    assert "相同请求" not in inbox.model_dump_json()
    assert any(i.event == "rule_changed" and not i.can_act for i in inbox.items)
    refusal = cmd(s, "confirm_decision").model_copy(update={"kind": "reject"})
    with pytest.raises(ControlError, match="stale"):
        await org.submit(org.principal(1), refusal)
    assert not org.control.lookup(org.principal(1), refusal.command_id)
    with pytest.raises(ControlError, match="stale"):
        await apply(org, s, "confirm_decision")
    assert not writer.calls
    s = await apply(org, s, "append", "使用有效规则")
    assert s.pending[0].kind == "delivery" and len(writer.calls) == 1


async def test_source_removed_after_generation_prevents_acceptance_but_not_stop(db):
    from octop.infra.bot_groups.ai_team_domain.code_sources import create_code_source

    source = create_code_source(
        db, 1, name="团队项目", location="https://example.org/team/example.git"
    )
    writer = Writer()
    org = Organization(db, executor=writer)
    s = await start(org, source_ids=[source["source_id"]])
    assert writer.calls[0]["sources"][0]["name"] == "团队项目"
    assert "example.org" not in json.dumps(writer.calls)
    with db.transaction() as c:
        c.execute("UPDATE organization_resources SET revoked_at=1 WHERE group_id=?", (s.target_id,))
    assert {i.event for i in Coordination(db).inbox(1).items} == {"revoked"}
    with pytest.raises(ControlError, match="forbidden"):
        await apply(org, s, "accept_delivery")
    assert (await apply(org, s, "stop")).status == "stopped"


async def test_explicit_candidate_uses_one_approval_for_same_decision(db):
    promote_my_ai_rule(
        db,
        caller_user_id=2,
        project_id="customer-a",
        title="积分兑换必须防止重复扣减",
        statement="按订单号去重",
    )
    writer = Writer()
    org = Organization(db, executor=writer)
    s = await start(org, project_id="customer-a", decision="按订单号去重")
    assert s.pending[0].kind == "decision" and "按订单号去重" in s.pending[0].summary
    s = await apply(org, s, "confirm_decision")
    assert s.pending[0].kind == "delivery" and len(s.confirmations) == 1
    assert len(writer.calls) == 1 and writer.calls[0]["rules"][0]["statement"] == "按订单号去重"


async def test_rule_update_during_generation_holds_automatic_handoff(db):
    class ConcurrentWriter(Writer):
        async def __call__(self, goal, node, prompt, write, cancel):
            if not self.calls:
                update_or_revoke_requirement(
                    db, caller_user_id=2, req_id="R-POINTS-IDEMPOTENCY", revoke=True
                )
            return await super().__call__(goal, node, prompt, write, cancel)

    writer = ConcurrentWriter()
    org = Organization(db, executor=writer)
    s = await start(org, project_id="customer-a", independent_review=True)
    assert (
        len(writer.calls) == 1
        and s.pending[0].kind == "decision"
        and "变更" in s.pending[0].summary
    )
    assert not any(i.can_act for i in Coordination(db).inbox(1).items)
    with pytest.raises(ControlError, match="stale"):
        await apply(org, s, "confirm_decision")
    s = await apply(org, s, "append", "撤销后重做")
    assert len(writer.calls) == 3 and not writer.calls[-1]["rules"]
    assert s.pending[0].kind == "delivery"


async def test_rule_summaries_are_live_projections_in_the_run_and_its_event_log(db):
    from octop.infra.remote_access.adapter import ControlAdapter

    promote_my_ai_rule(
        db,
        caller_user_id=2,
        project_id="customer-a",
        title="积分兑换必须防止重复扣减",
        statement="按订单号去重",
    )
    adapter = ControlAdapter(db)
    org = adapter.org
    org.executor = Writer()
    s = await start(org, project_id="customer-a")
    s = await apply(org, s, "append", "采用规则 R-POINTS-IDEMPOTENCY v1")
    args = (1, s.target_type, s.target_id, s.run_id)
    assert "相同请求" in (await adapter.snapshot(*args))["pending"][0]["summary"]
    with db.transaction() as c:
        c.execute("UPDATE threads SET visibility='private'")
    snapshot = await adapter.snapshot(*args)
    assert "相同请求" not in str(snapshot)
    assert "confirm_decision" not in snapshot["capabilities"]
    assert "相同请求" not in str(await adapter.events(*args, 0, 1))


async def test_conflict_selection_is_renewable_after_explicit_stop_without_regeneration(db):
    promote_my_ai_rule(
        db,
        caller_user_id=2,
        project_id="customer-a",
        title="积分兑换必须防止重复扣减",
        statement="按订单号去重",
    )
    writer = Writer()
    org = Organization(db, executor=writer)
    s = await start(org, project_id="customer-a")
    s = await apply(org, s, "append", "采用规则 R-POINTS-IDEMPOTENCY v1")
    s = await apply(org, s, "confirm_decision")
    assert s.pending[0].kind == "delivery"
    s = await apply(org, s, "stop")
    await org.submit(
        org.principal(1),
        cmd(s, "resume").model_copy(update={"requirements_version": s.requirements_version}),
    )
    s = await org.drain(org.principal(1), s.run_id)
    decision = next(p for p in s.pending if p.kind == "decision")
    assert len(writer.calls) == 1
    await org.submit(
        org.principal(1),
        cmd(s, "confirm_decision").model_copy(
            update={"pending_id": decision.pending_id, "revision": decision.revision}
        ),
    )
    assert len(writer.calls) == 1


@pytest.mark.parametrize("confirmed", [True, False])
async def test_partial_download_discards_withdrawn_rule_even_while_target_is_visible(db, confirmed):
    from types import SimpleNamespace
    from unittest.mock import Mock

    from octop.infra.remote_access.adapter import ControlAdapter
    from octop.infra.remote_access.transport import PhoneChannel

    promote_my_ai_rule(
        db,
        caller_user_id=2,
        project_id="customer-a",
        title="积分兑换必须防止重复扣减",
        statement="按订单号去重",
    )

    class LongTranscript(ControlAdapter):
        async def snapshot(self, *args):
            row = await super().snapshot(*args)
            row["messages"] = [{"message_id": "m", "speaker_id": "s", "text": "字" * 400000}]
            return row

    adapter = LongTranscript(db)
    org = adapter.org
    org.executor = Writer()
    s = await start(org, project_id="customer-a")
    s = await apply(org, s, "append", "采用规则 R-POINTS-IDEMPOTENCY v1")
    if confirmed:
        s = await apply(org, s, "confirm_decision")
    target = {"target_type": s.target_type, "target_id": s.target_id}
    request = {**target, "request_id": "p", "run_id": s.run_id}
    session = SimpleNamespace(user_id=1, targets=[target])
    frames = []

    async def send(text):
        frames.append(json.loads(text))

    channel = PhoneChannel(Mock(), session, adapter, send, "relay")
    await channel.handle(json.dumps({**request, "type": "snapshot"}))
    assert frames[-1]["type"] == "snapshot_begin"
    assert "相同请求".encode() in channel.transfer.data
    part = {**request, "type": "snapshot_next", "offset": 0}
    await channel.handle(json.dumps(part))
    assert frames[-1]["type"] == "snapshot_part"
    part["offset"] = len(frames[-1]["data"].encode())
    with db.transaction() as c:
        c.execute("UPDATE threads SET visibility='private'")
    assert await adapter.authorize(1, s.target_type, s.target_id, s.run_id)
    await channel.handle(json.dumps(part))
    assert frames[-1]["type"] == "error"
    assert frames[-1]["code"] == "snapshot_required"
    assert channel.transfer is None
    await channel.handle(json.dumps({**request, "type": "snapshot"}))
    assert "相同请求".encode() not in channel.transfer.data


async def test_rule_rejection_is_personal_and_never_exposes_a_withdrawn_candidate(db):
    from octop.infra.remote_access.adapter import ControlAdapter

    promote_my_ai_rule(
        db,
        caller_user_id=2,
        project_id="customer-a",
        title="积分兑换必须防止重复扣减",
        statement="按订单号去重",
    )
    adapter = ControlAdapter(db)
    adapter.org.executor = writer = Writer()
    s = await start(adapter.org, project_id="customer-a", decider_id=2, decision="按订单号去重")
    assert "按订单号去重" in s.pending[0].summary
    refuse = cmd(s, "confirm_decision").model_copy(update={"kind": "reject"})
    with pytest.raises(ControlError, match="forbidden"):
        await adapter.org.submit(adapter.org.principal(1), refuse)
    await adapter.org.submit(adapter.org.principal(2), refuse)
    denied = await adapter.org.drain(adapter.org.principal(1), s.run_id)
    assert not writer.calls and denied.status == "waiting"
    personal = Coordination(db).inbox(2, kind="personal").items
    assert any(i.event == "rejected" and not i.can_act for i in personal)
    assert not any(i.event == "rejected" for i in Coordination(db).inbox(3).items)
    with db.transaction() as c:
        c.execute("UPDATE threads SET visibility='private'")
    for user in (1, 2, 3):
        view = await adapter.snapshot(user, "team_task", s.target_id, s.run_id)
        assert view["rejections"][0]["summary"] == ""
        events = await adapter.events(user, "team_task", s.target_id, s.run_id, 0, 1)
        assert events[-1]["kind"] == "reject" and events[-1]["pending"]["summary"] == ""
        assert "按订单号去重" not in json.dumps([view, events], ensure_ascii=False)
    with db.connect() as c:
        assert not c.execute(
            "SELECT 1 FROM organization_decisions WHERE group_id=?", (s.target_id,)
        ).fetchone()


async def test_rejected_business_decision_is_replaced_by_revision(db):
    writer = Writer()
    org = Organization(db, executor=writer)
    before = await start(org, decision="留样 7 天？", decider_id=2)
    stale = cmd(before, "confirm_decision")
    await org.submit(org.principal(2), stale.model_copy(update={"kind": "reject"}))
    rejected = await org.drain(org.principal(1), before.run_id)
    assert rejected.rejected and not writer.calls
    new = await apply(org, rejected, "append", "改为留样 14 天")
    assert new.requirements_version == 2
    assert new.rejections[0].summary == "留样 7 天？"
    assert new.pending[0].summary == "改为留样 14 天"
    with pytest.raises(ControlError):
        await org.submit(org.principal(2), cmd(before, "confirm_decision"))
    await apply(org, new, "confirm_decision", user=2)
    assert writer.calls[0]["confirmed"] == ["改为留样 14 天"]
    with db.connect() as c:
        assert tuple(
            c.execute(
                "SELECT requirements_version,summary,confirmed_by FROM organization_decisions WHERE group_id=?",
                (before.target_id,),
            ).fetchone()
        ) == (2, "改为留样 14 天", 2)


async def test_reissued_decision_shows_current_amendment_and_checks_stale_receipt(db):
    org = Organization(db, executor=Writer())
    initial = await start(org, decision="确认交付日")
    amended = await apply(org, initial, "append", "交付日改为周三")
    assert "交付日改为周三" in amended.pending[0].summary
    org.control.request(
        org.principal(1),
        amended.run_id,
        kind="decision",
        node_id="decision",
        summary="确认交付日",
        pending_id=amended.pending[0].pending_id,
        assignee_id=1,
    )
    stale = org.control.snapshot(org.principal(1), amended.run_id)
    with pytest.raises(ControlError, match="stale"):
        await apply(org, stale, "confirm_decision")


@pytest.mark.parametrize("mode", ["auto", "hybrid"])
async def test_project_team_has_planner_executor_and_review_with_versioned_verdict(db, mode):
    writer = Writer()
    org = Organization(db, executor=writer)
    s = await start(org, mode=mode, allow_delegate=True, independent_review=True)
    assert s.status == "waiting" and s.pending[0].kind == "delivery"
    assert [m.speaker_id for m in s.messages[1:]] == ["ai-planner", "ai-executor", "ai-checker"]
    assert writer.calls[1]["previous"] == ["草稿 draft-0"]
    assert writer.calls[2]["previous"] == ["草稿 draft-0", "草稿 draft-1"]
    assert writer.calls[0]["assigned_deliverable"] != writer.calls[1]["assigned_deliverable"]
    assert "第 1 位" in writer.calls[0]["assigned_deliverable"]
    assert "第 2 位" in writer.calls[1]["assigned_deliverable"]
    assert "最终正文" in writer.calls[1]["assigned_deliverable"]
    s = await apply(org, s, "accept_delivery")
    assert s.status == "completed"
    with db.connect() as c:
        result = c.execute(
            "SELECT content_md,author_agent_id,checker_agent_id,checker_verdict,checker_summary FROM deliverable_versions WHERE group_id=?",
            (s.target_id,),
        ).fetchone()
        assert tuple(result) == (
            "草稿 draft-1",
            "ai-executor",
            "ai-checker",
            "passed",
            "逐项核对一致",
        )


@pytest.mark.parametrize(
    ("reply", "reason"),
    [
        (
            '{"verdict":"needs_fix","summary":"不通过","fixed_gap":"25-8 应为 17，原稿为 19"}',
            "review_unresolved",
        ),
        ("复核结论：不通过，原稿为 19", "invalid_review"),
        ('{"verdict":"passed","fixed_gap":"仍有错误"}', "invalid_review"),
        ('{"verdict":"passed"}', "invalid_review"),
    ],
)
async def test_project_review_must_pass_before_human_acceptance(db, reply, reason):
    async def generate(goal, node, prompt, write, cancel):
        return reply if node.action == "review" else "25-8=19"

    org = Organization(db, executor=generate)
    s = await start(org, independent_review=True)
    assert s.status == "failed" and not s.pending
    assert s.steps[-1].node_id == "review" and s.steps[-1].evidence == reason
    if reason == "review_unresolved":
        assert "应为 17" in s.messages[-1].text
    with db.connect() as c:
        assert not c.execute(
            "SELECT 1 FROM deliverable_versions WHERE group_id=?", (s.target_id,)
        ).fetchone()


async def test_missing_model_blocks_goal_without_persisting_a_failed_card(db):
    with pytest.raises(ControlError, match="model_unavailable"):
        await start(Organization(db), prototype_first=True)
    with db.connect() as conn:
        assert not conn.execute("SELECT 1 FROM organization_goals").fetchone()


@pytest.mark.parametrize("change_engine", [False, True])
async def test_explicit_controlled_external_probes_without_data_and_pins_engine(
    db, monkeypatch, change_engine
):
    from octop.infra.run_control.contracts import ExecutionBinding

    settings = SettingsRepo(db)
    execution_engine.set_external_execution_engine(settings, "codex")
    monkeypatch.setattr(execution_engine, "external_agent_policy_allowed_strict", lambda *_: True)
    sent = []

    async def model(db, runner, prompt, simple, assignment, cancel):
        assert runner == "codex" and cancel.workspace is None
        cancel.record(ExecutionBinding(runner=runner, model="qa-model"))
        sent.append(prompt)
        if len(sent) == 1:
            assert "核查" not in prompt and "OK" in prompt
            return "OK"
        assert cancel.workspace_engine.model == "qa-model"
        if "verdict" in prompt:
            return '{"verdict":"passed","summary":"已核对"}'
        return "按第 1 步执行"

    monkeypatch.setattr("octop.infra.organization.workspace_engine.run_external", model)
    monkeypatch.setattr("octop.infra.organization.execution.run_external", model)
    org = Organization(db)
    request = NewGoal(
        command_id="approved",
        intent=Intent(
            goal="核查",
            decision="确认后开始",
            project_runner="codex",
            allow_delegate=True,
            independent_review=True,
        ),
    )
    initial = await org.create(1, request)
    s = await org.drain(org.principal(1), initial.run_id)
    assert len(sent) == 1 and s.pending[0].kind == "decision"
    if change_engine:
        execution_engine.set_external_execution_engine(settings, "antigravity")
    assert (await org.create(1, request)).run_id == s.run_id
    assert len(sent) == 1
    out = await apply(org, s, "confirm_decision")
    if change_engine:
        assert out.status == "failed" and len(sent) == 1
        assert out.steps[0].evidence == "workspace_engine_changed"
    else:
        assert out.status == "waiting" and len(sent) == 4
        assert all("核查" in prompt for prompt in sent[1:])
        assert (await apply(org, out, "accept_delivery")).status == "completed"


async def test_failed_project_account_probe_never_publishes_business_data(db, monkeypatch):
    execution_engine.set_external_execution_engine(SettingsRepo(db), "codex")
    monkeypatch.setattr(execution_engine, "external_agent_policy_allowed_strict", lambda *_: True)

    async def unavailable(db, runner, prompt, *args):
        assert "核查" not in prompt
        raise ControlError("external_auth_required")

    monkeypatch.setattr("octop.infra.organization.workspace_engine.run_external", unavailable)
    with pytest.raises(ControlError, match="external_auth_required"):
        await start(Organization(db), project_runner="codex")
    with db.connect() as conn:
        assert not conn.execute("SELECT 1 FROM organization_goals").fetchone()


@pytest.mark.parametrize("agents", [[], ["ai-planner", "ai-executor"]])
async def test_budget_covers_all_selected_roles_before_creating_project(db, agents):
    org = Organization(db, executor=Writer())
    with pytest.raises(OctopError, match="action budget"):
        await start(
            org,
            agents=agents,
            mode="fixed" if agents else "auto",
            allow_delegate=not agents,
            prototype_first=True,
            independent_review=True,
            action_budget=5,
        )
    with db.connect() as c:
        assert not c.execute("SELECT 1 FROM organization_goals").fetchone()
