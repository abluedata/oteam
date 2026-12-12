"""Exercise real goal intake and the scheduler with deterministic model output."""

import asyncio
import itertools

import pytest

from octop.infra.bot_groups import ai_team_domain as team
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.errors import OctopError
from octop.infra.organization.goals import NewGoal
from octop.infra.organization.routing import Intent
from octop.infra.organization.runtime import Organization
from octop.infra.run_control import Command, ControlError


@pytest.fixture
def db(tmp_path):
    pool = SqlitePool(tmp_path / "controlled.db")
    run_migrations(pool)
    team.ensure_demo_seeded(pool)
    with pool.transaction() as conn:
        conn.execute("UPDATE users SET permissions=?", ('["octop_bot"]',))
    try:
        yield pool
    finally:
        pool.close()


class Executor:
    def __init__(self):
        self.calls = []
        self.gate = asyncio.Event()
        self.started = asyncio.Event()
        self.gate.set()

    async def __call__(self, goal, node, prompt, write, cancel):
        self.calls.append((node.action, prompt))
        self.started.set()
        await self.gate.wait()
        write("确认")
        write("撤回规则")
        return "确认撤回规则"


ids = itertools.count(1)


def command(s, kind, **extras):
    if kind.startswith("confirm") or kind == "accept_delivery":
        p = s.pending[0]
        extras.update(pending_id=p.pending_id, seat_id=p.seat_id, revision=p.revision)
    return Command(
        target_type="team_task",
        target_id=s.target_id,
        run_id=s.run_id,
        generation=s.generation,
        requirements_version=s.requirements_version,
        command_id=f"cmd-{next(ids)}",
        kind=kind,
        **extras,
    )


def request(**kw):
    return NewGoal(command_id="create", intent=Intent(goal="整理采购计划撤回方案", **kw))


async def test_stop_wins_over_late_confirm_and_reconnect_does_not_start(db):
    executor = Executor()
    org = Organization(db, executor=executor, device_check=lambda *args: True)
    actor = org.principal(1)
    phone = org.principal(1, "phone")
    snap = await org.create(1, request(prototype_first=True))
    snap = await org.drain(actor, snap.run_id)
    assert [p.kind for p in snap.pending] == ["prototype"]
    assert snap.messages[-1].text == "确认撤回规则"
    stop = command(snap, "stop")
    receipt = await org.submit(phone, stop)
    assert org.control.lookup(phone, stop.command_id).run_id == snap.run_id
    assert (await org.submit(phone, stop)).seq == receipt.seq
    with pytest.raises(ControlError):
        await org.submit(actor, command(snap, "confirm_prototype"))
    current = await org.drain(actor, snap.run_id)
    assert current.status == "stopped" and len(executor.calls) == 1
    assert not team.get_task_detail(db, 1, snap.target_id)["group"]["execution"]
    with pytest.raises(OctopError):
        await team.resume_paused_task_async(db, snap.target_id, caller_user_id=1)
    await org.submit(actor, command(current, "resume"))
    refreshed = await org.drain(actor, snap.run_id)
    assert refreshed.pending[0].revision > snap.pending[0].revision
    assert len(executor.calls) == 1
    ack = command(refreshed, "confirm_prototype")
    await org.submit(actor, ack)
    await org.submit(actor, ack)
    draft = await org.drain(actor, snap.run_id)
    assert [s for s, _ in executor.calls] == ["prototype_draft", "draft"]
    assert [p.kind for p in draft.pending] == ["delivery"]
    assert draft.status == "waiting"
    await org.submit(actor, command(draft, "accept_delivery"))
    result = await org.drain(actor, snap.run_id)
    assert result.status == "completed"
    detail = team.get_task_detail(db, 1, snap.target_id)
    assert detail["group"]["pipeline_stage"] == "approved"
    assert not detail["group"]["execution"]
    assert detail["deliverable_versions"][0]["content_md"] == "确认撤回规则"


async def test_inflight_stays_stopping_while_waiting_for_cancel(db):
    executor = Executor()
    executor.gate.clear()
    org = Organization(db, executor=executor)
    s = await org.create(1, request(mode="fixed", agents=["ai-executor", "ai-planner"]))
    owner = org.principal(1)
    await asyncio.wait_for(executor.started.wait(), 2)
    await org.submit(owner, command(s, "append", text="只读操作"))
    stopped = await org.submit(owner, command(s, "stop"))
    assert stopped.status == "stopping"
    executor.gate.set()
    halted = await org.drain(owner, s.run_id)
    assert halted.status == "stopped" and len(executor.calls) == 1
    assert halted.appends[0].applied_step_id == ""
    await org.submit(owner, command(halted, "resume"))
    done = await org.drain(owner, s.run_id)
    assert done.status == "waiting"
    assert "只读操作" in executor.calls[-1][1] and done.appends[0].applied_step_id


async def test_decision_is_not_advice_and_revision_retires_prior_approval(db):
    executor = Executor()
    org = Organization(db, executor=executor)
    start = await org.create(1, request(decision="仅初审前可撤回"))
    actor = org.principal(1)
    snap = await org.drain(actor, start.run_id)
    assert snap.status == "waiting" and not executor.calls
    await org.submit(actor, command(snap, "reply", text="咨询回复"))
    assert (await org.drain(actor, start.run_id)).pending
    with pytest.raises(ControlError):
        await org.submit(org.principal(2), command(snap, "confirm_decision"))
    await org.submit(actor, command(snap, "confirm_decision"))
    before = await org.drain(actor, snap.run_id)
    assert before.pending[0].kind == "delivery"
    assert len(executor.calls) == 1
    await org.submit(actor, command(before, "append", text="增加禁用场景"))
    with pytest.raises(ControlError):
        await org.submit(actor, command(before, "accept_delivery"))
    now = await org.drain(actor, start.run_id)
    assert [p.kind for p in now.pending] == ["decision"]
    assert not now.confirmations
    assert len(executor.calls) == 1
    with db.connect() as c:
        row = c.execute("SELECT * FROM organization_decisions WHERE kind='decision'").fetchone()
        assert row["confirmed_by"] == 1 and row["superseded_at"]


async def test_revoking_source_chain_stops_new_actions_and_never_counts_as_delivery(db):
    executor = Executor()
    org = Organization(db, executor=executor)
    s = await org.create(1, request(decision="同意范围"))
    actor = org.principal(1)
    s = await org.drain(actor, s.run_id)
    await org.revoke(1, s.target_id)
    with pytest.raises(ControlError):
        await org.submit(actor, command(s, "confirm_decision"))
    assert (await org.drain(actor, s.run_id)).status == "stopped"
    assert not executor.calls


async def test_text_checks_cannot_pass_required_system_evidence(db):
    org = Organization(db, executor=Executor())
    s = await org.create(1, request(require_evidence=True))
    s = await org.drain(org.principal(1), s.run_id)
    assert s.status == "failed" and not s.pending
    assert any("evidence" in st.evidence for st in s.steps)
