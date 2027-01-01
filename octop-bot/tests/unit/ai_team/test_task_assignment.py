from __future__ import annotations

import json
from typing import Any

import pytest
from tests.unit.ai_team.test_sop_runtime_and_checks import db as db

from octop.api.routers.ai_team import tasks
from octop.api.routers.ai_team.deps import crop_overview_for_user
from octop.config import OctopConfig
from octop.infra.bot_groups.ai_team_domain import (
    create_task_and_run_pipeline_async,
    get_task_detail,
    manage_task_collaborator,
    set_task_approver,
    sop_runtime,
    sop_store,
    task_settings,
)
from octop.infra.bot_groups.ai_team_domain.common import AiTeamInputError
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.users import UserRepo
from octop.infra.db.services import RepoBundle, SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.server import OctopServer
from octop.infra.users.manager import UserManager


@pytest.fixture
def assignments(db: SqlitePool) -> SqlitePool:
    with db.transaction() as conn:
        conn.execute("UPDATE bot_groups SET pipeline_stage='paused' WHERE group_id='spare'")
        conn.executemany(
            """INSERT INTO agents(agent_id, user_id, name, enabled, is_shared, config_json,
                                  kind, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, 'expert', 1, 1)""",
            [
                ("shared", 2, "共享", 1, 1, "{}"),
                ("disabled", 1, "停用", 0, 1, "{}"),
                ("private", 1, "私密", 1, 1, '{"octop_bot":{"private":true}}'),
                ("creator-only", 1, "发起人自用", 1, 0, "{}"),
                ("owner-only", 3, "负责人自用", 1, 0, "{}"),
                ("other-team", 4, "跨团队", 1, 1, "{}"),
            ],
        )
    template = sop_store.create_sop_template(
        db,
        1,
        team_id="team",
        name="审核",
        graph={"schema_version": 1, "nodes": [{"id": "draft", "kind": "agent"}], "edges": []},
        publish=True,
    )
    sop_runtime.init_task_sop_run(db, group_id="task", caller_user_id=1, sop_id=template["sop_id"])
    return db


def _assign(pool: SqlitePool, user: int, group: str, agent: str) -> None:
    if group == "task":
        sop_runtime.assign_sop_node_expert(
            pool, user, group, "draft", role_name="撰稿", agent_id=agent
        )
    else:
        task_settings.update_task_settings(
            pool, caller_user_id=user, group_id=group, member_agent_ids=[agent]
        )


@pytest.mark.parametrize("group", ["spare", "task"])
def test_only_creator_and_reviewer_can_reassign(assignments: SqlitePool, group: str) -> None:
    # user_id=3 is a team member but neither creator_user_id=1 nor approver_user_id=2.
    with pytest.raises(OctopError) as denied:
        _assign(assignments, 3, group, "ai-executor")
    assert denied.value.code == ErrorCode.FORBIDDEN
    for user, agent in [(1, "shared"), (2, "ai-checker")]:
        _assign(assignments, user, group, agent)
        if group == "task":
            current = sop_store.get_task_sop_run(assignments, 1, group)
            assert current and current["node_states"]["draft"]["agent_id"] == agent
        else:
            with assignments.connect() as conn:
                row = conn.execute(
                    "SELECT member_ids FROM bot_groups WHERE group_id='spare'"
                ).fetchone()
            assert json.loads(row["member_ids"]) == [agent]


@pytest.mark.parametrize("group", ["spare", "task"])
def test_reassignment_requires_an_expert_visible_to_caller_and_owner(
    assignments: SqlitePool, group: str
) -> None:
    before = sop_store.get_task_sop_run(assignments, 1, group)
    for agent in ("missing", "disabled", "private", "creator-only", "owner-only", "other-team"):
        with pytest.raises(OctopError) as denied:
            _assign(assignments, 1, group, agent)
        assert denied.value.code == ErrorCode.TEAM_MEMBER_INVALID
    assert sop_store.get_task_sop_run(assignments, 1, group) == before
    with assignments.connect() as conn:
        row = conn.execute(
            "SELECT member_ids FROM bot_groups WHERE group_id=?", (group,)
        ).fetchone()
    assert json.loads(row["member_ids"]) == []


def test_role_name_only_assignment_still_requires_permission(assignments: SqlitePool) -> None:
    with pytest.raises(OctopError) as denied:
        _assign(assignments, 3, "task", "")
    assert denied.value.code == ErrorCode.FORBIDDEN
    _assign(assignments, 2, "task", "")


