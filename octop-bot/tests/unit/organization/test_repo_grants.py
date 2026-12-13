"""Real HTTP authorization decisions, on-disk effects and durable repository manifests."""

import hashlib
import sqlite3
import sys

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from pydantic import ValidationError

from octop.api.deps import current_user
from octop.api.routers.organization import router
from octop.infra.bot_groups import ai_team_domain as team
from octop.infra.bot_groups.ai_team_domain.isolation import list_my_teams
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.errors import OctopError
from octop.infra.organization.goals import NewGoal
from octop.infra.organization.policy import resource_refs
from octop.infra.organization.repo_grants import ControlledRepoWriteRequest, controlled_repo_write
from octop.infra.organization.routing import Intent, route
from octop.infra.remote_access.adapter import ControlAdapter
from octop.infra.users.identity import User


@pytest.fixture
def repos(tmp_path):
    db = SqlitePool(tmp_path / "control.db")
    try:
        run_migrations(db)
        team.ensure_demo_seeded(db)
        with db.transaction() as conn:
            conn.execute("UPDATE users SET permissions=?", ('["octop_bot"]',))
            users = dict(conn.execute("SELECT username,id FROM users").fetchall())
        owner = users["xiaoli"]
        tid = list_my_teams(db, owner)[0]["team_id"]
        with db.transaction() as conn:
            for name in ("frontend", "backend", "shared"):
                (tmp_path / name).mkdir()
                conn.execute(
                    """INSERT INTO ai_team_code_sources
                       (source_id,name,user_group_id,source_type,location,created_by,created_at,updated_at)
                       VALUES (?,?,?,'local_dir',?,?,0,0)""",
                    (name, name.title(), tid, str(tmp_path / name), owner),
                )
        runs = ControlAdapter(db)
        goal = NewGoal(
            command_id="stage3",
            intent=Intent(
                goal="Ship",
                source_ids=["frontend", "backend", "shared"],
                source_permissions={"frontend": "write", "shared": "write"},
            ),
            decider_id=users["xiaozhang_demo"],
        )
        snap = runs.org.goals.intake(runs.org.principal(owner), goal)
        app = FastAPI()
        app.state.remote_runs = runs
        app.include_router(router, prefix="/api/organization")

        def identity(request: Request):
            name = request.headers.get("x-user", "xiaoli")
            return User(users[name], name, "user", None, permissions=["octop_bot"])

        @app.exception_handler(OctopError)
        async def handle_error(_request: Request, exc: OctopError):
            return JSONResponse(exc.to_envelope(), status_code=exc.status)

        app.dependency_overrides[current_user] = identity
        with TestClient(app) as client:
            yield client, f"/api/organization/goals/{snap.target_id}", runs, snap, users
    finally:
        db.close()


