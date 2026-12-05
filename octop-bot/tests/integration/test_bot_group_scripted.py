"""Bot group turns against the real harness, with scripted model replies (tests/support/fake_llm)."""

from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import pytest

from octop.infra.server import OctopServer
from tests.support.app import octop_client
from tests.support.auth import auth_header, bootstrap_admin
from tests.support.fake_llm import (
    FakeLLM,
    FakeRequest,
    Reply,
    ToolCall,
    create_fake_bot,
    seed_fake_provider,
)

MODELS = {"Lead": "fake-lead", "Writer": "fake-writer", "Checker": "fake-checker"}


@dataclass
class Room:
    client: httpx.AsyncClient
    server: OctopServer
    auth: dict[str, str]
    llm: FakeLLM
    bots: dict[str, str]
    group_id: str

    async def send(
        self, text: str, *, mention: list[str] = (), request_id: str = "r1"
    ) -> list[dict[str, Any]]:
        response = await self.client.post(
            f"/api/octop-bot/groups/{self.group_id}/messages",
            headers=self.auth,
            json={
                "text": text,
                "mention_ids": [self.bots[name] for name in mention],
                "request_id": request_id,
            },
        )
        response.raise_for_status()
        return list(response.json())

    def speaker(self, message: dict[str, Any]) -> str:
        names = {agent_id: name for name, agent_id in self.bots.items()}
        return names.get(message["agent_id"], "user")


@pytest.fixture
async def room(tmp_octop_home: Path) -> AsyncIterator[Room]:
    """A group (admin Lead, members Writer and Checker) whose Bots answer from ``llm``."""
    async with (
        FakeLLM() as llm,
        octop_client(tmp_octop_home, patch_llm=False) as (client, server),
    ):
        await bootstrap_admin(client, tmp_octop_home)
        auth = await auth_header(client)
        await seed_fake_provider(client, auth, llm, list(MODELS.values()))
        bots = {name: await create_fake_bot(client, auth, name, m) for name, m in MODELS.items()}
        response = await client.post(
            "/api/octop-bot/groups",
            headers=auth,
            json={
                "name": "Studio",
                "admin_id": bots["Lead"],
                "member_ids": [bots["Writer"], bots["Checker"]],
            },
        )
        response.raise_for_status()
        yield Room(client, server, auth, llm, bots, response.json()["group_id"])


async def test_mentioned_members_answer_from_their_own_scripts(room: Room) -> None:
    room.llm.script("fake-writer", Reply("Writer: outline ready."))
    room.llm.script("fake-checker", Reply("Checker: no issues."))

    messages = await room.send("Please both take a look.", mention=["Writer", "Checker"])

    replies = {room.speaker(m): m["text"] for m in messages if m["role"] == "assistant"}
    assert replies == {"Writer": "Writer: outline ready.", "Checker": "Checker: no issues."}
    room.llm.assert_drained()
    assert not room.llm.unscripted
    # The admin was not mentioned, so its model was never called.
    assert not room.llm.requests_for("fake-lead")
    # Each member got the owner's words in its room context.
    for model in ("fake-writer", "fake-checker"):
        prompt = room.llm.requests_for(model)[0].last_input
        context = json.loads(prompt.rsplit("\n\n", 1)[-1])
        assert context["user_request"] == "Please both take a look."


def delegate(member: str, task: str, expect: str = "") -> ToolCall:
    return ToolCall("group_delegate", {"member": member, "task": task, "expect": expect})


async def test_admin_delegates_in_parallel_then_writes_team_summary(room: Room) -> None:
    room.llm.script(
        "fake-lead",
        Reply(
            tool_calls=[delegate("Writer", "Draft the intro."), delegate("Checker", "List risks.")]
        ),
        Reply("Asked Writer and Checker.", match="Handed to"),
        Reply("Summary: intro drafted, two risks.", match="status"),
    )
    room.llm.script("fake-writer", Reply("Intro: hello world.", match="Draft the intro."))
    room.llm.script("fake-checker", Reply("Risks: A, B.", match="List risks."))

    messages = await room.send("We need an intro and a risk list.")

    timeline = [
        (room.speaker(m), m["text"], m["is_wrap_up"]) for m in messages if m["role"] == "assistant"
    ]
    assert timeline[0] == ("Lead", "Asked Writer and Checker.", False)
    assert sorted(timeline[1:3]) == [
        ("Checker", "Risks: A, B.", False),
        ("Writer", "Intro: hello world.", False),
    ]
    assert timeline[3] == ("Lead", "Summary: intro drafted, two risks.", True)
    room.llm.assert_drained()
    assert not room.llm.unscripted
    # Each reply names the hand-off it answers; the lead read both results in one wake-up.
    by_speaker = {room.speaker(m): m for m in messages if m["role"] == "assistant"}
    assert by_speaker["Writer"]["reply_to"] == {
        "from_agent": room.bots["Lead"],
        "task": "Draft the intro.",
    }
    collected = room.llm.requests_for("fake-lead")[-1].last_input
    results = json.loads(collected.rsplit("\n\n", 1)[-1])
    assert {r["member"]: r["status"] for r in results} == {"Writer": "done", "Checker": "done"}
    calls = await room.client.get(f"/api/octop-bot/groups/{room.group_id}/calls", headers=room.auth)
    assert {c["status"] for c in calls.json()} == {"done"}