def test_engine_only_update_rechecks_permission_and_availability(assignments: SqlitePool) -> None:
    _assign(assignments, 1, "spare", "shared")
    with assignments.transaction() as conn:
        conn.execute("UPDATE agents SET enabled=0 WHERE agent_id='shared'")
    for user, code in [(3, ErrorCode.FORBIDDEN), (2, ErrorCode.TEAM_MEMBER_INVALID)]:
        with pytest.raises(OctopError) as denied:
            task_settings.update_task_settings(
                assignments,
                caller_user_id=user,
                group_id="spare",
                role_engines={"shared": {"mode": "model"}},
            )
        assert denied.value.code == code


async def _review_task(db: SqlitePool, team: str = "other", approver: int = 1) -> dict[str, Any]:
    UserRepo(db).set_permissions(1, ["octop_bot"])
    template = sop_store.create_sop_template(
        db,
        1,
        team_id=team,
        name="复核",
        graph={"schema_version": 1, "nodes": [{"id": "sign", "kind": "human"}], "edges": []},
        publish=True,
    )
    return await create_task_and_run_pipeline_async(
        db,
        caller_user_id=1,
        name="保密结算清单",
        team_id=team,
        approver_user_id=approver,
        sop_template_id=template["sop_id"],
    )


async def test_rules_only_member_cannot_be_assigned_or_block_sop_signoff(db: SqlitePool) -> None:
    UserRepo(db).set_permissions(4, ["octop_bot_exp"])
    created = await _review_task(db)
    gid = created["group_id"]
    assert created["group"]["collaborators"] == []
    with pytest.raises(AiTeamInputError):
        manage_task_collaborator(db, caller_user_id=1, group_id=gid, action="add", user_id=4)
    with db.connect() as conn:
        assert not conn.execute(
            "SELECT 1 FROM task_collaborators WHERE group_id = ?", (gid,)
        ).fetchone()
    assert sop_runtime.signoff_task_sop_run(db, 1, gid)["status"] == "signed_off"


async def test_revoked_collaborator_loses_pending_summary_and_no_longer_blocks(
    db: SqlitePool,
) -> None:
    server = OctopServer()
    server.services = SharedServices(server.paths, OctopConfig(), RepoBundle.from_pool(db))
    users = UserManager(server.services)
    await users.boot()
    await users.set_permissions("external", ["octop_bot"])
    member = users.get_by_id(4)
    assert member is not None
    created = await _review_task(db)
    gid = created["group_id"]

    def overview() -> dict[str, Any]:
        return tasks.overview(None, "other", False, False, member, server)

    before = overview()
    [pending] = before["pending_collaborations"]
    assert pending["name"] == "保密结算清单"
    assert pending["sop_summary"]["run_id"] == created["sop_run"]["run_id"]
    with pytest.raises(AiTeamInputError, match="external"):
        sop_runtime.signoff_task_sop_run(db, 1, gid)

    await users.set_permissions("external", ["octop_bot_exp"])
    assert crop_overview_for_user(before, member)["pending_collaborations"] == []
    after = overview()
    assert after["tasks"] == after["pending_collaborations"] == []
    assert after["group"] is None and after["sop_run"] is None
    assert after["current_user"]["pending_count"] == 0
    assert "保密结算清单" not in json.dumps(after, ensure_ascii=False)
    assert get_task_detail(db, 1, gid)["group"]["collaborators"] == []
    assert sop_runtime.signoff_task_sop_run(db, 1, gid)["status"] == "signed_off"


async def test_matching_rules_only_member_does_not_displace_eligible_fallback(
    db: SqlitePool,
) -> None:
    UserRepo(db).set_permissions(2, ["octop_bot"])
    UserRepo(db).set_permissions(3, ["octop_bot_exp"])
    with db.transaction() as conn:
        conn.execute("UPDATE user_group_member SET role_title='结算' WHERE user_id=3")
    created = await _review_task(db, "team")
    [collaborator] = created["group"]["collaborators"]
    assert collaborator["user_id"] == 2 and collaborator["status"] == "pending"


async def test_transfer_skips_former_approver_who_lost_task_access(db: SqlitePool) -> None:
    UserRepo(db).set_permissions(4, ["octop_bot"])
    gid = (await _review_task(db, approver=4))["group_id"]
    UserRepo(db).set_permissions(4, ["octop_bot_exp"])
    result = set_task_approver(db, caller_user_id=1, group_id=gid, approver_user_id=1)
    assert result["collaborators"] == []
    with db.connect() as conn:
        assert not conn.execute(
            "SELECT 1 FROM task_collaborators WHERE group_id = ?", (gid,)
        ).fetchone()
