"""Restart and two-connection races for computer-owned control. Never calls a live model."""

from __future__ import annotations

import json
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.run_control import Command, ControlError, Pending, Principal, RunControl

DESK = Principal(user_id=1, computer_id="home")
PHONE = Principal(user_id=1, computer_id="home", device_id="mobile")
COLLEAGUE = Principal(user_id=2, computer_id="home")
TARGET = {"target_type": "team_task", "target_id": "T1", "run_id": "R3"}


def allowed(actor, target_type, target_id, action):
    return actor.user_id in (1, 2) and target_id == "T1"


@pytest.fixture
def pair(tmp_path):
    a = SqlitePool(tmp_path / "control.db")
    b = SqlitePool(a.path)
    run_migrations(a)
    try:
        yield RunControl(a, allowed), RunControl(b, allowed)
    finally:
        a.close()
        b.close()


def cmd(kind, key, generation=1, **fields):
    return Command(**TARGET, command_id=key, kind=kind, generation=generation, **fields)


def start(service, step="write", gen=1, version=1, **fields):
    return service.start(
        DESK,
        "R3",
        step_id=step,
        node_id=step,
        generation=gen,
        requirements_version=version,
        **fields,
    )


def test_j01_lost_receipt_reconnect_duplicate_and_expired_approval(pair):
    desktop, mobile = pair
    case = json.loads((Path(__file__).parents[1] / "fixtures/oteam_control_v1.json").read_text())
    desktop.create(DESK, **TARGET)
    desktop.submit(DESK, cmd("append", "A", text="check"))
    for i in range(3):
        desktop.submit(DESK, cmd("pause", f"pause{i}", 1 + 2 * i))
        desktop.submit(DESK, cmd("resume", f"resume{i}", 2 + 2 * i, requirements_version=2))
    start(desktop, "read", 7, 2)
    for _ in range(29):
        desktop.write(DESK, "R3", step_id="read", message_id="M", speaker_id="reader", delta="读")
    desktop.finish(DESK, "R3", "read")
    desktop.request(DESK, "R3", kind="prototype", summary="P1", assignee_id=1, pending_id="P1")
    snap = mobile.snapshot(PHONE, "R3")
    assert snap.model_dump(include=set(case["initial"])) == case["initial"]
    receipts = []
    for row in case["inputs"]:
        actor, client = (PHONE, mobile) if row["source"] == "phone" else (DESK, desktop)
        fields = {k: v for k, v in row.items() if k not in {"source", "drop_receipt"}}
        if row["kind"] == "lookup":
            receipts.append(client.lookup(actor, row["command_id"]))
        elif row["kind"] == "confirm_prototype":
            with pytest.raises(ControlError):
                client.submit(actor, Command(**TARGET, **fields))
        else:
            receipt = client.submit(actor, Command(**TARGET, **fields))
            if not row["drop_receipt"]:
                receipts.append(receipt)
    assert receipts[0] == receipts[1]
    final = mobile.snapshot(PHONE, "R3")
    with pytest.raises(ControlError):
        start(desktop, gen=7, version=2)
    assert final.status == "stopped"
    assert {
        "accepted_stop_count": sum(
            e.kind == "stop" for e in desktop.events(DESK, "R3", after_seq=40)
        ),
        "generation": final.generation,
        "write_starts": sum(s.step_id == "write" for s in final.steps),
        "prototype_released": bool(final.confirmations),
        "resolved_run": receipts[0].run_id,
    } == case["expected"]


@pytest.mark.parametrize("stop_first", [True, False])
def test_j02_stop_vs_append_keeps_text_and_no_replay(pair, stop_first):
    desktop, mobile = pair
    desktop.create(DESK, **TARGET)
    start(desktop, "read")
    sequence = [
        (mobile, PHONE, cmd("stop", "S", requirements_version=1)),
        (desktop, DESK, cmd("append", "A", text="仅查看")),
    ]
    for service, actor, command in sequence if stop_first else reversed(sequence):
        service.submit(actor, command)
    assert desktop.snapshot(DESK, "R3").status == "stopping"
    with pytest.raises(ControlError):
        start(desktop)
    with pytest.raises(ControlError):
        desktop.submit(DESK, cmd("resume", "early", 2, requirements_version=2))
    stopped = desktop.finish(DESK, "R3", "read")
    assert stopped.status == "stopped" and stopped.appends[0].text == "仅查看"
    with pytest.raises(ControlError):
        desktop.submit(DESK, cmd("resume", "old", 2, requirements_version=1))
    desktop.submit(DESK, cmd("resume", "ok", 2, requirements_version=2))
    with pytest.raises(ControlError):
        start(desktop, "read", 3, 2)
    with pytest.raises(ControlError):
        start(desktop, "write", 3, 1)
    start(desktop, "review", 3, 2)
    assert mobile.snapshot(PHONE, "R3").appends[0].applied_step_id == "review"


