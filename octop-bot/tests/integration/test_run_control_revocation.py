"""Restart with a revoked phone, exercise the real dispatcher before any model call."""

from __future__ import annotations

import json
from uuid import uuid4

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
    pool = SqlitePool(tmp_path / "revocation.db")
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
        return "completed draft"


def setup(db, *, decision="", decider_id=1):
    org = Organization(db, executor=Writer(), device_check=lambda *_: True)
    request = NewGoal(
        command_id=str(uuid4()),
        intent=Intent(goal="测试", decision=decision),
        decider_id=decider_id,
    )
    return org, org.goals.intake(org.principal(1), request)


def command(snap, kind, *, key="", **kw):
    if kind.startswith("confirm"):
        pending = snap.pending[0]
        kw.update(pending_id=pending.pending_id, revision=pending.revision, seat_id=pending.seat_id)
    return Command(
        kind=kind,
        command_id=key or str(uuid4()),
        target_type=snap.target_type,
        target_id=snap.target_id,
        run_id=snap.run_id,
        generation=snap.generation,
        requirements_version=snap.requirements_version,
        **kw,
    )


@pytest.mark.parametrize("failed", [True, False])
def test_terminal_append_returns_prior_receipt_and_rejects_new_mutation(db, failed):
    org, s = setup(db)
    actor = org.principal(1)
    prior = command(s, "append", text="合法追加")
    receipt = org.control.submit(actor, prior)
    org.control.start(
        actor, s.run_id, step_id="draft", node_id="draft", generation=1, requirements_version=2
    )
    org.control.finish(actor, s.run_id, "draft")
    terminal = org.control.complete(actor, s.run_id, generation=1, failed=failed)
    assert org.control.submit(actor, prior) == receipt
    with pytest.raises(ControlError, match="blocked"):
        org.control.submit(actor, command(terminal, "append", text="禁止追加"))
    assert org.control.snapshot(actor, s.run_id) == terminal


@pytest.mark.parametrize("before_stop", [True, False])
async def test_revoked_append_stays_frozen_until_owner_reviews_exact_unapplied_commands(
    db, before_stop
):
    org, s = setup(db)
    owner = org.principal(1)
    phone = org.principal(1, "lost")
    if before_stop:
        org.control.submit(owner, command(s, "stop"))
    for key, actor in [("phone-1", phone), ("desktop", owner), ("phone-2", phone)]:
        s = org.control.snapshot(owner, s.run_id)
        org.control.submit(actor, command(s, "append", key=key, text=f"内容-{key}"))
    writer = Writer()
    fresh = Organization(db, executor=writer, device_check=lambda device, *_: device != "lost")
    await fresh.startup()
    try:
        frozen = await fresh.drain(owner, s.run_id)
        assert frozen.status == "stopped" and frozen.review_required and not writer.calls
        assert frozen.review_append_ids == ["phone-1", "phone-2"]
        assert all(not a.applied_step_id for a in frozen.appends)
        assert fresh.control.recover(owner, s.run_id) == frozen
        assert not fresh._recovery.scan()
        for reviewer, ids in [
            (owner, []),
            (owner, ["phone-1"]),
            (owner, ["phone-2", "phone-1", "desktop"]),
            (owner, ["phone-1", "phone-1", "phone-2"]),
            (fresh.principal(1, "other"), frozen.review_append_ids),
            (fresh.principal(2), frozen.review_append_ids),
        ]:
            with pytest.raises(ControlError):
                await fresh.submit(reviewer, command(frozen, "resume", reviewed_appends=ids))
        assert fresh.control.snapshot(owner, s.run_id) == frozen
        resume = command(frozen, "resume", reviewed_appends=frozen.review_append_ids)
        await fresh.submit(owner, resume)
        after = await fresh.drain(owner, s.run_id)
        await fresh.submit(owner, resume)
        assert not after.review_required and not after.review_append_ids
        assert (
            after.status == "waiting"
            and [a.applied_step_id for a in after.appends] == [after.steps[0].step_id] * 3
        )
        assert [x["changes"] for x in writer.calls] == [
            ["内容-phone-1", "内容-desktop", "内容-phone-2"]
        ]
        events = fresh.control.events(owner, s.run_id, after_seq=0)
        assert [e.kind for e in events].count("authorization_revoked") == 1
        assert [e.reviewed_appends for e in events if e.kind == "resume"] == [
            frozen.review_append_ids
        ]
    finally:
        await fresh.shutdown()