def write(repos, source, path, **kwargs):
    client, url, _, snap, _ = repos
    response = client.post(
        url + "/resources/write",
        json={
            "source_id": source,
            "rel_path": path,
            "content": "内容\n",
            "run_id": snap.run_id,
            **kwargs,
        },
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_cross_repo_writes_and_owner_decider_escalation(repos, tmp_path):
    client, url, _, snap, users = repos
    created = write(
        repos, "frontend", "app.ts", operation="create", agent_id="lead", step_id="edit"
    )
    record = created["write"]
    data = (tmp_path / "frontend" / "app.ts").read_bytes()
    assert data == "内容\n".encode()
    assert created["allowed"] and record == {
        "write_id": record["write_id"],
        "created_at": record["created_at"],
        "group_id": snap.target_id,
        "run_id": snap.run_id,
        "step_id": "edit",
        "source_id": "frontend",
        "agent_id": "lead",
        "actor_user_id": users["xiaoli"],
        "operation": "create",
        "rel_path": "app.ts",
        "before_sha256": "",
        "after_sha256": hashlib.sha256(data).hexdigest(),
        "bytes_written": len(data),
    }
    denied = write(repos, "backend", "server.py", reason="需要同步接口")
    pending = denied["write_request"]
    assert not denied["allowed"] and denied["reason"] == "readonly_repo"
    assert pending["status"] == "pending" and pending["source_name"] == "Backend"
    assert pending["reason"] == "需要同步接口"
    assert (
        write(repos, "backend", "server.py")["write_request"]["request_id"] == pending["request_id"]
    )
    assert list((tmp_path / "backend").iterdir()) == []
    assert write(repos, "frontend", "styles.css")["allowed"]
    assert (tmp_path / "frontend" / "styles.css").read_bytes() == data
    decision = url + "/write-requests/" + pending["request_id"]
    headers = {"x-user": "xiaozhang_demo"}
    assert (
        client.post(decision, json={"approve": False}, headers=headers).json()["status"]
        == "rejected"
    )
    assert client.post(decision, json={"approve": True}, headers=headers).status_code == 409
    retry = write(repos, "backend", "server.py")
    assert retry["reason"] == "readonly_repo"
    decision = url + "/write-requests/" + retry["write_request"]["request_id"]
    approved = client.post(decision, json={"approve": True}, headers=headers).json()
    assert approved["status"] == "approved" and approved["decided_by"] == users["xiaozhang_demo"]
    assert write(repos, "backend", "server.py")["allowed"]
    assert (tmp_path / "backend" / "server.py").read_bytes() == data
    assert client.get(url + "/resources").json()["pending_requests"] == []


def test_delegation_cannot_regain_a_resource_or_action(repos, tmp_path):
    link = {
        "parent_agent_id": "ai-executor",
        "child_agent_id": "child",
        "actions": ["read", "write"],
        "source_ids": ["frontend", "backend"],
    }
    grandchild = {**link, "parent_agent_id": "child", "child_agent_id": "worker"}
    for restriction in (
        {"actions": ["read"]},
        {"source_ids": ["backend"]},
        {"expires_at": 1},
        {"revoked": True},
    ):
        denied = write(
            repos,
            "frontend",
            "denied",
            agent_id="worker",
            delegation_chain=[{**link, **restriction}, grandchild],
        )
        assert denied == {
            "allowed": False,
            "reason": "delegation_narrowed",
            "write": None,
            "write_request": None,
        }
    assert not (tmp_path / "frontend" / "denied").exists()
    denied = write(repos, "backend", "denied", agent_id="child", delegation_chain=[link])
    assert denied["reason"] == "delegation_narrowed" and denied["write_request"] is None
    assert not denied["allowed"] and not (tmp_path / "backend" / "denied").exists()
    assert write(repos, "frontend", "nested/ok", agent_id="child", delegation_chain=[link])[
        "allowed"
    ]


def test_mid_run_revocation_preserves_manifest_reads_and_other_repo(repos, tmp_path):
    client, url, runs, snap, users = repos
    writes = [write(repos, "frontend", path)["write"] for path in ("app.ts", "styles.css")]
    receipt = client.post(url + "/resources/frontend/revoke-write", json={}).json()
    assert receipt["written_files"] == writes
    assert receipt["allowed_action"] == "read" and receipt["revoked_at"] is None
    for item in receipt["written_files"]:
        assert (
            item["after_sha256"]
            == hashlib.sha256((tmp_path / "frontend" / item["rel_path"]).read_bytes()).hexdigest()
        )
    goal = runs.org.goals.read(users["xiaoli"], snap.target_id)
    with runs.org.db.connect() as conn:
        refs = {r["source_id"]: r for r in resource_refs(conn, goal)}
    assert (
        refs["frontend"]["allowed_action"] == "read" and refs["shared"]["allowed_action"] == "write"
    )
    overview = client.get(url + "/resources").json()
    front = next(r for r in overview["repos"] if r["source_id"] == "frontend")
    assert front["write_count"] == 2 and front["writes"] == writes
    denied = write(repos, "frontend", "app.ts", operation="delete")
    assert denied["reason"] == "readonly_repo" and (tmp_path / "frontend" / "app.ts").is_file()
    pending_id = denied["write_request"]["request_id"]
    receipt = client.post(
        url + "/resources/frontend/revoke-write", json={"revoke_read": True}
    ).json()
    assert receipt["revoked"] and receipt["revoked_at"] and receipt["written_files"] == writes
    with runs.org.db.connect() as conn:
        row = conn.execute(
            "SELECT status,decided_by,decided_at FROM organization_write_requests WHERE request_id=?",
            (pending_id,),
        ).fetchone()
    assert row["status"] == "revoked" and row["decided_by"] == users["xiaoli"] and row["decided_at"]
    denied = write(repos, "frontend", "blocked")
    assert denied["reason"] == "repo_revoked"
    dec = url + "/write-requests/" + denied["write_request"]["request_id"]
    assert client.post(dec, json={"approve": True}).status_code in (403, 409)
    assert write(repos, "shared", "live")["allowed"]
    assert (tmp_path / "shared" / "live").is_file()


def test_goal_revoke_blocks_every_repo_and_new_requests(repos, tmp_path):
    client, url, *_ = repos
    pending = write(repos, "backend", "blocked")["write_request"]
    assert client.post(url + "/revoke").status_code == 200
    for source in ("frontend", "backend", "shared"):
        assert write(repos, source, "blocked") == {
            "allowed": False,
            "reason": "goal_revoked",
            "write_request": None,
            "write": None,
        }
        assert list((tmp_path / source).iterdir()) == []
    assert (
        client.post(
            url + "/write-requests/" + pending["request_id"], json={"approve": True}
        ).status_code
        == 403
    )


def test_paths_are_validated_before_request_or_disk_mutation(repos, tmp_path):
    client, url, *_ = repos
    for source in ("frontend", "backend"):
        for path in (
            "../escape.txt",
            r"nested\..\escape",
            "/abs/path",
            r"C:\test",
            "C:relative",
            ".git/config",
            "nested/.GIT/config",
            "bad\0name",
        ):
            result = write(repos, source, path)
            assert result == {
                "allowed": False,
                "reason": "invalid_path",
                "write": None,
                "write_request": None,
            }
        assert list((tmp_path / source).iterdir()) == []
    assert client.get(url + "/resources").json()["pending_requests"] == []
    assert not (tmp_path / "escape.txt").exists()


def test_symlink_escape_rejected(repos, tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    try:
        (tmp_path / "frontend" / "alias").symlink_to(outside, target_is_directory=True)
    except OSError as exc:
        if sys.platform != "win32" or exc.winerror != 1314:
            raise
        import _winapi

        _winapi.CreateJunction(str(outside), str(tmp_path / "frontend" / "alias"))
    assert write(repos, "frontend", "alias/file")["reason"] == "invalid_path"
    assert list(outside.iterdir()) == []


def test_manifest_for_updates_and_deletions(repos, tmp_path):
    path = tmp_path / "frontend" / "nested" / "file"
    first = write(repos, "frontend", "nested/file", content="")["write"]
    updated = write(repos, "frontend", "nested/file", content="updated")["write"]
    assert updated["before_sha256"] == first["after_sha256"] == hashlib.sha256(b"").hexdigest()
    assert updated["after_sha256"] == hashlib.sha256(path.read_bytes()).hexdigest()
    deleted = write(repos, "frontend", "nested/file", operation="delete")["write"]
    assert deleted["before_sha256"] == updated["after_sha256"]
    assert deleted["bytes_written"] == 0 and deleted["after_sha256"] == "" and not path.exists()


@pytest.mark.parametrize("operation", ["create", "update", "delete"])
def test_manifest_commit_failure_restores_file(repos, tmp_path, operation):
    _, _, runs, snap, users = repos
    root = tmp_path / "frontend"
    path = root / "example"
    if operation != "create":
        path.write_bytes(b"original")
    db = runs.org.db
    with db.transaction() as conn:
        conn.execute("""CREATE TABLE failed_manifest (
            missing TEXT REFERENCES organization_goals(group_id) DEFERRABLE INITIALLY DEFERRED)""")
        conn.execute("""CREATE TRIGGER fail_at_commit AFTER INSERT ON organization_repo_writes
                        BEGIN INSERT INTO failed_manifest VALUES ('missing'); END""")
    body = ControlledRepoWriteRequest(
        source_id="frontend", rel_path="example", content="replacement", operation=operation
    )
    with pytest.raises(sqlite3.IntegrityError):
        controlled_repo_write(db, users["xiaoli"], snap.target_id, body)
    if operation == "create":
        assert list(root.iterdir()) == []
    else:
        assert list(root.iterdir()) == [path] and path.read_bytes() == b"original"
    with db.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM organization_repo_writes").fetchone()[0] == 0


def test_live_source_scope_and_subdirectory(repos, tmp_path):
    client, url, runs, _, users = repos
    root = tmp_path / "frontend"
    (root / "project").mkdir()
    with runs.org.db.transaction() as conn:
        conn.execute(
            "UPDATE ai_team_code_sources SET subdirectory='project' WHERE source_id='frontend'"
        )
    assert write(repos, "frontend", "notes")["write"]["rel_path"] == "notes"
    assert (root / "project" / "notes").exists() and not (root / "notes").exists()
    with runs.org.db.transaction() as conn:
        conn.execute(
            "UPDATE ai_team_code_sources SET user_group_id=NULL,created_by=? WHERE source_id='frontend'",
            (users["wang_external"],),
        )
    response = client.post(
        url + "/resources/write", json={"source_id": "frontend", "rel_path": "other"}
    )
    assert response.status_code == 403 and not (root / "project" / "other").exists()


def test_manifest_insert_failure_restores_previous_files(repos, tmp_path):
    client, url, runs, *_ = repos
    original = tmp_path / "frontend" / "existing"
    original.write_bytes(b"original")
    with runs.org.db.transaction() as conn:
        conn.execute("""CREATE TRIGGER refuse_manifest BEFORE INSERT ON organization_repo_writes
                        BEGIN SELECT RAISE(ABORT, 'manifest unavailable'); END""")
    for op, name in (("create", "new"), ("update", "existing"), ("delete", "existing")):
        with pytest.raises(sqlite3.IntegrityError, match="manifest unavailable"):
            write(repos, "frontend", name, operation=op)
        assert (
            list(original.parent.iterdir()) == [original] and original.read_bytes() == b"original"
        )
    assert all(not item["writes"] for item in client.get(url + "/resources").json()["repos"])


def test_one_typed_route_per_repo_operation():
    routes = {
        ("/goals/{group_id}/resources", "GET"): "RepoGrantsOverview",
        ("/goals/{group_id}/resources/write", "POST"): "RepoWriteResult",
        ("/goals/{group_id}/resources/{source_id}/revoke-write", "POST"): "RepoRevokeReceipt",
        ("/goals/{group_id}/write-requests/{request_id}", "POST"): "WritePermissionRequest",
    }
    for (path, method), model in routes.items():
        (route,) = [r for r in router.routes if r.path == path and method in r.methods]
        assert route.response_model.__name__ == model and route.summary


def test_acl_and_unbound_sources(repos, tmp_path):
    client, url, *_ = repos
    outsider = {"x-user": "wang_external"}
    assert client.get(url + "/resources", headers=outsider).status_code == 403
    assert (
        client.post(
            url + "/resources/write",
            json={"source_id": "frontend", "rel_path": "file"},
            headers=outsider,
        ).status_code
        == 403
    )
    assert not (tmp_path / "frontend" / "file").exists()
    assert (
        client.post(
            url + "/resources/frontend/revoke-write", json={}, headers={"x-user": "xiaozhang_demo"}
        ).status_code
        == 403
    )
    assert client.post(url + "/resources/other/revoke-write", json={}).status_code == 404
    assert client.post(url + "/write-requests/missing", json={"approve": True}).status_code == 404


def test_intake_permissions_validation_and_digest(repos):
    _, _, runs, _, users = repos
    assert "source_permissions" not in Intent(goal="old", source_permissions={}).model_dump_json()
    with pytest.raises(ValidationError, match="source permission must reference a bound source_id"):
        Intent(goal="invalid", source_permissions={"unbound": "write"})
    intent = Intent(goal="edit", source_ids=["frontend"], required_tools=["write_repo"])
    assert route(intent, owner=1, team=None, context_bytes=0).missing_tools == ["write_repo"]
    writable = intent.model_copy(update={"source_permissions": {"frontend": "write"}})
    assert route(writable, owner=1, team=None, context_bytes=0).missing_tools == []
    with runs.org.db.transaction() as conn:
        conn.execute("UPDATE ai_team_code_sources SET source_type='git' WHERE source_id='frontend'")
    with pytest.raises(OctopError, match="only local_dir") as exc:
        runs.org.goals.create(users["xiaoli"], NewGoal(command_id="git-write", intent=writable))
    assert exc.value.status == 400
