"""Live goal-scoped repository grants, approval requests and file manifests."""

from __future__ import annotations

import time
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.run_control import ControlError
from octop.infra.utils.ulid import new_ulid

from .goals import Goal, Goals, IntakeTransaction
from .policy import Authorization, can_act, repo_authorization
from .repo_files import InvalidRepoPath, apply_change, relative_path, repo_target


class DelegationLink(BaseModel):
    model_config = ConfigDict(extra="forbid")
    parent_agent_id: str
    child_agent_id: str
    actions: list[Literal["read", "write"]]
    source_ids: list[str]
    expires_at: int | None = None
    revoked: bool = False


class RepoWriteRecord(BaseModel):
    write_id: str
    group_id: str
    run_id: str
    step_id: str
    source_id: str
    agent_id: str
    actor_user_id: int
    rel_path: str
    operation: Literal["create", "update", "delete"]
    before_sha256: str
    after_sha256: str
    bytes_written: int
    created_at: int


class WritePermissionRequest(BaseModel):
    request_id: str
    group_id: str
    run_id: str
    source_id: str
    source_name: str = ""
    agent_id: str
    rel_path: str
    reason: str
    status: Literal["pending", "approved", "rejected", "revoked"]
    decided_by: int | None = None
    created_at: int
    decided_at: int | None = None


class RepoGrantItem(BaseModel):
    source_id: str
    name: str
    source_type: str
    allowed_action: Literal["read", "write"]
    revoked: bool
    revoked_at: int | None = None
    write_count: int = 0
    writes: list[RepoWriteRecord] = Field(default_factory=list)


class RepoGrantsOverview(BaseModel):
    group_id: str
    goal_revoked: bool
    repos: list[RepoGrantItem]
    pending_requests: list[WritePermissionRequest]


class RepoRevokeReceipt(BaseModel):
    group_id: str
    source_id: str
    allowed_action: Literal["read", "write"]
    revoked: bool
    revoked_at: int | None
    written_files: list[RepoWriteRecord]


class ControlledRepoWriteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_id: str = Field(min_length=1, max_length=120)
    rel_path: str = Field(min_length=1, max_length=500)
    operation: Literal["create", "update", "delete"] = "update"
    content: str = Field(default="", max_length=500_000)
    agent_id: str = Field(default="", max_length=120)
    run_id: str = Field(default="", max_length=120)
    step_id: str = Field(default="", max_length=256)
    reason: str = Field(default="", max_length=500)
    delegation_chain: list[DelegationLink] = Field(default_factory=list, max_length=8)


class RepoWriteResult(BaseModel):
    allowed: bool
    reason: Literal[
        "ok", "goal_revoked", "repo_revoked", "readonly_repo", "delegation_narrowed", "invalid_path"
    ]
    write: RepoWriteRecord | None = None
    write_request: WritePermissionRequest | None = None


@contextmanager
def _transaction(db: DatabasePool, uid: int, gid: str) -> Iterator[tuple[Any, Goal]]:
    with db.transaction() as c:
        if db.dialect == "postgresql":
            # Serialize grant changes, manifests and the existing whole-goal revoke.
            c.execute("SELECT group_id FROM organization_goals WHERE group_id=? FOR UPDATE", (gid,))
        yield c, Goals(IntakeTransaction(db.dialect, c)).read(uid, gid)


def _source(c: Any, dialect: str, goal: Goal, source_id: str) -> Any:
    sql = """SELECT r.allowed_action,r.revoked_at,s.source_type,s.name,s.location,
                    s.subdirectory,s.user_group_id,s.created_by FROM organization_resources r
             JOIN ai_team_code_sources s ON s.source_id=r.source_id
             WHERE r.group_id=? AND r.source_id=?"""
    if dialect == "postgresql":
        sql += " FOR UPDATE"
    row = c.execute(sql, (goal.group_id, source_id)).fetchone()
    if not row:
        raise OctopError.localized(ErrorCode.NOT_FOUND)
    if row["user_group_id"] != goal.team_id or (
        not goal.team_id and row["created_by"] != goal.owner_id
    ):
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    return row


def _writes(c: Any, gid: str, source_id: str) -> list[RepoWriteRecord]:
    rows = c.execute(
        """SELECT * FROM organization_repo_writes WHERE group_id=? AND source_id=?
           ORDER BY created_at,id""",
        (gid, source_id),
    ).fetchall()
    return [RepoWriteRecord.model_validate(dict(row)) for row in rows]


