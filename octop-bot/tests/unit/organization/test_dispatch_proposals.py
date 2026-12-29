"""Private draft confirmation uses trusted request data and an atomic intake receipt."""

import hashlib
import json
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest
from tests.unit.organization import test_message_links as links
from tests.unit.organization import test_private_text_turns as turns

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

chat = turns.chat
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


@pytest.mark.parametrize(
    "change", ["missing", "extra", "duplicate", "upgrade", "replace", "toggle", "revoke"]
)
def test_task_workspace_rejects_unconfirmed_or_stale_access(drafts, tmp_path, monkeypatch, change):
    monkeypatch.setenv("OCTOP_HOME", str(tmp_path / "home"))
    root = tmp_path / "project"
    root.mkdir()
    wid = add_local_workspace(
        drafts.db, drafts.owner, location=str(root), name="project", is_admin=True
    )["id"]
    card = drafts.make(workspaces=[ProposedWorkspace(path_or_id=wid)])
    assert card["workspaces"][0]["task_access"]
    ids = {"missing": [], "extra": [wid, "other"], "duplicate": [wid, wid]}.get(change, [wid])
    mode = "write" if change == "upgrade" else "read"
    body = {**confirmation(card), "workspace_modes": {wid: mode}, "task_workspace_ids": ids}
    if change == "replace":
        root.rename(tmp_path / "original")
        root.mkdir()
    if change == "toggle":
        set_delegation(drafts.db, drafts.owner, wid, True)
    if change in {"toggle", "revoke"}:
        set_delegation(drafts.db, drafts.owner, wid, False)
    response = drafts.client.post(URL, json=body)
    assert response.status_code == 409
    reason = (
        "workspace_revoked" if change in {"replace", "toggle", "revoke"} else "workspace_forbidden"
    )
    assert reason in response.text
    assert not drafts.calls
    assert not authorized_workspaces(drafts.db, drafts.owner)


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


REVIEW = "/api/organization/chat-coordination/proposal"


def review(card, action="inspect", **kwargs):
    return {
        "source_id": THREAD,
        "proposal_id": card["proposal_id"],
        "version": card["version"],
        "action": action,
        **kwargs,
    }


def test_revise_reissues_a_frozen_card_without_accepting_or_losing_the_origin(drafts):
    card = drafts.make()
    drafts.services.agent_repo.create(user_id=drafts.owner, agent_id="qa", name="质量专家")
    drafts.services.agent_repo.set_state("qa", "running")
    instruction = "只列待办事项，保留原先日期，先按部门分组。"
    request = review(
        card,
        "revise",
        instruction=instruction,
        assistant="质量专家",
        answers={"format": "分组清单"},
    )
    response = drafts.client.post(REVIEW, json=request)
    assert response.status_code == 200, response.text
    updated = response.json()
    assert updated["state"] == "pending" and updated["version"] > card["version"]
    assert updated["proposal_id"] != card["proposal_id"]
    assert updated["experts"] == [{"agent_id": "qa", "name": "质量专家"}]
    assert updated["instruction"] == instruction
    assert updated["questions"][0]["default"] == "分组清单"
    assert "分组清单" in updated["questions"][0]["options"]
    assert drafts.client.post(REVIEW, json=request).json() == updated
    assert drafts.client.post(REVIEW, json=review(card)).json() == updated
    assert drafts.client.post(REVIEW, json=review(card, "stop")).status_code == 409
    assert drafts.client.post(URL, json=confirmation(card)).status_code == 409
    assert (
        drafts.client.post(
            URL, json={**confirmation(updated), "answers": {"format": "不是已确认的答案"}}
        ).status_code
        == 422
    )
    assert not drafts.calls and not drafts.runs.org.goals.list_for(drafts.owner)
    changed = {**confirmation(updated), "answers": {"format": "分组清单"}}
    confirmed = drafts.client.post(URL, json=changed)
    assert confirmed.status_code == 200, confirmed.text
    result = confirmed.json()
    assert result["source_message_id"] == "origin" and result["selected_expert_ids"] == ["qa"]
    assert drafts.client.post(URL, json=changed).json()["group_id"] == result["group_id"]
    assert drafts.client.post(REVIEW, json=review(card)).json()["state"] == "accepted"
    assert drafts.client.post(REVIEW, json=review(updated, "stop")).status_code == 409
    assert (
        drafts.client.post(
            REVIEW, json=review(updated, "revise", instruction="改成一页")
        ).status_code
        == 409
    )
    drafts.client.portal.call(
        drafts.runs.org.drain, drafts.runs.org.principal(drafts.owner), result["run_id"]
    )
    assert drafts.calls == [instruction]
    with drafts.db.connect() as conn:
        memory = conn.execute(
            "SELECT memory FROM bot_groups WHERE group_id=?", (result["group_id"],)
        ).fetchone()[0]
    assert "分组清单" in memory


