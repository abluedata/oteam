"""Restart an actual organization dispatcher without ever calling a live external model."""

from __future__ import annotations

import asyncio

import pytest

from octop.infra.bot_groups import ai_team_domain as team
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.organization.goals import NewGoal
from octop.infra.organization.routing import Intent
from octop.infra.organization.runtime import Organization
from octop.infra.run_control import Command, ControlError


@pytest.fixture
def db(tmp_path):
    pool = SqlitePool(tmp_path / "recovery.db")
    run_migrations(pool)
    team.ensure_demo_seeded(pool)
    with pool.transaction() as conn:
        conn.execute("UPDATE users SET permissions=?", ('["octop_bot"]',))
    try:
        yield pool
    finally:
        pool.close()


class Writer:
    def __init__(self, block=False):
        self.calls = 0
        self.started = asyncio.Event()
        self.gate = asyncio.Event()
        if not block:
            self.gate.set()

    async def __call__(self, goal, node, prompt, write, cancel):
        self.calls += 1
        self.started.set()
        await self.gate.wait()
        write("draft")
        return "draft"


def request(key="new", **kwargs):
    return NewGoal(command_id=key, intent=Intent(goal="采购撤回", **kwargs))


def command(snap, kind, key, **details):
    return Command(
        command_id=key,
        target_type="team_task",
        target_id=snap.target_id,
        run_id=snap.run_id,
        kind=kind,
        generation=snap.generation,
        requirements_version=snap.requirements_version,
        **details,
    )


def persisted(org, key):
    """Simulate exit after the goal and the durable journal commit, before worker notification."""
    goal = org.goals.create(1, request(key))
    return org.control.create(
        org.principal(1), "team_task", goal.group_id, command_id=key, text="采购撤回"
    )


async def test_goal_and_first_receipt_roll_back_together(db):
    org = Organization(db, executor=Writer())
    actor = org.principal(1)
    snap = persisted(org, "old")
    org.control.submit(actor, command(snap, "stop", "conflict"))
    with pytest.raises(ControlError, match="conflict"):
        await org.create(1, request("conflict"))
    with db.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM organization_goals").fetchone()[0] == 1
        assert (
            conn.execute("SELECT COUNT(*) FROM bot_groups WHERE control_scope<>''").fetchone()[0]
            == 1
        )
        assert conn.execute("SELECT COUNT(*) FROM control_runs").fetchone()[0] == 1
    assert org.control.lookup(actor, "conflict").kind == "stop"


async def test_restart_dispatches_only_accepted_rechecks_device_and_preserves_waiting(db):
    creator = Organization(db, executor=Writer(), device_check=lambda *_: True)
    actor = creator.principal(1)
    accepted = persisted(creator, "ready")
    stopped = persisted(creator, "stop")
    paused = persisted(creator, "pause")
    pending = persisted(creator, "pending")
    denied = persisted(creator, "deleted-phone")
    creator.control.submit(actor, command(stopped, "stop", "s"))
    creator.control.submit(actor, command(paused, "pause", "p"))
    creator.control.request(
        actor, pending.run_id, kind="decision", summary="approved?", assignee_id=1
    )
    creator.control.submit(
        creator.principal(1, "mobile"), command(denied, "append", "from-device", text="edit")
    )
    writer = Writer()
    org = Organization(db, executor=writer, device_check=lambda *_: False)
    await org.startup()
    try:
        assert (await org.drain(actor, accepted.run_id)).status == "waiting"
        assert (await org.drain(actor, stopped.run_id)).status == "stopped"
        assert (await org.drain(actor, paused.run_id)).status == "paused"
        assert (await org.drain(actor, pending.run_id)).status == "waiting"
        assert not (await org.drain(actor, denied.run_id)).steps
        await org.startup()
        assert writer.calls == 1
    finally:
        await org.shutdown()


async def test_lost_dispatcher_requires_owner_evidence_and_explicit_resume(db):
    before = Organization(db, executor=Writer())
    actor = before.principal(1)
    snap = persisted(before, "lost")
    before.control.start(
        actor,
        snap.run_id,
        step_id="external",
        node_id="draft",
        generation=1,
        requirements_version=1,
        action="draft",
    )
    before.control.submit(actor, command(snap, "stop", "s"))
    writer = Writer()
    org = Organization(db, executor=writer)
    await org.startup()
    try:
        lost = await org.drain(actor, snap.run_id)
        assert lost.status == "stop_unconfirmed" and lost.steps[0].status == "unknown"
        with pytest.raises(ControlError):
            await org.submit(actor, command(lost, "resume", "early"))
        fields = {"outcome": "cancelled", "evidence": "exit report", "generation": lost.generation}
        for uid, change in [(2, {}), (1, {"generation": 1}), (1, {"evidence": "   "})]:
            with pytest.raises(ControlError):
                await org.reconcile(uid, snap.run_id, "external", **(fields | change))
        result = await org.reconcile(1, snap.run_id, "external", **fields)
        assert result.status == "stopped"
        assert (await org.drain(actor, snap.run_id)).status == "stopped"
        assert not writer.calls
        await org.submit(actor, command(result, "resume", "r"))
        assert (await org.drain(actor, snap.run_id)).status == "waiting"
        assert writer.calls == 1
    finally:
        await org.shutdown()


