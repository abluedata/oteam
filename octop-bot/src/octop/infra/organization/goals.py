"""Workspace-scoped goal intake. Identity is separate from membership and decision authority."""

from __future__ import annotations

import hashlib
import json
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, PrivateAttr

from octop.infra.bot_groups.ai_team_domain.code_sources import get_code_source_row
from octop.infra.bot_groups.ai_team_domain.isolation import (
    assert_group_team_access,
    list_my_teams,
    resolve_active_team_id,
    resolve_pipeline_roles,
    same_team_user_ids,
    task_scope_visible,
)
from octop.infra.bot_groups.ai_team_domain.role_engine_store import normalize_stored_role_entry
from octop.infra.bot_groups.task_origin import TaskOrigin
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.run_control import ControlRepo
from octop.infra.db.repos.users import UserRepo
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.run_control import ControlError, Principal, RunControl, Snapshot
from octop.infra.run_control.journal import State
from octop.infra.users.identity import User
from octop.infra.users.permissions import user_has_permission
from octop.infra.utils.ulid import new_ulid
from octop.infra.workspaces.delegation import WorkspaceGrant, assign_mount_grants, workspace_grant

from .adaptive import control_outputs, resolve_nodes
from .personal_experts import chief_runner, personal_experts
from .personal_routing import TaskOptions, WorkspaceEngine, external_allowed
from .routing import Intent, Plan, ProjectEngine, route


class NewGoal(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    command_id: str = Field(min_length=1, max_length=128)
    intent: Intent
    chat_source: TaskOrigin | None = Field(default=None, exclude_if=lambda v: v is None)
    team_id: str | None = Field(default=None, min_length=1, max_length=120)
    project_id: str = Field(default="default", min_length=1, max_length=120)
    materials: str = Field(default="", max_length=60000)
    criteria: str = Field(default="", max_length=4000)
    decider_id: int | None = Field(default=None, gt=0)


class PersonalChatGoal(NewGoal):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=False)
    original_text: str = Field(default="", exclude_if=lambda v: not v)
    parent_task_id: str = Field(default="", exclude_if=lambda v: not v)
    # Bind each child receipt to the full batch without sending sibling jobs to the worker.
    batch_digest: str = Field(default="", exclude_if=lambda v: not v)
    # Set by MessageLinks only. The receipt digest covers the original request.
    workspace_engine: WorkspaceEngine | None = Field(default=None, exclude=True)
    source_thread: str = Field(default="", exclude=True)
    require_experts: bool = Field(default=False, exclude_if=lambda value: not value)
    execution: TaskOptions = Field(
        default_factory=TaskOptions, exclude_if=lambda v: v == TaskOptions()
    )

    # Never accepted as part of an API/agent payload. Set only for confirmed drafts.
    _task_workspace_ids: frozenset[str] = PrivateAttr(default_factory=frozenset)

    def resolve_mounts(self, db: DatabasePool, owner: int) -> list[WorkspaceGrant]:
        grants = []
        for binding in self.execution.requested_bindings:
            wid = binding.workspace_id
            grant = workspace_grant(db, owner, wid, task_only=wid in self._task_workspace_ids)
            grants.append((grant, binding))
        return assign_mount_grants(grants)


class Goal(BaseModel):
    group_id: str
    workspace_id: str
    owner_id: int
    team_id: str | None
    project_id: str
    name: str
    plan: Plan
    created_at: int
    revoked: bool
    archived_at: int | None = Field(default=None, exclude_if=lambda value: value is None)


def module_allowed(db: DatabasePool, uid: int, permission: str = "octop_bot") -> bool:
    user = UserRepo(db).get(uid)
    if not user or user.disabled:
        return False
    return user_has_permission(
        User(uid, user.username, user.role, user.display_name, permissions=user.permissions),
        permission,
    )


_HISTORY = """SELECT g.archived_at, o.workspace_id, o.owner_id, o.plan_json, o.revoked_at, o.digest,
                     g.group_id, g.name, g.created_at, g.project_id, g.user_group_id, g.control_scope,
                     g.creator_user_id, g.approver_user_id, g.user_id
              FROM organization_goals o JOIN bot_groups g ON g.group_id=o.group_id
              WHERE g.group_kind='task'"""
_SELECT = _HISTORY + " AND g.archived_at IS NULL"