@pytest.mark.parametrize(
    "action,change",
    [
        ("stop", {}),
        ("revise", {"instruction": "先别执行，等我补充。"}),
        ("revise", {"answers": {"format": "请不要派发任务"}}),
    ],
)
def test_stop_is_idempotent_and_blocks_old_confirmations_and_tool_replays(drafts, action, change):
    card = drafts.make()
    request = review(card, action, **change)
    for body in [request, request, review(card)]:
        stopped = drafts.client.post(REVIEW, json=body)
        assert stopped.status_code == 200 and stopped.json()["state"] == "stopped", stopped.text
    assert drafts.client.post(URL, json=confirmation(card)).status_code == 409
    assert (
        drafts.client.post(REVIEW, json=review(card, "revise", instruction="重新发起")).status_code
        == 409
    )
    with pytest.raises(ControlError):
        drafts.make()
    assert not drafts.calls and not drafts.runs.org.goals.list_for(drafts.owner)


def test_only_current_owner_can_review_a_live_proposal_and_references_are_rechecked(
    drafts, monkeypatch
):
    card = drafts.make()
    edit = review(card, "revise", instruction="补充用例")
    for patch in [
        {"source_id": "other"},
        {"proposal_id": card["proposal_id"].partition(".")[0] + ".forged"},
        {"version": card["version"] + 1},
        {"assistant": "missing"},
        {"answers": {"other": "wrong"}},
        {"workspace_modes": {"new": "write"}},
        {"execution": {"assistant": "other"}},
        {"instruction": "  "},
        {"action": "stop", "instruction": "不接受混合指令"},
    ]:
        response = drafts.client.post(REVIEW, json={**edit, **patch})
        assert response.status_code in {409, 422}, response.text
    for action in ("inspect", "stop", "revise"):
        response = drafts.client.post(
            REVIEW, json=review(card, action), headers={"x-test-user": "xiaozhang_demo"}
        )
        assert response.status_code in {403, 409}
    assert drafts.client.post(REVIEW, json=review(card)).json()["state"] == "pending"
    changed = drafts.client.post(REVIEW, json=edit).json()
    drafts.history(("origin", "编辑后的原消息"))
    assert drafts.client.post(URL, json=confirmation(changed)).status_code == 409
    monkeypatch.setattr(
        dispatch_proposals, "time", SimpleNamespace(time=lambda: card["expires_at"])
    )
    for action in ("inspect", "stop", "revise"):
        assert drafts.client.post(REVIEW, json=review(changed, action)).status_code == 409
    assert not drafts.calls and not drafts.runs.org.goals.list_for(drafts.owner)


def test_confirm_and_stop_cannot_both_claim_a_draft(drafts):
    card = drafts.make()
    with ThreadPoolExecutor(max_workers=2) as pool:
        confirmed = pool.submit(drafts.client.post, URL, json=confirmation(card))
        stopped = pool.submit(drafts.client.post, REVIEW, json=review(card, "stop"))
    codes = [confirmed.result().status_code, stopped.result().status_code]
    assert sorted(codes) == [200, 409], codes
    assert len(drafts.runs.org.goals.list_for(drafts.owner)) == int(codes[0] == 200)


def test_reassignment_requires_a_structured_target_and_invalid_answers_cannot_cancel(drafts):
    card = drafts.make()
    for patch in (
        {"instruction": "改派给质量专家，帮忙复核材料"},
        {"answers": {"unknown": "先别执行"}},
        {"answers": {"format": "请改派给质量专家"}},
        {"answers": {"format": "先别执行" + "x" * 200}},
    ):
        response = drafts.client.post(REVIEW, json=review(card, "revise", **patch))
        assert response.status_code in (409, 422), response.text
        assert drafts.client.post(REVIEW, json=review(card)).json()["state"] == "pending"
    assert not drafts.calls


