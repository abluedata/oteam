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
