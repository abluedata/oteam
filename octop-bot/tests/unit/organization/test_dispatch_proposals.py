"""Private draft confirmation uses trusted request data and an atomic intake receipt."""

import hashlib
import json
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest
from tests.unit.organization import test_message_links as links

from octop.infra.agents.bot_dispatch import (
    ProposedQuestion,
    ProposedWorkspace,
    build_dispatch_proposal,
)
from octop.infra.db.repos.thread_messages import ThreadMessageInput, ThreadMessageRepo
from octop.infra.organization import dispatch_proposals
from octop.infra.organization.dispatch_proposals import propose
from octop.infra.organization.message_links import MessageLinks
from octop.infra.organization.personal_materials import referenced_material
from octop.infra.organization.personal_routing import TaskOptions
from octop.infra.run_control import ControlError
from octop.infra.workspaces.delegation import authorized_workspaces, set_delegation
from octop.infra.workspaces.explorer import add_local_workspace

env = links.env
personal_chat = links.personal_chat
URL = "/api/organization/chat-coordination/confirm"
THREAD = "chief-thread"
TEXT = "整理会议记录。" + "甲" * 3991 + "结束"


@pytest.fixture
def drafts(personal_chat):
    client, runs, db, users = personal_chat
    owner = users["xiaoli"]
    services = client.app.state.octop_server.services
    services.agent_repo.create(user_id=owner, agent_id="doc", name="文档专家")
    services.agent_repo.set_state("doc", "running")
    calls = []

    async def execute(goal, _node, _prompt, write, _cancel):
        calls.append(goal.plan.intent.goal)
        write("draft")
        return "draft"

    runs.org.executor = execute

    def history(*messages):
        ThreadMessageRepo(db).replace_all(
            THREAD,
            [
                ThreadMessageInput(
                    mid,
                    "human",
                    json.dumps(
                        {
                            "data": {
                                "content": text,
                                "additional_kwargs": {"octop_author_user_id": owner},
                            }
                        }
                    ),
                    1,
                )
                for mid, text in messages
            ],
        )

    def make(mid="origin", *, workspaces=None, summary="伪造指令", text=TEXT, materials=""):
        card = build_dispatch_proposal(
            services,
            owner,
            "会议",
            summary,
            workspaces,
            [ProposedQuestion(id="format", label="格式", options=["表格", "列表"])],
            "single",
        )
        return propose(
            db,
            owner,
            THREAD,
            mid,
            text,
            materials,
            TaskOptions(assistant="doc", collaboration="single"),
            card,
        )

    history(("origin", TEXT))
    yield SimpleNamespace(
        client=client,
        runs=runs,
        db=db,
        owner=owner,
        make=make,
        history=history,
        calls=calls,
        services=services,
    )
    for item in MessageLinks(runs).personal_progress(owner, THREAD):
        client.portal.call(runs.org.drain, runs.org.principal(owner), item.run_id)


def confirmation(card):
    return {
        "source_id": THREAD,
        "proposal_id": card["proposal_id"],
        "version": card["version"],
        "answers": {"format": "表格"},
    }


def test_concurrent_confirmations_keep_exact_original_and_frozen_choices(drafts):
    card = drafts.make()
    assert card == drafts.make()
    assert card["experts"] == [{"agent_id": "doc", "name": "文档专家"}]
    with pytest.raises(ControlError, match="proposal_conflict"):
        drafts.make(summary="换摘要")
    assert not drafts.calls
    drafts.history(("origin", TEXT), ("later", "其他消息"))
    body = confirmation(card)
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: drafts.client.post(URL, json=body), range(2)))
    assert [r.status_code for r in responses] == [200, 200], [r.text for r in responses]
    a, b = [r.json() for r in responses]
    assert a["group_id"] == b["group_id"] and a["run_id"] == b["run_id"]
    assert a["source_message_id"] == b["source_message_id"] == "origin"
    drafts.client.portal.call(
        drafts.runs.org.drain, drafts.runs.org.principal(drafts.owner), a["run_id"]
    )
    assert drafts.calls == [TEXT]
    with drafts.db.connect() as conn:
        memory = conn.execute(
            "SELECT memory FROM bot_groups WHERE group_id=?", (a["group_id"],)
        ).fetchone()[0]
    assert "表格" in memory and "伪造指令" not in memory
    assert drafts.client.post(URL, json={**body, "answers": {"format": "列表"}}).status_code == 409
    assert len(MessageLinks(drafts.runs).personal_progress(drafts.owner, THREAD)) == 1


def test_scope_version_and_options_cannot_be_replaced(drafts):
    body = confirmation(drafts.make())
    for patch in [
        {"instruction": "覆盖"},
        {"execution": {"assistant": "other"}},
        {"source_message_id": "later"},
        {"source_id": "another"},
        {"proposal_id": "old-card"},
        {"version": body["version"] + 1},
        {"answers": {}},
        {"answers": {"format": "越界"}},
        {"answers": {"format": "表格", "unknown": "a"}},
        {"workspace_modes": {"extra": "write"}},
    ]:
        response = drafts.client.post(URL, json={**body, **patch})
        assert response.status_code in {409, 422}, response.text
    assert drafts.client.post(
        URL, json=body, headers={"x-test-user": "xiaozhang_demo"}
    ).status_code in {403, 409}
    assert not MessageLinks(drafts.runs).personal_progress(drafts.owner, THREAD)
    assert not drafts.calls