async def test_revoked_resume_cannot_be_replayed_by_repaired_or_another_phone(db):
    org, s = setup(db)
    owner = org.principal(1)
    org.control.submit(owner, command(s, "pause"))
    paused = org.control.snapshot(owner, s.run_id)
    org.control.submit(org.principal(1, "lost"), command(paused, "resume"))
    writer = Writer()
    fresh = Organization(db, executor=writer, device_check=lambda d, *_: d != "lost")
    await fresh.startup()
    try:
        frozen = await fresh.drain(owner, s.run_id)
        assert (
            frozen.status == "stopped" and frozen.review_required and not frozen.review_append_ids
        )
        assert not writer.calls
        with pytest.raises(ControlError, match="forbidden"):
            await fresh.submit(fresh.principal(1, "other"), command(frozen, "resume"))
        await fresh.submit(owner, command(frozen, "resume"))
        assert (await fresh.drain(owner, s.run_id)).status == "waiting" and len(writer.calls) == 1
    finally:
        await fresh.shutdown()


@pytest.mark.parametrize("removed", ["device", "member"])
async def test_revoked_rule_selection_is_checked_even_for_a_different_node(db, removed):
    org, s = setup(db, decision="选择", decider_id=2)
    owner = org.principal(1)
    ticket = org.control.request(
        owner,
        s.run_id,
        kind="decision",
        summary="选择",
        node_id="rule-selection",
        pending_id=f"{s.run_id}:decision",
        assignee_id=2,
    )
    s = org.control.snapshot(owner, s.run_id)
    org.control.submit(org.principal(2, "lost"), command(s, "confirm_decision"))
    if removed == "member":
        with db.transaction() as c:
            c.execute("DELETE FROM user_group_member WHERE user_id=2")
    writer = Writer()
    fresh = Organization(db, executor=writer, device_check=lambda *_: removed == "member")
    with pytest.raises(ControlError, match="forbidden"):
        fresh.control.start(
            owner,
            s.run_id,
            step_id="draft-0",
            node_id="draft-0",
            action="draft",
            generation=1,
            requirements_version=1,
        )
    await fresh.startup()
    try:
        frozen = await fresh.drain(owner, s.run_id)
        assert frozen.status == "stopped" and frozen.review_required
        assert not frozen.confirmations and not writer.calls
        await fresh.submit(owner, command(frozen, "resume"))
        waiting = await fresh.drain(owner, s.run_id)
        assert waiting.status == "waiting" and not waiting.confirmations and not writer.calls
        assert waiting.pending[0].revision > ticket.revision and not waiting.pending[0].confirmed_at
        assert waiting.pending[0].assignee_id == 2
    finally:
        await fresh.shutdown()


def test_review_ids_cannot_be_injected_into_normal_control(db):
    org, s = setup(db)
    actor = org.principal(1)
    for kind in ("stop", "append"):
        with pytest.raises(ControlError, match="invalid"):
            org.control.submit(
                actor,
                command(
                    s, kind, text="x" if kind == "append" else "", reviewed_appends=["unrelated"]
                ),
            )
    org.control.submit(actor, command(s, "stop"))
    stopped = org.control.snapshot(actor, s.run_id)
    with pytest.raises(ControlError, match="invalid"):
        org.control.submit(actor, command(stopped, "resume", reviewed_appends=["unrelated"]))


