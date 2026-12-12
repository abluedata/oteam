"""Run Oteam's deterministic fixture through the scheduler in the private test directory."""

import asyncio
import hashlib
import json
from contextlib import closing
from pathlib import Path

from octop.infra.organization.goals import NewGoal
from octop.infra.organization.prototype import bundle_for
from octop.infra.organization.runtime import Organization
from octop.infra.run_control import ControlError
from tests.integration.test_prototype_delivery import SAMPLE, Driver, db_fixture
from tests.integration.test_team_control_compat import command, request

PIN = "e108f28d9c6d0a280f30876cec649a6a20c7af5664a2bf2ab9976324064a665b"
FIXTURE = {
    "title": "采购计划",
    "label": "撤回",
    "confirm": "确认撤回本次采购计划？",
    "initial": "审批中",
    "result": "已撤回",
    "denied": "当前状态无法撤回",
    "endpoint": "/plans/withdraw",
}
FILES = {
    "frontend/transition.ts",
    "backend/transition.py",
    "backend/test_transition.py",
}


async def generate(pool):
    if SAMPLE != FIXTURE or not __debug__:
        raise ValueError("Expected fixed procurement sample and enabled assertions")
    org = Organization(pool, executor=Driver())
    owner, decider = org.principal(1), org.principal(2)
    goal = NewGoal.model_validate(
        {
            **request(prototype_first=True, build_contract=True).model_dump(),
            "decider_id": 2,
        }
    )
    initial = await org.create(1, goal)
    snap = await org.drain(owner, initial.run_id)
    for waiting, user, op in [
        ("prototype", decider, "confirm_prototype"),
        ("execution", owner, "authorize_execution"),
        ("delivery", decider, "accept_delivery"),
    ]:
        ticket = snap.pending[0]
        assert ticket.kind == waiting and ticket.assignee_id == user.user_id
        print("pending", waiting, "actor", user.user_id)
        if waiting != "delivery":
            try:
                bundle_for(snap)
            except ControlError:
                print("bundle unavailable before", op)
            else:
                raise AssertionError("premature example release")
        cmd = command(
            snap,
            op,
            pending_id=ticket.pending_id,
            seat_id=ticket.seat_id,
            revision=ticket.revision,
        )
        if waiting == "execution":
            try:
                await org.submit(decider, cmd)
            except ControlError as exc:
                assert exc.code == "forbidden"
                print("wrong authorizer rejected", exc.code)
            else:
                raise AssertionError("wrong authorizer accepted")
        await org.submit(user, cmd)
        snap = await org.drain(owner, initial.run_id)

    assert snap.status == "completed"
    result = bundle_for(snap)
    payload = json.dumps(result.files, ensure_ascii=False, sort_keys=True).encode()
    if (
        result.prototype.model_dump() != FIXTURE
        or set(result.files) != FILES
        or hashlib.sha256(payload).hexdigest() != PIN
        or result.sha256 != PIN
        or result.requirements_version != 1
    ):
        raise ValueError("Example does not match the reviewed template")
    for name, contents in result.files.items():
        with Path(name).open("xb") as file:
            file.write(contents.encode())
    print(
        "bundle",
        result.sha256,
        "requirements_version",
        result.requirements_version,
        snap.status,
    )
    Path("bundle.json").write_text(
        result.model_dump_json(indent=2) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    with closing(db_fixture.__wrapped__(Path("scratch"))) as fixture:
        asyncio.run(generate(next(fixture)))
