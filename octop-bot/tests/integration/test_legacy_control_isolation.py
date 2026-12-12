"""Old rooms and the draft pipeline must never confer access to a controlled run."""

import json

import pytest

from octop.infra.bot_groups import ai_team_domain as team
from octop.infra.errors import OctopError
from octop.infra.organization.runtime import Organization
from tests.integration.test_prototype_delivery import Driver
from tests.integration.test_team_control_compat import Executor, command, request
from tests.integration.test_team_control_compat import db as db_fixture
from tests.support.auth import resolve_user_id

db = db_fixture
RULE = "R-POINTS-IDEMPOTENCY"


async def test_free_room_never_reads_or_overwrites_controlled_materials(env_admin_alice):
    client, srv, admin, alice = env_admin_alice
    team_id = (
        await client.post("/api/user-groups", headers=admin, json={"name": "Project"})
    ).json()["user_group_id"]
    ids = [await resolve_user_id(client, admin, name) for name in ("admin", "alice")]
    response = await client.put(
        f"/api/user-groups/{team_id}/members", headers=admin, json={"user_ids": ids}
    )
    assert response.status_code == 200
    org = client._octop_app.state.remote_runs.org
    snap = await org.create(
        ids[0],
        request(visibility="private", decision="Review").model_copy(
            update={"materials": "restricted contents", "team_id": team_id}
        ),
    )
    await org.drain(org.principal(ids[0]), snap.run_id)
    path = f"/api/octop-bot/groups/{snap.target_id}"
    for headers in (alice, admin):
        for suffix in ("", "/memory", "/files", "/calls", "/messages"):
            assert (await client.get(path + suffix, headers=headers)).status_code == 404
        assert (
            await client.post(
                path + "/messages",
                headers=headers,
                json={"request_id": "chat-1", "text": "question"},
            )
        ).status_code == 404
    response = await client.put(path + "/memory", headers=admin, json={"text": "swapped"})
    assert response.status_code == 404
    assert (await client.patch(path, headers=admin, json={"name": "other"})).status_code == 404
    assert (
        srv.services.repos.bot_group_repo.get(snap.target_id, ids[0])["memory"]
        == "restricted contents"
    )


@pytest.mark.parametrize("mode", ["ask", "revise", "direct"])
async def test_controlled_questions_blocked_before_any_legacy_preflight(db, monkeypatch, mode):
    from octop.infra.bot_groups.ai_team_domain import pipeline_qa

    org = Organization(db, executor=Executor())
    actor = org.principal(1)
    run = await org.create(1, request())
    waiting = await org.drain(actor, run.run_id)
    await org.submit(actor, command(waiting, "accept_delivery"))
    assert (await org.drain(actor, run.run_id)).status == "completed"
    await org.revoke(1, run.target_id)

    async def unexpected(*args, **kwargs):
        pytest.fail("legacy engine preflight must not run")

    monkeypatch.setattr(pipeline_qa, "preflight_roles_plan_async", unexpected)
    monkeypatch.setattr(pipeline_qa, "preflight_task_group_async", unexpected)
    args = {"caller_user_id": 1, "group_id": run.target_id, "text": "explain"}
    with pytest.raises(OctopError) as exc:
        if mode == "direct":
            await team.ask_task_question_async(db, **args)
        else:
            await team.post_task_message_async(db, **args, mode=mode)
    assert exc.value.status == 409


@pytest.mark.parametrize("action", ["bind", "clear", "cite", "lease", "experience"])
async def test_legacy_edits_cannot_change_a_controlled_goal(db, action):
    org = Organization(db, executor=Executor())
    run = await org.create(1, request(decision="Review"))
    await org.drain(org.principal(1), run.run_id)
    gid = run.target_id
    source = team.create_code_source(
        db, 1, name="example", location="https://example.org/team/proj.git"
    )
    with db.connect() as conn:
        pk = conn.execute(
            "SELECT source_msg_pk FROM project_requirements WHERE req_id=?", (RULE,)
        ).fetchone()[0]
    with pytest.raises(OctopError) as error:
        if action == "lease":
            team.acquire_task_lease(db, gid, "draft")
        elif action == "cite":
            team.attach_citation_to_group(db, caller_user_id=1, group_id=gid, msg_pk=pk)
        elif action == "experience":
            team.create_team_experience(
                db, caller_user_id=1, source_group_id=gid, title="x", statement="y"
            )
        else:
            await team.bind_task_code_source_async(
                db,
                caller_user_id=1,
                group_id=gid,
                code_source_id=source["source_id"] if action == "bind" else None,
            )
    assert error.value.status == 409
    with db.connect() as conn:
        assert not conn.execute("SELECT 1 FROM bot_group_turns WHERE group_id=?", (gid,)).fetchone()


def counts(db, uid):
    return {u["id"]: u["pending_count"] for u in team.list_demo_users(db, caller_user_id=uid)}