def test_j03_approval_is_not_authorization_or_consultation(pair, tmp_path):
    desktop, mobile = pair
    desktop.create(DESK, **TARGET, pending=Pending(pending_id="P", summary="v1", assignee_id=1))
    desktop.submit(COLLEAGUE, cmd("reply", "question", text="可行"))
    assert desktop.snapshot(DESK, "R3").status == "waiting"
    desktop.submit(DESK, cmd("append", "A", text="v2"))
    with pytest.raises(ControlError):
        desktop.submit(
            DESK, cmd("confirm_prototype", "old", pending_id="P", revision=1, seat_id="owner")
        )
    wait = mobile.snapshot(PHONE, "R3").pending[0]
    assert wait.revision == 2
    fields = {"pending_id": "P", "revision": 2, "seat_id": "owner"}
    with pytest.raises(ControlError):
        mobile.submit(COLLEAGUE, cmd("confirm_prototype", "no", **fields))
    ready = threading.Barrier(2)

    def writer(pair):
        service, actor = pair
        ready.wait(timeout=5)
        try:
            service.submit(actor, cmd("confirm_prototype", actor.device_id or "desktop", **fields))
            start(service, version=2, action="write")
        except ControlError:
            return False
        with (tmp_path / "count").open("a") as count:
            count.write("1")
        return True

    with ThreadPoolExecutor(max_workers=2) as workers:
        assert sum(workers.map(writer, [(desktop, DESK), (mobile, PHONE)])) == 1
    assert (tmp_path / "count").read_text() == "1"
    assert len(desktop.snapshot(DESK, "R3").confirmations) == 1


def test_j04_uncertain_external_operation_needs_evidence_after_restart(pair):
    desktop, mobile = pair
    desktop.create(DESK, **TARGET)
    start(desktop, "read")
    desktop.finish(DESK, "R3", "read")
    start(desktop, operation_id="external")
    mobile.submit(PHONE, cmd("stop", "S"))
    restarted = mobile.recover(DESK, "R3")
    assert restarted.status == "stop_unconfirmed"
    late = desktop.finish(DESK, "R3", "write", evidence="late")
    assert late.status == "stop_unconfirmed" and late.steps[-1].evidence == "late"
    with pytest.raises(ControlError):
        desktop.submit(DESK, cmd("resume", "early", 2, requirements_version=1))
    mobile.reconcile(DESK, "R3", "write", outcome="completed", evidence="external receipt")
    mobile.submit(DESK, cmd("resume", "R", 2, requirements_version=1))
    for name in ("write", "child"):
        with pytest.raises(ControlError):
            start(mobile, name, 3, 1, operation_id="external")


@pytest.mark.parametrize("target", ["thread", "group", "team_task"])
def test_j07_prepared_dispatch_cannot_cross_stop(pair, target):
    desktop, mobile = pair
    target_info = {**TARGET, "target_type": target}
    desktop.create(DESK, **target_info)
    claim = desktop.claim(
        DESK, "R3", step_id="next", node_id="next", generation=1, requirements_version=1
    )
    mobile.submit(PHONE, Command(**target_info, kind="stop", generation=1, command_id="S"))
    with pytest.raises(ControlError):
        start(desktop, "next", claim_id=claim.claim_id)
    assert mobile.snapshot(PHONE, "R3").status == "stopped"


def test_receipt_bound_to_device_target_and_content(pair):
    desktop, mobile = pair
    desktop.create(DESK, **TARGET)
    command = cmd("append", "A", text="一")
    receipt = mobile.submit(PHONE, command)
    assert mobile.submit(PHONE, command) == receipt
    assert mobile.lookup(PHONE, "A") == receipt
    assert mobile.lookup(COLLEAGUE, "A") is None
    for actor, fields in ((DESK, {}), (PHONE, {"text": "二"}), (PHONE, {"target_id": "T2"})):
        with pytest.raises(ControlError):
            mobile.submit(actor, command.model_copy(update=fields))
    with pytest.raises(ControlError):
        desktop.lookup(DESK, "A")