async def test_real_rule_requires_fresh_decider_after_desktop_resume(db):
    from octop.infra.bot_groups.ai_team_domain.threads import promote_my_ai_rule

    promote_my_ai_rule(
        db,
        caller_user_id=2,
        project_id="customer-a",
        title="积分兑换必须防止重复扣减",
        statement="按订单号去重",
    )
    writer = Writer()
    org = Organization(db, executor=writer, device_check=lambda *_: True)
    actor = org.principal(1)
    s = await org.create(
        1,
        NewGoal(
            command_id="start-rule",
            intent=Intent(goal="规则审核", decision="按订单号去重"),
            project_id="customer-a",
            decider_id=2,
        ),
    )
    s = await org.drain(actor, s.run_id)
    assert s.pending[0].node_id == "rule-selection" and not writer.calls
    old = command(s, "confirm_decision", key="old-decision")
    # Commit the phone command but exit before the scheduler receives its wakeup.
    org._apply(org.principal(2, "lost"), old)
    fresh = Organization(db, executor=writer, device_check=lambda *_: False)
    await fresh.startup()
    try:
        frozen = await fresh.drain(actor, s.run_id)
        assert frozen.review_required and frozen.status == "stopped" and not frozen.confirmations
        with db.connect() as conn:
            row = conn.execute(
                "SELECT confirmed_by,superseded_at FROM organization_decisions WHERE group_id=?",
                (s.target_id,),
            ).fetchone()
            assert row["confirmed_by"] == 2 and row["superseded_at"]
        await fresh.submit(actor, command(frozen, "resume"))
        waiting = await fresh.drain(actor, s.run_id)
        assert not writer.calls and waiting.status == "waiting"
        with pytest.raises(ControlError):
            await fresh.submit(actor, command(waiting, "confirm_decision"))
        with pytest.raises(ControlError):
            await fresh.submit(fresh.principal(2), old)
        await fresh.submit(fresh.principal(2), command(waiting, "confirm_decision"))
        after = await fresh.drain(actor, s.run_id)
        assert after.status == "waiting" and after.pending[0].kind == "delivery"
        assert len(writer.calls) == 1 and writer.calls[0]["rules"][0]["statement"] == "按订单号去重"
    finally:
        await fresh.shutdown()


async def test_second_phone_revoked_during_desktop_review_requires_new_snapshot(db):
    org, s = setup(db)
    owner = org.principal(1)
    for key in ["first", "second"]:
        org.control.submit(org.principal(1, key), command(s, "append", key=key, text=key))
        s = org.control.snapshot(owner, s.run_id)
    valid = {"second"}
    writer = Writer()
    fresh = Organization(db, executor=writer, device_check=lambda device, *_: device in valid)
    await fresh.startup()
    try:
        first = await fresh.drain(owner, s.run_id)
        assert first.review_append_ids == ["first"]
        valid.clear()
        stale = command(first, "resume", reviewed_appends=first.review_append_ids)
        with pytest.raises(ControlError, match="stale"):
            await fresh.submit(owner, stale)
        assert not fresh._recovery.scan()
        both = await fresh.drain(owner, s.run_id)
        assert both.review_append_ids == ["first", "second"] and both.generation > first.generation
        assert not writer.calls
        await fresh.submit(owner, command(both, "resume", reviewed_appends=both.review_append_ids))
        assert (await fresh.drain(owner, s.run_id)).status == "waiting"
        assert writer.calls[0]["changes"] == ["first", "second"]
    finally:
        await fresh.shutdown()


async def test_review_of_a_revoked_device_never_adopts_a_rejected_version(db):
    org, initial = setup(db, decision="首版审批", decider_id=2)
    owner, phone = org.principal(1), org.principal(1, "lost")
    await org.submit(phone, command(initial, "append", key="amend", text="补充业务范围"))
    pending = await org.drain(owner, initial.run_id)
    assert pending.pending[0].kind == "decision"
    refusal = command(pending, "confirm_decision").model_copy(update={"kind": "reject"})
    await org.submit(org.principal(2, "lost"), refusal)
    denied = await org.drain(owner, initial.run_id)
    writer = Writer()
    fresh = Organization(db, executor=writer, device_check=lambda *_: False)
    await fresh.startup()
    try:
        frozen = await fresh.drain(owner, initial.run_id)
        assert frozen.review_required and frozen.review_append_ids == ["amend"]
        assert frozen.status == "stopped" and frozen.rejections == denied.rejections
        with pytest.raises(ControlError, match="blocked"):
            await fresh.submit(owner, command(frozen, "resume", reviewed_appends=["amend"]))
        assert not writer.calls
        await fresh.submit(owner, command(frozen, "append", text="修订本次范围"))
        edited = await fresh.drain(owner, initial.run_id)
        assert edited.status == "stopped" and edited.review_required and not edited.rejected
        with pytest.raises(ControlError, match="unconfirmed"):
            await fresh.submit(owner, command(edited, "resume"))
        await fresh.submit(owner, command(edited, "resume", reviewed_appends=["amend"]))
        current = await fresh.drain(owner, initial.run_id)
        assert not writer.calls and current.status == "waiting" and current.pending[0].revision > 1
        assert not current.confirmations and current.rejections == denied.rejections
        await fresh.submit(fresh.principal(2), command(current, "confirm_decision"))
        result = await fresh.drain(owner, initial.run_id)
        assert len(writer.calls) == 1 and result.pending[0].kind == "delivery"
    finally:
        await fresh.shutdown()