async def test_mentions_in_replies_no_longer_dispatch(room: Room) -> None:
    room.llm.script("fake-lead", Reply("Thanks @Writer, I'll take it from here."))

    messages = await room.send("Quick question.")

    assert [room.speaker(m) for m in messages if m["role"] == "assistant"] == ["Lead"]
    assert not room.llm.requests_for("fake-writer")
    assert not room.llm.unscripted


async def test_hop_limit_pauses_and_continue_resumes(room: Room) -> None:
    patch = await room.client.patch(
        f"/api/octop-bot/groups/{room.group_id}", headers=room.auth, json={"max_hops": 2}
    )
    patch.raise_for_status()
    assert patch.json()["max_hops"] == 2
    room.llm.script(
        "fake-lead",
        Reply(
            tool_calls=[delegate("Writer", "Draft the intro."), delegate("Checker", "List risks.")]
        ),
        Reply("On it.", match="Handed to"),
        Reply("Summary after continuing.", match="status"),
    )
    room.llm.script("fake-writer", Reply("Intro: hello world."))
    room.llm.script("fake-checker", Reply("Risks: A, B."))

    paused = await room.send("Intro and risks, please.")

    events = [m for m in paused if m["role"] == "event"]
    assert [e["event"] for e in events] == ["limit"]
    assert "2" in events[0]["text"]
    # Both members used the two turns; reading their results waits for Continue.
    assert len([m for m in paused if m["role"] == "assistant"]) == 3

    resumed = await room.client.post(
        f"/api/octop-bot/groups/{room.group_id}/continue", headers=room.auth
    )
    resumed.raise_for_status()
    after = resumed.json()
    assert [m["event"] for m in after if m["role"] == "event"] == ["limit", "continued"]
    assert after[-1]["is_wrap_up"] and after[-1]["text"] == "Summary after continuing."
    room.llm.assert_drained()
    assert not room.llm.unscripted
    again = await room.client.post(
        f"/api/octop-bot/groups/{room.group_id}/continue", headers=room.auth
    )
    assert again.status_code == 400


async def test_member_tool_call_writes_to_the_shared_group_folder(room: Room) -> None:
    room.llm.script(
        "fake-writer",
        Reply(
            tool_calls=[ToolCall("write_file", {"file_path": "/notes.md", "content": "# Notes\n"})]
        ),
        Reply("Saved notes.md.", match="notes.md"),
    )

    messages = await room.send("Write the notes file.", mention=["Writer"])

    assert [m["text"] for m in messages if m["role"] == "assistant"] == ["Saved notes.md."]
    room.llm.assert_drained()
    assert not room.llm.unscripted
    # The second request carried the tool result back to the model.
    follow_up = room.llm.requests_for("fake-writer")[1]
    assert follow_up.messages[-1]["role"] == "tool"
    files = await room.client.get(f"/api/octop-bot/groups/{room.group_id}/files", headers=room.auth)
    files.raise_for_status()
    assert "notes.md" in {item["name"] for item in files.json()}


PLAN = {
    "title": "Notes",
    "criteria": "notes.md has an Intro and a Risks section.",
    "stages": [
        {
            "id": "write",
            "title": "Write the notes",
            "tasks": [
                {
                    "id": "notes",
                    "assignee": "Writer",
                    "task": "Write notes.md with an Intro and a Risks section.",
                    "deliverables": [
                        {
                            "id": "file",
                            "path": "notes.md",
                            "kind": "md",
                            "sections": ["Intro", "Risks"],
                        }
                    ],
                    "checks": [
                        {"id": "exists", "kind": "exists", "deliverable": "file"},
                        {"id": "sections", "kind": "sections", "deliverable": "file"},
                    ],
                }
            ],
        }
    ],
}