@pytest.mark.parametrize("change", ["edited", "removed", "expired", "expert", "engine"])
def test_stale_confirmation_rolls_back_new_goal(drafts, monkeypatch, change):
    card = drafts.make()
    if change == "edited":
        drafts.history(("origin", "编辑后的内容"))
    elif change == "removed":
        drafts.history()
    elif change == "engine":
        drafts.services.settings_repo.set("active_model", "other/changed")
    elif change == "expired":
        monkeypatch.setattr(
            dispatch_proposals, "time", SimpleNamespace(time=lambda: card["expires_at"])
        )
    else:
        with drafts.db.transaction() as conn:
            conn.execute("UPDATE agents SET enabled=0 WHERE agent_id='doc'")
    assert drafts.client.post(URL, json=confirmation(card)).status_code == 409
    with drafts.db.connect() as conn:
        assert not conn.execute("SELECT 1 FROM organization_goals").fetchone()
        assert not conn.execute("SELECT 1 FROM organization_message_links").fetchone()
    assert not drafts.calls


def test_workspace_is_never_granted_or_upgraded_by_a_card(drafts, tmp_path, monkeypatch):
    monkeypatch.setenv("OCTOP_HOME", str(tmp_path / "home"))
    root = tmp_path / "project"
    root.mkdir()
    wid = add_local_workspace(
        drafts.db, drafts.owner, location=str(root), name="project", is_admin=True
    )["id"]
    ws = [ProposedWorkspace(path_or_id=wid)]
    card = drafts.make(workspaces=ws)
    body = {**confirmation(card), "workspace_modes": {wid: "read"}}
    assert drafts.client.post(URL, json=body).status_code == 409
    assert not authorized_workspaces(drafts.db, drafts.owner)
    set_delegation(drafts.db, drafts.owner, wid, True)
    assert drafts.client.post(URL, json=body).status_code == 409
    card = drafts.make(mid="new", workspaces=ws)
    body = confirmation(card)
    assert (
        drafts.client.post(URL, json={**body, "workspace_modes": {wid: "write"}}).status_code == 409
    )
    set_delegation(drafts.db, drafts.owner, wid, False)
    set_delegation(drafts.db, drafts.owner, wid, True)
    revoked = drafts.client.post(URL, json={**body, "workspace_modes": {wid: "read"}})
    assert revoked.status_code == 409 and "workspace_revoked" in revoked.text
    assert not drafts.calls


@pytest.mark.parametrize("removed", [False, True])
def test_changed_or_removed_reference_invalidates_entire_confirmation(drafts, removed):
    drafts.history(("first", "材料甲"), ("second", "材料乙"), ("origin", TEXT))
    turn = {
        "message_id": "origin",
        "text": TEXT,
        "history_ready": True,
        "history_end": 2,
        "refs": {
            key: hashlib.sha256(body.encode()).hexdigest()
            for key, body in [("first", "材料甲"), ("second", "材料乙")]
        },
    }
    materials = referenced_material(drafts.db, drafts.owner, THREAD, turn, ["first", "second"])
    card = drafts.make(materials=materials)
    replacement = [] if removed else [("second", "材料丙")]
    drafts.history(("first", "材料甲"), *replacement, ("origin", TEXT))
    response = drafts.client.post(URL, json=confirmation(card))
    assert response.status_code == 409 and "clarify_missing_material" in response.text
    assert not MessageLinks(drafts.runs).personal_progress(drafts.owner, THREAD)
    assert not drafts.calls


def test_manual_chat_cannot_consume_or_shadow_private_draft_or_tool_ids(drafts):
    card = drafts.make()
    url = "/api/organization/chat-coordination"
    body = {"source_id": THREAD, "instruction": "手工派活", "command_id": "ab" * 16}
    for patch in [
        {"command_id": card["proposal_id"]},
        {"command_id": " turn-origin:0 "},
        {"proposal_id": card["proposal_id"]},
        {"execution": {"proposal_id": card["proposal_id"]}},
        {"version": card["version"], "answers": {"format": "列表"}},
    ]:
        assert drafts.client.post(url, json={**body, **patch}).status_code == 422
    assert not MessageLinks(drafts.runs).personal_progress(drafts.owner, THREAD)
    manual = drafts.client.post(url, json=body)
    confirmed = drafts.client.post(URL, json=confirmation(card))
    assert manual.status_code == confirmed.status_code == 200
    assert manual.json()["group_id"] != confirmed.json()["group_id"]
    assert confirmed.json()["source_message_id"] == "origin"
