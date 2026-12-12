import pytest

from octop.infra.bot_groups import ai_team_domain as team
from octop.infra.bot_groups.ai_team_domain.isolation import list_my_teams
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.errors import OctopError
from octop.infra.organization.goals import Goals, NewGoal
from octop.infra.organization.routing import Intent


@pytest.fixture
def workspace(tmp_path):
    pool = SqlitePool(tmp_path / "goals.db")
    try:
        run_migrations(pool)
        team.ensure_demo_seeded(pool)
        with pool.transaction() as c:
            c.execute("UPDATE users SET permissions=?", ('["octop_bot"]',))
            users = {
                u["username"]: u["id"]
                for u in c.execute("SELECT id,username FROM users").fetchall()
            }
        yield pool, users, list_my_teams(pool, users["xiaoli"])[0]["team_id"]
    finally:
        pool.close()


def new_goal(**kwargs):
    return NewGoal(command_id="create-1", intent=Intent(goal="准备采购撤回方案", **kwargs))


def test_versioned_intake_is_idempotent_and_team_scoped(workspace):
    db, users, tid = workspace
    repo = Goals(db)
    uid = users["xiaoli"]
    req = new_goal()
    goal = repo.create(uid, req)
    assert repo.create(uid, req) == goal
    assert goal.plan.visibility == "workspace" and goal.team_id == tid
    assert goal.owner_id == uid == goal.plan.decider
    other = users["xiaozhang_demo"]
    assert repo.read(other, goal.group_id) == goal
    assert not repo.allows(other, goal.group_id, "confirm_decision")
    assert repo.allows(uid, goal.group_id, "confirm_decision")
    assert not repo.allows(users["wang_external"], goal.group_id, "read")
    assert team.get_task_detail(db, uid, goal.group_id)["group"]["controlled"]
    with pytest.raises(OctopError):
        repo.create(uid, new_goal(prototype_first=True))
    with db.transaction() as c:
        c.execute("DELETE FROM user_group_member WHERE user_id=? AND user_group_id=?", (other, tid))
    assert not repo.allows(other, goal.group_id, "read")


async def test_legacy_calls_cannot_bypass_confirmation_or_restart_stopped_goal(workspace):
    db, users, _ = workspace
    uid = users["xiaoli"]
    gid = Goals(db).create(uid, new_goal()).group_id
    with pytest.raises(OctopError) as error:
        await team.pause_task_pipeline_async(db, gid, caller_user_id=uid)
    assert error.value.status == 409
    with pytest.raises(OctopError) as error:
        team.set_task_approver(
            db, caller_user_id=uid, group_id=gid, approver_user_id=users["xiaozhang_demo"]
        )
    assert error.value.status == 409


def test_private_work_never_appears_in_others_task_list_or_context(workspace):
    db, users, _ = workspace
    uid, other = users["xiaoli"], users["xiaozhang_demo"]
    repo = Goals(db)
    goal = repo.create(uid, new_goal(visibility="private"))
    assert not repo.allows(other, goal.group_id, "read")
    assert goal.group_id not in {
        t["group_id"] for t in team.get_workspace_bundle(db, other)["tasks"]
    }
    with pytest.raises(OctopError):
        team.get_task_detail(db, other, goal.group_id)
    assert repo.list_for(other) == []


def test_only_existing_authorized_members_and_sources_can_be_selected(workspace):
    db, users, _ = workspace
    uid = users["xiaoli"]
    with pytest.raises(OctopError):
        Goals(db).create(uid, new_goal().model_copy(update={"decider_id": users["wang_external"]}))
    with pytest.raises(OctopError):
        Goals(db).create(uid, new_goal(source_ids=["missing"]))