async def test_counts_follow_visible_assigned_seats_not_the_nominal_approver(db):
    org = Organization(db, executor=Driver())
    before = counts(db, 3)
    before_owner = counts(db, 1)
    run = await org.create(
        1, request(visibility="task", build_contract=True).model_copy(update={"decider_id": 2})
    )
    actor = org.principal(1)
    waiting = await org.drain(actor, run.run_id)
    assert counts(db, 3) == before
    assert counts(db, 1)[2] == before_owner[2] + 1
    await org.submit(org.principal(2), command(waiting, "confirm_prototype"))
    approval = await org.drain(actor, run.run_id)
    assert approval.pending[0].kind == "execution"
    assert counts(db, 1) == {**before_owner, 1: before_owner[1] + 1}
    await org.submit(actor, command(approval, "stop"))
    assert counts(db, 1) == before_owner


async def test_rule_author_cannot_discover_private_task_but_update_still_invalidates_it(db):
    org = Organization(db, executor=Executor())
    before = next(r for r in team.list_team_requirements(db, 2) if r["req_id"] == RULE)
    run = await org.create(
        1, request(visibility="private").model_copy(update={"project_id": "customer-a"})
    )
    await org.drain(org.principal(1), run.run_id)
    after = next(r for r in team.list_team_requirements(db, 2) if r["req_id"] == RULE)
    assert before["used_task_count"] == after["used_task_count"]
    result = team.update_or_revoke_requirement(
        db, caller_user_id=2, req_id=RULE, new_statement="revised"
    )
    assert run.target_id not in result["alerted_groups"]
    with db.connect() as conn:
        assert (
            conn.execute(
                "SELECT stale_alerted FROM group_requirement_bindings WHERE group_id=? AND req_id=?",
                (run.target_id, RULE),
            ).fetchone()[0]
            == 1
        )


async def test_controlled_board_only_exposes_public_role_fields(db):
    org = Organization(db, executor=Executor())
    run = await org.create(1, request(decision="approve").model_copy(update={"decider_id": 2}))
    await org.drain(org.principal(1), run.run_id)
    with db.transaction() as conn:
        conn.execute(
            "UPDATE bot_groups SET pipeline_roles_json=? WHERE group_id=?",
            (
                json.dumps(
                    [
                        {
                            "agent_id": "unshared",
                            "name": "Agent",
                            "system_prompt": "restricted",
                            "default_model": "internal",
                        }
                    ]
                ),
                run.target_id,
            ),
        )
    summaries = team.list_team_tasks(db, 3)["tasks"]
    row = next(t for t in summaries if t["group_id"] == run.target_id)
    detail = team.get_task_detail(db, 3, run.target_id)["group"]
    for group in (row, detail):
        assert set(group["pipeline_roles"][0]) == {"agent_id", "name", "role_slot", "order"}
        assert group["owner_user_id"] == 1 and group["approver_user_id"] == 2


async def test_formerly_public_rule_redacted_from_old_board_and_historical_citations(db):
    org = Organization(db, executor=Executor())
    run = await org.create(1, request().model_copy(update={"project_id": "customer-a"}))
    actor = org.principal(1)
    waiting = await org.drain(actor, run.run_id)
    await org.submit(actor, command(waiting, "accept_delivery"))
    assert (await org.drain(actor, run.run_id)).status == "completed"
    detail = team.get_task_detail(db, 3, run.target_id)
    assert detail["group_citations"] and detail["deliverable_versions"][0]["citations"]
    team.set_thread_visibility(
        db,
        caller_user_id=2,
        thread_id="thread_zhang_customer_a",
        visibility="private",
        project_id="customer-a",
    )
    for view in (
        team.get_task_detail(db, 3, run.target_id),
        team.get_workspace_bundle(db, 3, group_id=run.target_id),
    ):
        assert not view["group_citations"]
        assert not view["group"]["referenced_rules_count"]
        assert not view["deliverable_versions"][0]["citations"]
        assert RULE not in {r["req_id"] for r in view.get("project_requirements", [])}


async def test_hidden_target_looks_absent_on_legacy_mutation(db):
    org = Organization(db, executor=Executor())
    run = await org.create(1, request(visibility="private", decision="Review"))
    await org.drain(org.principal(1), run.run_id)
    for gid in (run.target_id, "absent"):
        with pytest.raises(OctopError) as error:
            await team.pause_task_pipeline_async(db, gid, caller_user_id=2)
        assert error.value.status == 404
        with pytest.raises(OctopError) as error:
            team.get_task_detail(db, 2, gid)
        assert error.value.status == 404
    with db.transaction() as conn:
        conn.execute("DELETE FROM user_group_member WHERE user_id=1")
    with pytest.raises(OctopError) as error:
        await team.pause_task_pipeline_async(db, run.target_id, caller_user_id=1)
    assert error.value.status == 404


async def test_legacy_recovery_does_not_reclassify_controlled_step(db):
    org = Organization(db, executor=Executor())
    run = await org.create(1, request(decision="Review"))
    await org.drain(org.principal(1), run.run_id)
    with db.transaction() as c:
        c.execute(
            "UPDATE bot_groups SET pipeline_stage='executing' WHERE group_id=?", (run.target_id,)
        )
        c.execute(
            "INSERT INTO bot_group_turns(group_id,request_id,input_json,lease_until,finished) VALUES(?, 'ai-team:old','[]',0,0)",
            (run.target_id,),
        )
    team.recover_ai_team_turn(db, {"group_id": run.target_id, "request_id": "ai-team:old"})
    assert team.get_task_detail(db, 1, run.target_id)["group"]["pipeline_stage"] == "executing"