def _goal(row: Any) -> Goal:
    return Goal(
        group_id=row["group_id"],
        workspace_id=row["workspace_id"],
        owner_id=row["owner_id"],
        project_id=row["project_id"],
        team_id=row["user_group_id"],
        name=row["name"],
        plan=Plan.model_validate_json(row["plan_json"]),
        created_at=row["created_at"],
        revoked=row["revoked_at"] is not None,
        archived_at=row["archived_at"],
    )


def _forbidden() -> OctopError:
    return OctopError.localized(ErrorCode.FORBIDDEN)


class IntakeTransaction:
    """Share a single transaction with nested identity, team and resource readers.

    In particular PostgreSQL cannot authorize a newly inserted goal via a second
    connection until commit. Only the outer pool may commit or roll back here.
    """

    def __init__(self, dialect: str, connection: Any):
        self.dialect = dialect
        self.connection = connection

    @contextmanager
    def connect(self) -> Iterator[Any]:
        yield self.connection

    transaction = connect

    def close(self) -> None:
        pass


class Goals:
    def __init__(self, db: DatabasePool):
        self.db = db

    def list_for(self, user_id: int) -> list[Goal]:
        if not module_allowed(self.db, user_id):
            return []
        teams = [t["team_id"] for t in list_my_teams(self.db, user_id)]
        placeholders = ", ".join("?" for _ in teams) or "NULL"
        with self.db.connect() as conn:
            rows = conn.execute(
                _SELECT
                + " AND ((g.user_group_id IS NULL AND o.owner_id=?) "
                + f"OR g.user_group_id IN ({placeholders})) ORDER BY g.id DESC",
                (user_id, *teams),
            ).fetchall()
        return [_goal(r) for r in rows if task_scope_visible(user_id, r)]

    def read(self, user_id: int, group_id: str, *, include_archived: bool = False) -> Goal:
        if not module_allowed(self.db, user_id):
            raise _forbidden()
        with self.db.connect() as conn:
            select = _HISTORY if include_archived else _SELECT
            row = conn.execute(select + " AND o.group_id=?", (group_id,)).fetchone()
        if not row:
            raise _forbidden()
        assert_group_team_access(self.db, user_id, row)
        goal = _goal(row)
        if goal.archived_at is not None and (
            not goal.plan.personal_chat or goal.owner_id != user_id or goal.revoked
        ):
            raise _forbidden()
        return goal

    def inspect(self, user_id: int, group_id: str) -> Goal:
        """Expose the current plan without rewriting the original intake or replay state."""
        goal = self.read(user_id, group_id)
        if (
            goal.revoked
            or not goal.plan.personal_chat
            or "adaptive_decomposition" not in goal.plan.reasons
        ):
            return goal
        with self.db.connect() as conn:
            raw = ControlRepo(conn, self.db.dialect).current("local", "team_task", group_id)
            if raw:
                snap = State.model_validate_json(raw).view
                if snap.target_id != group_id or snap.target_type != "team_task":
                    raise _forbidden()
                goal.plan.nodes = resolve_nodes(goal.plan, snap, control_outputs(snap, conn))
        return goal

    def allows(self, user_id: int, group_id: str, action: str) -> bool:
        try:
            goal = self.read(user_id, group_id)
        except OctopError:
            return False
        if action == "read":
            return True
        if action in {"stop", "finish", "recover", "reconcile"}:
            return user_id == goal.owner_id
        if goal.revoked:
            return False
        if action in {"confirm_prototype", "confirm_decision", "accept_delivery"}:
            return user_id == goal.plan.decider
        if action in {"reply", "reject"}:
            return user_id in {goal.owner_id, goal.plan.decider}
        return user_id == goal.owner_id and action in {
            "append",
            "pause",
            "resume",
            "create",
            "execute",
            "request",
            "write_output",
            "complete",
            "authorize_execution",
            "goal",
            "draft",
            "prototype_draft",
            "review",
            "verify",
            "evidence",
            "contract",
        }

    def previous_personal_job(self, owner: int, request: PersonalChatGoal) -> str | None:
        """Receipt retries must not probe or charge a second time."""
        with self.db.connect() as conn:
            prior = conn.execute(
                _HISTORY + " AND o.owner_id=? AND o.command_id=?", (owner, request.command_id)
            ).fetchone()
        if not prior:
            return None
        if prior["archived_at"] is not None:
            raise ControlError("stale")
        if prior["digest"] != hashlib.sha256(request.model_dump_json().encode()).hexdigest():
            raise OctopError(ErrorCode.THREAD_TURN_ACTIVE, "Conflicting goal", status=409)
        return str(prior["group_id"])

    def intake(
        self,
        actor: Principal,
        request: NewGoal,
        *,
        bind_personal_chat: Callable[[DatabasePool, Goal], None] | None = None,
        project_engine: ProjectEngine | None = None,
    ) -> Snapshot:
        """Desktop-only intake. A receipt conflict must also roll back the new goal."""
        if actor.device_id or actor.computer_id != "local":
            raise _forbidden()
        with self.db.transaction() as conn:
            pool = IntakeTransaction(self.db.dialect, conn)
            goals = Goals(pool)
            # Only a server-validated assistant thread can opt into personal delivery.
            goal = goals.create(
                actor.user_id,
                request,
                personal_chat=bind_personal_chat is not None,
                project_engine=project_engine,
            )

            def allows(caller: Principal, typ: str, gid: str, action: str) -> bool:
                return (
                    caller == actor
                    and typ == "team_task"
                    and gid == goal.group_id
                    and goals.allows(caller.user_id, gid, action)
                )

            snap = RunControl(pool, allows).create(
                actor,
                "team_task",
                goal.group_id,
                command_id=request.command_id,
                text=request.intent.goal,
                conn=conn,
            )
            if bind_personal_chat is not None:
                bind_personal_chat(pool, goal)
            elif request.chat_source is not None:
                request.chat_source.bind(conn, actor.user_id, goal.group_id, controlled=True)
            return snap

    def create(
        self,
        user_id: int,
        request: NewGoal,
        *,
        personal_chat: bool = False,
        project_engine: ProjectEngine | None = None,
    ) -> Goal:
        if not module_allowed(self.db, user_id):
            raise _forbidden()
        db = self.db
        execution = request.execution if isinstance(request, PersonalChatGoal) else None
        if execution and (not personal_chat or (execution.external and not external_allowed(db))):
            raise _forbidden()
        team = None if personal_chat else resolve_active_team_id(db, user_id, request.team_id)
        decider = request.decider_id or user_id
        if decider != user_id and (
            not team
            or request.intent.visibility == "private"
            or decider not in same_team_user_ids(db, user_id, team)
            or not module_allowed(db, decider)
        ):
            raise _forbidden()
        for source in request.intent.source_ids:
            row = get_code_source_row(db, user_id, source, team_id=team)
            if row["user_group_id"] != team or (not team and row["created_by"] != user_id):
                raise _forbidden()
            if (
                request.intent.source_permissions.get(source) == "write"
                and row["source_type"] != "local_dir"
            ):
                raise OctopError(
                    ErrorCode.SLASH_BAD_ARGS,
                    "only local_dir sources support write authorization",
                    status=400,
                )
        bound = bool(
            isinstance(request, PersonalChatGoal)
            and request.require_experts
            and request.execution.mode == "auto"
            and not request.execution.external
            and not request.execution.has_workspace
        )
        workspace_engine = None
        if isinstance(request, PersonalChatGoal) and request.execution.has_workspace:
            workspace_engine = request.workspace_engine
            if not workspace_engine:
                raise ControlError("model_unavailable")
            workspace_engine.check(db)
        leader = (
            workspace_engine.runner if workspace_engine else chief_runner(db) if bound else None
        )
        if leader and not external_allowed(db):
            raise ControlError("external_forbidden")
        try:
            plan = route(
                request.intent,
                owner=user_id,
                team=team,
                decider=decider,
                personal_chat=personal_chat,
                execution=execution,
                experts=personal_experts(
                    db,
                    user_id,
                    bound=bound,
                    default_runner=leader,
                    source_thread=request.source_thread
                    if isinstance(request, PersonalChatGoal)
                    else "",
                )
                if personal_chat and execution and not execution.external
                else [],
                context_bytes=len((request.materials + request.criteria).encode()),
            )
        except ValueError as exc:
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, str(exc), status=400) from exc
        if isinstance(request, PersonalChatGoal):
            plan.parent_task_id = request.parent_task_id
            plan.original_text = request.original_text
        plan.chief_runner = leader
        plan.workspace_engine = workspace_engine
        if isinstance(request, PersonalChatGoal) and request.execution.has_workspace:
            assigned = request.resolve_mounts(db, user_id)
            if len(assigned) == 1:
                plan.workspace_grant = assigned[0]
            else:
                plan.workspace_grants = assigned
        if bound and len(plan.experts) == 1 and plan.experts[0].own_thread:
            # This private self-assignment has no team role. Keep its prompt
            # out of group metadata and never add it to the general picker.
            expert = plan.experts[0]
            if plan.agents != [expert.agent_id] or plan.strategy != "single":
                raise ControlError("expert_unavailable")
            roles = [
                normalize_stored_role_entry(
                    {"agent_id": expert.agent_id, "name": expert.name, "role_slot": "executor"}, 0
                )
            ]
        else:
            roles = resolve_pipeline_roles(
                db, user_id, plan.agents, team_id=team, personal_scope=personal_chat
            )
        digest = hashlib.sha256(request.model_dump_json().encode()).hexdigest()
        scope_key = f"team:{team}" if team else f"user:{user_id}"
        project_id = request.project_id
        if personal_chat:
            scope_key = f"xiao-o:{user_id}"
            project_id = "xiao-o"
        gid = "group_" + new_ulid().lower()
        now = int(time.time())
        with db.transaction() as conn:
            if db.dialect == "postgresql":
                conn.execute("SELECT id FROM users WHERE id=? FOR UPDATE", (user_id,))
            prior = conn.execute(
                _HISTORY + " AND o.owner_id=? AND o.command_id=?", (user_id, request.command_id)
            ).fetchone()
            if prior:
                if prior["archived_at"] is not None:
                    raise ControlError("stale")
                if digest != prior["digest"]:
                    raise OctopError(ErrorCode.THREAD_TURN_ACTIVE, "Conflicting goal", status=409)
                assert_group_team_access(db, user_id, prior)
                return _goal(prior)
            if project_engine:
                project_engine.check(db)
                if personal_chat or project_engine.runner != request.intent.project_runner:
                    raise ControlError("external_forbidden")
                plan.project_engine = project_engine
            conn.execute(
                """INSERT INTO organization_workspaces(workspace_id,scope_key,project_id,created_at)
                         VALUES(?,?,?,?) ON CONFLICT(scope_key,project_id) DO NOTHING""",
                (new_ulid(), scope_key, project_id, now),
            )
            wid = conn.execute(
                "SELECT workspace_id FROM organization_workspaces WHERE scope_key=? AND project_id=?",
                (scope_key, project_id),
            ).fetchone()["workspace_id"]
            title = request.intent.goal.splitlines()[0][:80]
            conn.execute(
                """INSERT INTO bot_groups(group_id,user_id,creator_user_id,approver_user_id,name,
                         admin_id,member_ids,reply_mode,goal,memory,created_at,project_id,pipeline_stage,
                         group_kind,user_group_id,pipeline_roles_json,control_scope)
                         VALUES(?,?,?,?,?,?,?,'admin_first',?,?,?,?,'need_info','task',?,?,?)""",
                (
                    gid,
                    user_id,
                    user_id,
                    decider,
                    title,
                    plan.agents[0],
                    json.dumps(plan.agents),
                    json.dumps(
                        {"goal": request.intent.goal, "criteria": request.criteria},
                        ensure_ascii=False,
                    ),
                    request.materials,
                    now,
                    project_id,
                    team,
                    json.dumps(roles, ensure_ascii=False),
                    plan.visibility,
                ),
            )
            conn.execute(
                """INSERT INTO organization_goals(group_id,workspace_id,owner_id,command_id,digest,plan_json,created_at)
                         VALUES(?,?,?,?,?,?,?)""",
                (gid, wid, user_id, request.command_id, digest, plan.model_dump_json(), now),
            )
            for source in dict.fromkeys(request.intent.source_ids):
                conn.execute(
                    "INSERT INTO organization_resources(group_id,source_id,allowed_action) VALUES(?,?,?)",
                    (gid, source, request.intent.source_permissions.get(source, "read")),
                )
            return _goal(conn.execute(_SELECT + " AND o.group_id=?", (gid,)).fetchone())
