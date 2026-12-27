"""Handoff model selection is scoped to the next request at the same recipient."""

import asyncio

from octop.infra.agents.settings.execution_engine import (
    get_execution_engine,
    save_external_agent_catalog,
    set_external_execution_engine,
)
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.run_control.contracts import ExecutionBinding
from tests.integration import test_private_matching_handoff as m
from tests.integration import test_private_panel_continuation as panel

private_match = m.private_match
CHOICE = {"model": "alternate", "effort": "high"}


async def start(private_match, monkeypatch):
    _, _, manager, _, owner, tid, _ = private_match
    tasks = manager.personal_tasks
    repo = SettingsRepo(tasks.db)
    calls = m.install_text_adapter(monkeypatch, {m.REQUEST: m.REPORT, "more": "reply"})
    await m.confirmed_text_handoff(private_match)
    [parent] = tasks.personal_progress(owner, tid)
    return tasks, repo, calls, panel.request(parent, "more")


async def test_saving_same_effective_engine_preserves_all_receipts(private_match, monkeypatch):
    client, auth, _, _, owner, _, _ = private_match
    tasks, repo, calls, body = await start(private_match, monkeypatch)
    before = get_execution_engine(repo)
    res = await client.put(
        "/api/execution-engine",
        headers=auth,
        json={
            "kind": "external_agent",
            "runner": "antigravity",
            "model": before.model,
            "thought_level": before.thought_level,
            "verify_account": False,
        },
    )
    assert res.status_code == 200
    assert get_execution_engine(repo) == before
    result = await client.post(panel.URL, headers=auth, json=body)
    assert result.status_code == 200, result.text
    org = tasks.runs.org
    assert (await org.drain(org.principal(owner), result.json()["run_id"])).status == "completed"
    assert len(calls) == 2


async def test_global_change_demands_confirmation_not_deletion(private_match, monkeypatch):
    client, auth, *_ = private_match
    _, repo, calls, body = await start(private_match, monkeypatch)
    set_external_execution_engine(repo, "antigravity", model="different")
    res = await client.post(panel.URL, headers=auth, json=body)
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "PRIVATE_TASK_CONFIRMATION_REQUIRED"
    assert res.json()["error"]["details"]["reason"] == "confirmation_required"
    assert len(calls) == 1


async def test_one_turn_choice_is_bound_to_request_not_other_rounds(private_match, monkeypatch):
    client, auth, _, _, owner, tid, expert = private_match
    tasks, repo, _, body = await start(private_match, monkeypatch)
    before = get_execution_engine(repo)
    save_external_agent_catalog(
        repo,
        "antigravity",
        {"available_models": ["alternate"], "thought_level_options": [{"id": "high"}]},
    )
    selections = []

    async def run(db, runner, prompt, simple, assignment, cancel):
        choice = cancel.round_model
        selections.append(choice.model_dump() if choice else None)
        cancel.record(
            ExecutionBinding(
                runner=runner,
                model=choice.model if choice else "default",
                effort=choice.effort if choice else "",
                assignment=assignment,
                session_id=cancel.expert_thread_id,
            )
        )
        return "reply"

    monkeypatch.setattr(m.expert_sessions, "run_external", run)
    org = tasks.runs.org
    for bad in [
        {"model": "absent"},
        {"effort": "impossible"},
        {"model": "orchestrator"},
        {"runner": "other", **CHOICE},
    ]:
        res = await client.post(panel.URL, headers=auth, json={**body, "round_model": bad})
        assert res.status_code in {409, 422}
    assert not selections and len(tasks.personal_progress(owner, tid)) == 1
    for command in ["cmd", "again"]:
        if command == "cmd":
            options = {**body, "round_model": CHOICE}
        else:
            last = tasks.personal_progress(owner, tid)[0]
            options = panel.request(last, "another", "again")
        result = await client.post(panel.URL, headers=auth, json=options)
        assert result.status_code == 200, result.text
        item = result.json()
        assert item["selected_expert_ids"] == [expert]
        snap = await asyncio.wait_for(org.drain(org.principal(owner), item["run_id"]), 20)
        assert snap.status == "completed"
        repeat = await client.post(panel.URL, headers=auth, json=options)
        assert repeat.status_code == 200 and repeat.json()["group_id"] == item["group_id"]
        if command == "cmd":
            assert (await client.post(panel.URL, headers=auth, json=body)).status_code == 409
            step = tasks.personal_progress(owner, tid)[0].execution_steps[0]
            assert (step.model, step.effort) == ("alternate", "high")
    assert selections == [CHOICE, None]
    assert get_execution_engine(repo) == before


env = panel.env
personal_chat = panel.personal_chat
chat = panel.chat


def test_explicit_provider_choice_must_be_available_and_allowed(chat, monkeypatch):
    registry = chat.org.sessions.registry
    body = panel.request(panel.start(chat))
    monkeypatch.setattr(
        registry,
        "is_auto_route_model_available",
        lambda model: model in ("stub/next", "stub/restricted"),
        raising=False,
    )
    monkeypatch.setattr(
        registry, "model_ref_allowed_for_user", lambda uid, model: model != "stub/restricted"
    )
    for choice in ({"model": "stub/missing"}, {"model": "stub/restricted"}, {"effort": "high"}, {}):
        blocked = chat.client.post(panel.URL, json={**body, "round_model": choice})
        assert blocked.status_code in {409, 422}
    assert len(chat.inputs) == 1
    ok = chat.client.post(panel.URL, json={**body, "round_model": {"model": "stub/next"}})
    assert ok.status_code == 200, ok.text
    chat.drain()
    assert chat.items()[0].execution_steps[0].model == "stub/next"
    assert chat.items()[1].execution_steps[0].model == "stub/test"