def _pending(
    c: Any, goal: Goal, body: ControlledRepoWriteRequest, path: str, name: str, now: int
) -> WritePermissionRequest:
    row = c.execute(
        """SELECT * FROM organization_write_requests WHERE group_id=? AND source_id=?
           AND rel_path=? AND status='pending' ORDER BY id LIMIT 1""",
        (goal.group_id, body.source_id, path),
    ).fetchone()
    if not row:
        row = c.execute(
            """INSERT INTO organization_write_requests
               (request_id,group_id,run_id,source_id,agent_id,rel_path,reason,status,created_at)
               VALUES(?,?,?,?,?,?,?,'pending',?) RETURNING *""",
            (
                new_ulid(),
                goal.group_id,
                body.run_id,
                body.source_id,
                body.agent_id,
                path,
                body.reason,
                now,
            ),
        ).fetchone()
    return WritePermissionRequest.model_validate({**dict(row), "source_name": name})


def _delegations(body: ControlledRepoWriteRequest) -> list[Authorization]:
    links = body.delegation_chain
    return [
        Authorization(
            actions=frozenset(link.actions),
            resources=frozenset(link.source_ids),
            expires_at=link.expires_at,
            revoked=link.revoked
            or not link.child_agent_id
            or not link.parent_agent_id
            or (idx > 0 and links[idx - 1].child_agent_id != link.parent_agent_id)
            or (
                idx == len(links) - 1
                and bool(body.agent_id)
                and body.agent_id != link.child_agent_id
            ),
        )
        for idx, link in enumerate(links)
    ]


def controlled_repo_write(
    db: DatabasePool, user_id: int, group_id: str, body: ControlledRepoWriteRequest
) -> RepoWriteResult:
    try:
        with ExitStack() as files, _transaction(db, user_id, group_id) as (c, goal):
            return _write(files, c, db.dialect, goal, user_id, body)
    except FileExistsError as exc:
        raise ControlError("conflict") from exc
    except (InvalidRepoPath, NotADirectoryError, IsADirectoryError):
        # An unsafe entry discovered while publishing also rolls back its manifest.
        return RepoWriteResult(allowed=False, reason="invalid_path")


def _write(
    files: ExitStack,
    c: Any,
    dialect: str,
    goal: Goal,
    user_id: int,
    body: ControlledRepoWriteRequest,
) -> RepoWriteResult:
    # Only the owner can dispatch work. Agent IDs supplied by this desktop are audit
    # data and attenuation constraints, never credentials granting a viewer write access.
    if user_id != goal.owner_id:
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    if goal.revoked:
        return RepoWriteResult(allowed=False, reason="goal_revoked")
    row = _source(c, dialect, goal, body.source_id)
    target = None
    path = relative_path(body.rel_path)
    if row["source_type"] == "local_dir":
        target = repo_target(row["location"], row["subdirectory"], path)
    now = int(time.time())
    revoked = row["revoked_at"] is not None
    grant = repo_authorization(body.source_id, row["allowed_action"], goal.revoked or revoked)
    if not can_act("write", body.source_id, [grant, *_delegations(body)], now) or target is None:
        if body.delegation_chain:
            return RepoWriteResult(allowed=False, reason="delegation_narrowed")
        return RepoWriteResult(
            allowed=False,
            reason="repo_revoked" if revoked else "readonly_repo",
            write_request=_pending(c, goal, body, path.as_posix(), row["name"], now),
        )
    change = files.enter_context(apply_change(*target, body.operation, body.content))
    record = RepoWriteRecord(
        write_id=new_ulid(),
        group_id=goal.group_id,
        run_id=body.run_id,
        step_id=body.step_id,
        source_id=body.source_id,
        agent_id=body.agent_id
        or (body.delegation_chain[-1].child_agent_id if body.delegation_chain else ""),
        actor_user_id=user_id,
        rel_path=path.as_posix(),
        operation=body.operation,
        before_sha256=change.before_sha256,
        after_sha256=change.after_sha256,
        bytes_written=change.bytes_written,
        created_at=now,
    )
    values = record.model_dump()
    c.execute(
        f"INSERT INTO organization_repo_writes ({','.join(values)}) VALUES ({','.join('?' for _ in values)})",
        tuple(values.values()),
    )
    return RepoWriteResult(allowed=True, reason="ok", write=record)