def test_event_cursor_and_messages_are_consistent(pair):
    desktop, mobile = pair
    desktop.create(DESK, **TARGET)
    start(desktop)
    old = mobile.snapshot(PHONE, "R3")
    for actor, text in [("planner", "您好"), ("checker", "通过"), ("planner", "！")]:
        desktop.write(DESK, "R3", step_id="write", message_id="M", speaker_id=actor, delta=text)
    updates = mobile.events(PHONE, "R3", after_seq=old.through_seq)
    assert [e.offset for e in updates] == [0, 0, 6]
    assert [e.seq for e in updates] == [3, 4, 5]
    snap = mobile.snapshot(PHONE, "R3")
    assert [m.text for m in snap.messages] == ["您好！", "通过"]
    assert mobile.events(PHONE, "R3", after_seq=snap.through_seq) == []
    with pytest.raises(ControlError, match="snapshot_required"):
        mobile.events(PHONE, "R3", after_seq=snap.through_seq, epoch=snap.epoch + 1)


def test_invalidation_is_atomic_and_reusing_pending_id_does_not_reuse_revision(pair):
    desktop, mobile = pair
    pending = Pending(pending_id="P", summary="old", assignee_id=1)
    desktop.create(DESK, **TARGET, pending=pending)
    fields = {"pending_id": "P", "revision": 1, "seat_id": "owner"}
    mobile.submit(PHONE, cmd("confirm_prototype", "approved", **fields))
    append = cmd("append", "amend", text="redraft")
    with pytest.raises(ControlError, match="stale"), desktop.pool.transaction() as conn:
        desktop.submit(DESK, append, conn=conn)
        desktop.invalidate(DESK, "R3", generation=1, requirements_version=1, conn=conn)
    assert desktop.lookup(DESK, "amend") is None
    assert len(mobile.snapshot(PHONE, "R3").confirmations) == 1
    with desktop.pool.transaction() as conn:
        desktop.submit(DESK, append, conn=conn)
        new = desktop.invalidate(DESK, "R3", generation=1, requirements_version=2, conn=conn)
    assert not new.pending and not new.confirmations and new.status == "accepted"
    ticket = desktop.request(
        DESK, "R3", kind="prototype", summary="new", pending_id="P", assignee_id=1
    )
    assert ticket.revision > 1
    with pytest.raises(ControlError, match="stale"):
        mobile.submit(PHONE, cmd("confirm_prototype", "stale", **fields))
    desktop.submit(DESK, cmd("stop", "S"))
    frozen = desktop.invalidate(DESK, "R3", generation=2, requirements_version=2)
    assert frozen.status == "stopped" and not frozen.pending


def test_read_and_execution_authority_are_live_and_separate(pair):
    desktop, mobile = pair
    desktop.create(DESK, **TARGET, pending=Pending(pending_id="P", summary="v1", assignee_id=1))
    mobile.submit(
        PHONE, cmd("confirm_prototype", "approved", pending_id="P", revision=1, seat_id="owner")
    )
    restricted = RunControl(desktop.pool, lambda a, t, i, action: action != "write" and a != PHONE)
    for fn in (
        lambda: restricted.snapshot(PHONE, "R3"),
        lambda: restricted.lookup(PHONE, "approved"),
        lambda: restricted.events(PHONE, "R3", after_seq=0),
        lambda: start(restricted),
        lambda: start(restricted, action="write"),
    ):
        with pytest.raises(ControlError, match="forbidden"):
            fn()
    assert not desktop.snapshot(DESK, "R3").steps
    desktop.submit(DESK, cmd("stop", "S"))
    desktop.submit(DESK, cmd("resume", "R", 2, requirements_version=1))
    ticket = desktop.snapshot(DESK, "R3").pending[0]
    assert ticket.revision == 2 and not ticket.confirmed_at
    desktop.submit(
        DESK, cmd("confirm_prototype", "approved2", 3, pending_id="P", revision=2, seat_id="owner")
    )
    with pytest.raises(ControlError, match="forbidden"):
        start(restricted, gen=3, action="write")