def test_two_revisions_never_reuse_permissions_or_a_stale_card(drafts, tmp_path, monkeypatch):
    monkeypatch.setenv("OCTOP_HOME", str(tmp_path / "home"))
    root = tmp_path / "project"
    root.mkdir()
    wid = add_local_workspace(
        drafts.db, drafts.owner, location=str(root), name="project", is_admin=True
    )["id"]
    set_delegation(drafts.db, drafts.owner, wid, True)
    card = drafts.make(workspaces=[ProposedWorkspace(path_or_id=wid)])
    one = drafts.client.post(REVIEW, json=review(card, "revise", instruction="只读整理")).json()
    two = drafts.client.post(REVIEW, json=review(one, "revise", instruction="只读整理")).json()
    assert two["proposal_id"] != one["proposal_id"] != card["proposal_id"]
    assert drafts.client.post(REVIEW, json=review(card)).json() == two
    for previous in (card, one):
        assert drafts.client.post(URL, json=confirmation(previous)).status_code == 409
    assert (
        drafts.client.post(
            URL, json={**confirmation(two), "workspace_modes": {wid: "write"}}
        ).status_code
        == 409
    )
    set_delegation(drafts.db, drafts.owner, wid, False)
    assert (
        drafts.client.post(REVIEW, json=review(two, "revise", instruction="再次整理")).status_code
        == 409
    )
    assert (
        drafts.client.post(
            URL, json={**confirmation(two), "workspace_modes": {wid: "read"}}
        ).status_code
        == 409
    )
    assert drafts.client.post(REVIEW, json=review(two, "stop")).json()["state"] == "stopped"
    assert not drafts.calls


def test_revised_append_keeps_its_original_run_and_expert(chat):
    chat.hold()
    gid = chat.invoke(turns.D)["task_ids"][0]
    chat.wait()
    (before,) = chat.items()
    chat.history(("extra", "human", "本轮新增材料", chat.owner))
    card = chat.invoke(
        turns.G, "append", "tell_task", task_id=gid, model="not-reviewed", refs=["extra"]
    )
    retarget = review(card, "revise", assistant="qa")
    assert chat.client.post(REVIEW, json=retarget).status_code == 422
    change = "不要创建任务，改为只补充导出权限。"
    response = chat.client.post(REVIEW, json=review(card, "revise", instruction=change))
    assert response.status_code == 200 and response.json()["state"] == "pending", response.text
    assert chat.confirm(card).status_code == 409
    assert chat.items()[0].requirements_version == 1
    assert chat.confirm(response.json()).status_code == 200
    chat.drain()
    (after,) = chat.items()
    assert after.run_id == before.run_id and after.requirements_version == 2
    assert after.guidance == change and chat.inputs[-1].tenant_id == "doc"
    assert change in chat.inputs[-1].text and "本轮新增材料" in chat.inputs[-1].text


def test_signed_stop_or_reassignment_options_are_never_execution_consent(chat):
    card = chat.invoke(
        "先给我确认草案",
        tool="propose_dispatch",
        title="整理材料",
        summary="列出摘要",
        collaboration="single",
        questions=[{"id": "next", "label": "下一步", "options": ["先别执行", "改派给质量专家"]}],
    )
    for answer in ("先别执行", "改派给质量专家"):
        response = chat.confirm(card, answers={"next": answer})
        assert response.status_code == 409
    assert not chat.inputs and not chat.items()


def test_confirmation_race_with_edit_never_executes_two_versions(drafts):
    card = drafts.make()
    edit = review(card, "revise", instruction="重新按时间排序")
    with ThreadPoolExecutor(max_workers=2) as pool:
        old = pool.submit(drafts.client.post, URL, json=confirmation(card))
        updated = pool.submit(drafts.client.post, REVIEW, json=edit)
    assert sorted([old.result().status_code, updated.result().status_code]) == [200, 409]
    if updated.result().status_code == 200:
        assert not drafts.calls
        latest = updated.result().json()
        result = drafts.client.post(URL, json=confirmation(latest))
        assert result.status_code == 200, result.text
        expected = edit["instruction"]
    else:
        result = old.result()
        expected = TEXT
    drafts.client.portal.call(
        drafts.runs.org.drain, drafts.runs.org.principal(drafts.owner), result.json()["run_id"]
    )
    assert drafts.calls == [expected]