def list_repo_grants(db: DatabasePool, user_id: int, group_id: str) -> RepoGrantsOverview:
    with _transaction(db, user_id, group_id) as (c, goal):
        rows = c.execute(
            """SELECT r.*,COALESCE(s.name,'') AS name,COALESCE(s.source_type,'') AS source_type
               FROM organization_resources r LEFT JOIN ai_team_code_sources s ON s.source_id=r.source_id
                 AND (s.user_group_id=? OR (s.user_group_id IS NULL AND ?=1 AND s.created_by=?))
               WHERE group_id=? ORDER BY r.source_id""",
            (goal.team_id, int(goal.team_id is None), goal.owner_id, group_id),
        ).fetchall()
        repos = []
        names = {}
        for row in rows:
            sid = row["source_id"]
            names[sid] = row["name"]
            writes = _writes(c, group_id, sid)
            repos.append(
                RepoGrantItem(
                    **dict(row),
                    revoked=row["revoked_at"] is not None,
                    write_count=len(writes),
                    writes=writes,
                )
            )
        pending = [
            WritePermissionRequest(**dict(row), source_name=names.get(row["source_id"], ""))
            for row in c.execute(
                """SELECT * FROM organization_write_requests WHERE group_id=? AND status='pending'
                   ORDER BY created_at,id""",
                (group_id,),
            ).fetchall()
        ]
        return RepoGrantsOverview(
            group_id=group_id, goal_revoked=goal.revoked, repos=repos, pending_requests=pending
        )


def revoke_repo_write(
    db: DatabasePool, user_id: int, group_id: str, source_id: str, *, revoke_read: bool = False
) -> RepoRevokeReceipt:
    with _transaction(db, user_id, group_id) as (c, goal):
        if user_id != goal.owner_id:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        now = int(time.time())
        row = c.execute(
            """UPDATE organization_resources SET allowed_action='read', revoked_at=COALESCE(revoked_at,?)
               WHERE group_id=? AND source_id=? RETURNING revoked_at""",
            (now if revoke_read else None, group_id, source_id),
        ).fetchone()
        if row is None:
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        c.execute(
            """UPDATE organization_write_requests SET status='revoked',decided_by=?,decided_at=?
               WHERE group_id=? AND source_id=? AND status='pending'""",
            (user_id, now, group_id, source_id),
        )
        return RepoRevokeReceipt(
            group_id=group_id,
            source_id=source_id,
            allowed_action="read",
            revoked=row["revoked_at"] is not None,
            revoked_at=row["revoked_at"],
            written_files=_writes(c, group_id, source_id),
        )


def decide_write_request(
    db: DatabasePool, user_id: int, group_id: str, request_id: str, *, approve: bool
) -> WritePermissionRequest:
    with _transaction(db, user_id, group_id) as (c, goal):
        if goal.revoked or user_id not in {goal.owner_id, goal.plan.decider}:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        row = c.execute(
            """SELECT r.source_id,r.status,COALESCE(s.name,'') AS source_name
               FROM organization_write_requests r LEFT JOIN ai_team_code_sources s ON s.source_id=r.source_id
                 AND (s.user_group_id=? OR (s.user_group_id IS NULL AND ?=1 AND s.created_by=?))
               WHERE r.group_id=? AND r.request_id=?""",
            (goal.team_id, int(goal.team_id is None), goal.owner_id, group_id, request_id),
        ).fetchone()
        if not row:
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        if row["status"] != "pending":
            raise ControlError("conflict")
        if approve:
            source = _source(c, db.dialect, goal, row["source_id"])
            if source["source_type"] != "local_dir" or source["revoked_at"] is not None:
                raise ControlError("conflict")
            c.execute(
                "UPDATE organization_resources SET allowed_action='write' WHERE group_id=? AND source_id=?",
                (group_id, row["source_id"]),
            )
        updated = c.execute(
            """UPDATE organization_write_requests SET status=?,decided_by=?,decided_at=?
               WHERE group_id=? AND request_id=? RETURNING *""",
            (
                "approved" if approve else "rejected",
                user_id,
                int(time.time()),
                group_id,
                request_id,
            ),
        ).fetchone()
        return WritePermissionRequest(**dict(updated), source_name=row["source_name"])