def test_unstarted_claim_revoked_by_append_replanned_once(pair):
    desktop, mobile = pair
    desktop.create(DESK, **TARGET)
    options = {"step_id": "next", "node_id": "next", "generation": 1, "requirements_version": 1}
    claim = desktop.claim(DESK, "R3", **options)
    with pytest.raises(ControlError):
        mobile.claim(DESK, "R3", **options)
    mobile.submit(PHONE, cmd("append", "A", text="change"))
    with pytest.raises(ControlError):
        desktop.start(DESK, "R3", claim_id=claim.claim_id, **options)
    options["requirements_version"] = 2
    fresh = desktop.claim(DESK, "R3", **options)
    desktop.start(DESK, "R3", claim_id=fresh.claim_id, **options)
    with pytest.raises(ControlError):
        desktop.start(DESK, "R3", claim_id=fresh.claim_id, **options)
    desktop.finish(DESK, "R3", "next")
    done = desktop.complete(DESK, "R3", generation=1)
    assert done.status == "completed" and done.appends[0].applied_step_id == "next"


def test_acceptance_device_must_still_be_valid_at_finalization(pair):
    desktop, mobile = pair
    desktop.create(
        DESK,
        **TARGET,
        pending=Pending(kind="delivery", pending_id="P", summary="draft", assignee_id=1),
    )
    mobile.submit(PHONE, cmd("accept_delivery", "ok", pending_id="P", revision=1, seat_id="owner"))
    restricted = RunControl(desktop.pool, lambda actor, *_: actor != PHONE)
    with pytest.raises(ControlError, match="forbidden"):
        restricted.complete(DESK, "R3", generation=1)
    assert desktop.snapshot(DESK, "R3").status != "completed"


def test_material_read_resume_fresh_approval_and_one_real_write(pair, tmp_path):
    desktop, mobile = pair
    material = tmp_path / "input"
    counter = tmp_path / "starts"
    material.write_text("原型", encoding="utf8")
    desktop.create(DESK, **TARGET)
    start(desktop, "read")
    text = material.read_text(encoding="utf8")
    desktop.write(DESK, "R3", step_id="read", message_id="M", speaker_id="reader", delta=text)
    desktop.finish(DESK, "R3", "read")
    item = desktop.request(DESK, "R3", kind="prototype", summary=text, assignee_id=1)
    mobile.submit(PHONE, cmd("stop", "S"))
    desktop.submit(DESK, cmd("resume", "R", 2, requirements_version=1))
    with pytest.raises(ControlError):
        desktop.submit(
            DESK,
            cmd(
                "confirm_prototype",
                "v1",
                3,
                pending_id=item.pending_id,
                revision=1,
                seat_id="owner",
            ),
        )
    with pytest.raises(ControlError):
        start(desktop, gen=3, action="write")
    assert not counter.exists()
    confirm = cmd(
        "confirm_prototype", "v2", 3, pending_id=item.pending_id, revision=2, seat_id="owner"
    )
    for i in range(2):
        mobile.submit(PHONE, confirm)
        try:
            start(desktop, gen=3, action="write")
        except ControlError as exc:
            assert i == 1 and exc.code == "conflict"
        else:
            with counter.open("a") as out:
                out.write("1")
            desktop.finish(DESK, "R3", "write")
    assert counter.read_text() == "1"
    trace = desktop.events(DESK, "R3", after_seq=0)
    assert [
        (event.seq, event.kind, event.step_id)
        for event in trace
        if event.kind in ("started", "stop", "resume")
    ] == [(2, "started", "read"), (6, "stop", ""), (7, "resume", ""), (9, "started", "write")]


def test_designated_seat_needs_current_authority_at_launch(pair):
    desktop, _ = pair
    desktop.create(
        DESK, **TARGET, pending=Pending(pending_id="P", summary="approval", assignee_id=2)
    )
    desktop.submit(
        COLLEAGUE, cmd("confirm_prototype", "approved", pending_id="P", revision=1, seat_id="owner")
    )
    restricted = RunControl(desktop.pool, lambda actor, *_: actor != COLLEAGUE)
    with pytest.raises(ControlError, match="forbidden"):
        start(restricted)