async def test_later_worker_does_not_steal_live_execution(db):
    writer = Writer(block=True)
    original = Organization(db, executor=writer)
    actor = original.principal(1)
    snap = await original.create(1, request())
    await asyncio.wait_for(writer.started.wait(), 3)
    later = Organization(db, executor=writer)
    try:
        await later.startup()
        live = later.control.snapshot(actor, snap.run_id)
        assert live.status == "running" and live.steps[0].lease_until > 0
        writer.gate.set()
        assert (await original.drain(actor, snap.run_id)).status == "waiting"
        assert writer.calls == 1
    finally:
        writer.gate.set()
        await original.drain(actor, snap.run_id)
        await later.shutdown()


async def test_shutdown_bounds_unresponsive_executor_and_never_replays_it(db):
    writer = Writer(block=True)
    original = Organization(db, executor=writer)
    actor = original.principal(1)
    snap = await original.create(1, request())
    await asyncio.wait_for(writer.started.wait(), 3)
    await asyncio.wait_for(original.shutdown(timeout=0.01), 3)
    restarted = Organization(db, executor=writer)
    try:
        await restarted.startup()
        status = await restarted.drain(actor, snap.run_id)
        assert status.status == "stop_unconfirmed" and writer.calls == 1
    finally:
        writer.gate.set()
        await restarted.shutdown()


async def test_lost_lease_cannot_be_revived_by_a_late_write_or_heartbeat(db, monkeypatch):
    org = Organization(db, executor=Writer())
    actor = org.principal(1)
    snap = persisted(org, "expired")
    control = org.control
    monkeypatch.setattr(control, "lease_time", lambda repo: 100)
    step = control.start(
        actor,
        snap.run_id,
        step_id="external",
        node_id="draft",
        generation=1,
        requirements_version=1,
        worker_id="worker",
    )
    assert step.lease_until == 190
    monkeypatch.setattr(control, "lease_time", lambda repo: 120)
    assert not control.renew(actor, snap.run_id, step.step_id, "other")
    assert control.renew(actor, snap.run_id, step.step_id, "worker")
    assert control.snapshot(actor, snap.run_id).steps[0].lease_until == 210
    monkeypatch.setattr(control, "lease_time", lambda repo: 211)
    assert not control.renew(actor, snap.run_id, step.step_id, "worker")
    with pytest.raises(ControlError):
        control.write(
            actor,
            snap.run_id,
            step_id="external",
            speaker_id="worker",
            message_id="old",
            delta="stale",
        )
    stale = control.finish(actor, snap.run_id, "external", evidence="late")
    assert stale.status == "stop_unconfirmed" and stale.steps[0].status == "unknown"


async def test_reopen_sqlite_and_poll_expired_lease_without_dispatch(db, monkeypatch):
    from octop.infra.organization import runtime

    creator = Organization(db, executor=Writer())
    actor = creator.principal(1)
    snap = persisted(creator, "crash")
    running = creator.control.start(
        actor,
        snap.run_id,
        step_id="entered",
        node_id="draft",
        action="draft",
        generation=1,
        requirements_version=1,
        worker_id="vanished",
    )
    path = db.path
    db.close()
    reopened = SqlitePool(path)
    writer = Writer()
    restarted = Organization(reopened, executor=writer)
    monkeypatch.setattr(runtime, "RECONCILE_SECONDS", 0.01)
    try:
        await restarted.startup()
        assert restarted.control.snapshot(actor, snap.run_id).status == "running"
        monkeypatch.setattr(restarted.control, "lease_time", lambda repo: running.lease_until + 1)
        async with asyncio.timeout(3):
            while restarted.control.snapshot(actor, snap.run_id).status != "stop_unconfirmed":
                await asyncio.sleep(0.015)
        assert restarted.control.lookup(actor, "crash").status == "stop_unconfirmed"
        assert not writer.calls
    finally:
        await restarted.shutdown()
        reopened.close()


async def test_concurrent_intake_startups_have_one_actual_executor(db):
    writer = Writer()
    first = Organization(db, executor=writer)
    second = Organization(db, executor=writer)
    actor = first.principal(1)
    a, b = await asyncio.gather(first.create(1, request()), second.create(1, request()))
    assert a.run_id == b.run_id
    await asyncio.gather(first.drain(actor, a.run_id), second.drain(actor, b.run_id))
    assert first.control.snapshot(actor, a.run_id).status == "waiting"
    assert writer.calls == 1
    with db.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM organization_goals").fetchone()[0] == 1
        assert conn.execute("SELECT COUNT(*) FROM control_commands").fetchone()[0] == 1
        assert conn.execute("SELECT COUNT(*) FROM control_runs").fetchone()[0] == 1


async def test_revoked_goal_can_be_checked_but_never_resumed(db):
    org = Organization(db, executor=Writer())
    actor = org.principal(1)
    snap = persisted(org, "withdrawn")
    org.control.start(
        actor,
        snap.run_id,
        step_id="check",
        node_id="draft",
        generation=1,
        requirements_version=1,
        action="draft",
    )
    await org.revoke(1, snap.target_id)
    await org.startup()
    try:
        lost = await org.drain(actor, snap.run_id)
        assert lost.status == "stop_unconfirmed"
        verified = await org.reconcile(
            1,
            snap.run_id,
            "check",
            generation=lost.generation,
            outcome="failed",
            evidence="executor audit",
        )
        assert verified.status == "stopped"
        with pytest.raises(ControlError, match="forbidden"):
            await org.submit(actor, command(verified, "resume", "forbidden"))
    finally:
        await org.shutdown()
