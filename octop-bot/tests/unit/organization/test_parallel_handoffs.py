"""Exercise real run control with deliberately overlapping private assignments."""

import asyncio
import json

import pytest
from tests.unit.organization import test_personal_execution as personal

from octop.infra.run_control import Command, ControlError

env = personal.env
personal_chat = personal.personal_chat
REQUEST = {**personal.CASE, "execution": {"collaboration": "team"}}


@pytest.mark.parametrize("failure", [False, True])
def test_synthesis_waits_for_all_and_respects_original_order(personal_chat, failure):
    first = asyncio.Event()
    second = asyncio.Event()
    merged = []

    async def executor(goal, node, prompt, write, cancel):
        if node.node_id == "decompose":
            return personal.SPLIT
        if node.node_id == "draft-0":
            first.set()
            await asyncio.wait_for(second.wait(), 4)
            await asyncio.to_thread(write, "计划")
            return "计划"
        if node.node_id == "draft-1":
            await asyncio.wait_for(first.wait(), 4)
            second.set()
            if failure:
                raise ControlError("model_failed")
            return "风险"
        assert node.node_id == "synthesis"
        merged.append(json.loads(prompt)["previous"])
        return "最终建议"

    personal_chat[1].org.executor = executor
    snap, card = personal.collect(personal_chat, REQUEST)
    assert first.is_set() and second.is_set()
    if failure:
        assert snap.status == "failed" and not card["result_excerpt"] and not merged
        assert card["execution_steps"][2]["error"] == "model_failed"
    else:
        assert snap.status == "completed" and card["result_excerpt"] == "最终建议"
        assert merged == [["计划", "风险"]]


def test_stop_interrupts_both_live_experts_and_never_dispatches_synthesis(personal_chat):
    client, runs, _, users = personal_chat
    actor = runs.org.principal(users["xiaoli"])
    started = asyncio.Event()
    workers = {}
    stopped = set()

    async def executor(goal, node, prompt, write, cancel):
        if node.node_id == "decompose":
            return personal.SPLIT
        assert node.node_id.startswith("draft-")
        workers[node.node_id] = cancel
        cancel.bind(lambda: stopped.add(node.node_id))
        if len(workers) == 2:
            started.set()
        assert await asyncio.to_thread(cancel.wait, 6)
        raise asyncio.CancelledError

    runs.org.executor = executor
    card = client.post(personal.URL, json=REQUEST).json()
    client.portal.call(asyncio.wait_for, started.wait(), 4)
    live = client.get(personal.PERSONAL).json()["items"][0]
    assert [s["status"] for s in live["execution_steps"]] == ["completed", "running", "running"]
    client.portal.call(
        runs.org.submit,
        actor,
        Command(
            command_id="stop-all",
            kind="stop",
            target_type="team_task",
            target_id=card["group_id"],
            run_id=card["run_id"],
            generation=1,
        ),
    )
    snap = client.portal.call(runs.org.drain, actor, card["run_id"])
    assert snap.status == "stopped" and stopped == {"draft-0", "draft-1"}
    assert [s.status for s in snap.steps] == ["completed", "cancelled", "cancelled"]