def test_reject_is_seat_bound_versioned_and_not_an_authorization(pair):
    desktop, mobile = pair
    desktop.create(DESK, **TARGET)
    info = {
        "kind": "execution",
        "pending_id": "E",
        "summary": "write",
        "seat_id": "ops",
        "assignee_id": 1,
    }
    desktop.request(DESK, "R3", **info, expires_at=1)
    fields = {"requirements_version": 1, "pending_id": "E", "seat_id": "ops", "revision": 1}
    with pytest.raises(ControlError, match="stale"):
        mobile.submit(PHONE, cmd("reject", "expired", **fields))
    desktop.request(DESK, "R3", **info)
    fields["revision"] = 2
    for invalid in [
        {"revision": 1},
        {"seat_id": "wrong"},
        {"requirements_version": None},
        {"requirements_version": 2},
        {"generation": 2},
        {"pending_id": "other"},
    ]:
        with pytest.raises(ControlError):
            mobile.submit(PHONE, cmd("reject", "invalid", **(fields | invalid)))
    reject = cmd("reject", "no", **fields)
    with pytest.raises(ControlError, match="forbidden"):
        mobile.submit(COLLEAGUE, reject)
    denied = RunControl(mobile.pool, lambda *args: args[-1] != "authorize_execution")
    with pytest.raises(ControlError, match="forbidden"):
        denied.submit(PHONE, reject)
    assert not desktop.lookup(PHONE, "no")
    receipt = mobile.submit(PHONE, reject)
    assert receipt.status == "waiting" and desktop.submit(PHONE, reject) == receipt
    with pytest.raises(ControlError, match="forbidden"):
        desktop.submit(DESK, reject)
    with pytest.raises(ControlError, match="conflict"):
        mobile.submit(PHONE, cmd("authorize_execution", "no", **fields))
    snap = desktop.snapshot(DESK, "R3")
    assert not snap.pending and not snap.confirmations
    (refusal,) = snap.rejections
    assert refusal.rejected_at and refusal.assignee_id == 1 and not refusal.confirmed_at
    assert refusal.revision == 2 and refusal.pending_id == "E" and refusal.seat_id == "ops"
    with pytest.raises(ControlError):
        desktop.submit(DESK, cmd("authorize_execution", "late", **fields))
    with pytest.raises(ControlError, match="blocked"):
        start(desktop)
    with pytest.raises(ControlError, match="blocked"):
        desktop.complete(DESK, "R3", generation=1)
    with pytest.raises(ControlError):
        desktop.request(DESK, "R3", **info)
    desktop.submit(DESK, cmd("stop", "stop"))
    with pytest.raises(ControlError):
        desktop.submit(DESK, cmd("resume", "unsafe", 2, requirements_version=1))
    desktop.submit(DESK, cmd("append", "change", 2, text="revised scope"))
    desktop.submit(DESK, cmd("resume", "ok", 2, requirements_version=2))
    renewed = desktop.snapshot(DESK, "R3")
    assert renewed.status == "waiting" and renewed.rejections == [refusal]
    assert renewed.pending[0].revision > 2 and renewed.pending[0].requirements_version == 2
    with pytest.raises(ControlError, match="blocked"):
        start(desktop, gen=3, version=2)


def test_phone_rejection_and_desktop_confirmation_have_one_winner(pair):
    desktop, mobile = pair
    desktop.create(DESK, **TARGET, pending=Pending(pending_id="P", summary="v1", assignee_id=1))
    fields = {"requirements_version": 1, "pending_id": "P", "seat_id": "owner", "revision": 1}
    barrier = threading.Barrier(2)

    def submit(service, actor, kind):
        barrier.wait(timeout=5)
        try:
            return service.submit(actor, cmd(kind, kind, **fields)).kind
        except ControlError as e:
            assert e.code in ("stale", "blocked")
            return None

    with ThreadPoolExecutor(2) as pool:
        approval = pool.submit(submit, desktop, DESK, "confirm_prototype")
        refusal = pool.submit(submit, mobile, PHONE, "reject")
    (winner,) = [r for r in (approval.result(), refusal.result()) if r]
    after = desktop.snapshot(DESK, "R3")
    assert len(after.rejections) + len(after.confirmations) == 1
    assert bool(after.rejections) == (winner == "reject")
    assert [e.kind for e in desktop.events(DESK, "R3", after_seq=1)] == [winner]