def write_notes(content: str) -> Callable[[FakeRequest], Reply]:
    """Write notes.md into the Goal folder named in the member's assignment."""

    def reply(request: FakeRequest) -> Reply:
        folder = re.search(r"(/goal/[0-9A-Za-z]+)/notes\.md", request.last_input)
        assert folder, request.last_input
        return Reply(
            tool_calls=[
                ToolCall("write_file", {"file_path": f"{folder[1]}/notes.md", "content": content})
            ]
        )

    return reply


async def test_goal_checks_deliveries_sends_back_fixes_and_completes(room: Room) -> None:
    room.llm.script(
        "fake-lead",
        Reply(tool_calls=[ToolCall("group_goal", {"action": "propose", "plan": PLAN})]),
        Reply("Plan saved; please start it.", match="Saved as a draft"),
    )
    await room.send("Plan the notes.")
    goal_url = f"/api/octop-bot/groups/{room.group_id}/goal"
    draft = (await room.client.get(goal_url, headers=room.auth)).json()
    assert draft["status"] == "draft"
    assert draft["stages"][0]["tasks"][0]["assignee_id"] == room.bots["Writer"]

    room.llm.script(
        "fake-writer",
        write_notes("# Intro\nHello.\n"),
        Reply("Wrote notes.md.", match="notes.md"),
        write_notes("# Intro\nHello.\n\n# Risks\nNone.\n"),
        Reply("Added the Risks section.", match="notes.md"),
    )
    room.llm.script(
        "fake-lead",
        Reply(
            tool_calls=[
                ToolCall("group_goal", {"action": "accept_stage", "evidence": "Read notes.md"})
            ]
        ),
        Reply("Stage accepted.", match="saved"),
        Reply(
            tool_calls=[ToolCall("group_goal", {"action": "complete", "summary": "Notes done."})]
        ),
        Reply("All done.", match="saved"),
    )
    started = await room.client.put(goal_url, headers=room.auth, json={**draft, "status": "active"})
    started.raise_for_status()

    goal = (await room.client.get(goal_url, headers=room.auth)).json()
    task = goal["stages"][0]["tasks"][0]
    assert (goal["status"], goal["summary"]) == ("done", "Notes done.")
    assert (task["status"], task["fix_rounds"], task["failures"]) == ("passed", 1, [])
    assert all(result["passed"] for result in task["results"])
    # The fix assignment named the failed check.
    fix_prompt = room.llm.requests_for("fake-writer")[2].last_input
    assert "Risks" in fix_prompt
    timeline = (
        await room.client.get(f"/api/octop-bot/groups/{room.group_id}/messages", headers=room.auth)
    ).json()
    deliveries = [m for m in timeline if m["agent_id"] == room.bots["Writer"]]
    assert [(m["text"], m["stage_number"]) for m in deliveries] == [
        ("Wrote notes.md.", 1),
        ("Added the Risks section.", 1),
    ]
    files = await room.client.get(
        f"/api/octop-bot/groups/{room.group_id}/files",
        headers=room.auth,
        params={"path": f"goal/{goal['goal_id']}"},
    )
    assert [f["name"] for f in files.json()] == ["notes.md"]
    room.llm.assert_drained()
    assert not room.llm.unscripted


async def test_goal_revision_endpoint_gates_resuming(room: Room) -> None:
    from octop.infra.bot_groups.goal import Goal, GoalRevision

    goal_url = f"/api/octop-bot/groups/{room.group_id}/goal"
    missing = await room.client.post(
        goal_url + "/revision", headers=room.auth, json={"accept": False}
    )
    assert missing.status_code == 404
    goal = Goal.model_validate(
        {
            "title": "G",
            "criteria": "c",
            "status": "paused",
            "stages": [{"title": "One", "assignee_id": room.bots["Writer"]}],
        }
    )
    goal.revision = GoalRevision(reason="Split it", stages=goal.stages)
    room.server.services.repos.bot_group_repo.set_goal(
        room.group_id,
        room.server.services.agent_repo.get(room.bots["Lead"]).user_id,
        goal.model_dump_json(),
        None,
    )
    blocked = await room.client.put(
        goal_url, headers=room.auth, json={**goal.model_dump(mode="json"), "status": "active"}
    )
    assert blocked.status_code == 409
    decided = await room.client.post(
        goal_url + "/revision", headers=room.auth, json={"accept": False}
    )
    decided.raise_for_status()
    assert (decided.json()["status"], decided.json()["revision"]) == ("paused", None)
