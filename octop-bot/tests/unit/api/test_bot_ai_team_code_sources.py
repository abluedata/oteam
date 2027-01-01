"""Unit & HTTP integration tests for AI Team project code sources and task code binding."""

from __future__ import annotations

import pathlib
import subprocess
import tempfile
from collections.abc import Iterable, Iterator
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from octop.api.app import _install_exception_handlers
from octop.api.deps import current_user, get_server
from octop.api.routers import bot_ai_team
from octop.infra.bot_groups import ai_team_domain as ai_team
from octop.infra.bot_groups.ai_team_domain.code_sources import (
    build_code_context_prompt_block,
    normalize_and_validate_branch,
    normalize_and_validate_git_url,
    normalize_and_validate_subdirectory,
    refresh_task_code_snapshot_async,
)
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.users import UserRepo
from octop.infra.users.identity import User
from octop.infra.users.permissions import BASELINE_PERMISSIONS


def _make_user(
    uid: int,
    username: str,
    role: str = "user",
    permissions: Iterable[str] | None = None,
) -> User:
    return User(
        id=uid,
        username=username,
        role=role,
        display_name=username,
        permissions=frozenset(BASELINE_PERMISSIONS if permissions is None else permissions),
        locale="zh-CN",
    )


@pytest.fixture()
def code_sources_api_env() -> Iterator[tuple[TestClient, dict[str, User], SqlitePool]]:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "code_sources.db")
        try:
            run_migrations(pool)
            # Re-run to verify v33 migration idempotency
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            users_map = {u["username"]: u for u in ai_team.list_demo_users(pool)}
            state: dict[str, User] = {
                "current": _make_user(users_map["xiaoli"]["id"], "xiaoli", "admin"),
            }
            admin_user = state["current"]
            member_user = _make_user(users_map["xiaozhang_demo"]["id"], "xiaozhang_demo", "user")
            UserRepo(pool).set_permissions(member_user.id, list(member_user.permissions))
            ext_user = _make_user(users_map["wang_external"]["id"], "wang_external", "user")

            app = FastAPI()
            _install_exception_handlers(app)
            app.include_router(bot_ai_team.router, prefix="/api/octop-bot")
            app.dependency_overrides[get_server] = lambda: SimpleNamespace(
                services=SimpleNamespace(db=pool, user_policy_repo=None),
                config=None,
                app_runtime=None,
            )
            app.dependency_overrides[current_user] = lambda: state["current"]

            with TestClient(app) as client:
                yield (
                    client,
                    {"admin": admin_user, "member": member_user, "ext": ext_user, "state": state},
                    pool,
                )
        finally:
            pool.close()


def _init_sample_git_repo(repo_dir: pathlib.Path) -> None:
    repo_dir.mkdir(parents=True, exist_ok=True)
    (repo_dir / "README.md").write_text("# Sample Repo\nDemo service code.\n", encoding="utf-8")
    (repo_dir / "src").mkdir(exist_ok=True)
    (repo_dir / "src" / "main.py").write_text("print('hello')\n", encoding="utf-8")
    subprocess.run(["git", "init", "-b", "main"], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(
        ["git", "config", "user.email", "dev@example.com"],
        cwd=repo_dir,
        check=True,
        capture_output=True,
    )
    subprocess.run(
        ["git", "config", "user.name", "Dev"],
        cwd=repo_dir,
        check=True,
        capture_output=True,
    )
    subprocess.run(["git", "add", "."], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(
        ["git", "commit", "-m", "feat: init sample repo"],
        cwd=repo_dir,
        check=True,
        capture_output=True,
    )


def test_validation_guards_reject_unsafe_urls_branches_and_subdirs() -> None:
    assert (
        normalize_and_validate_git_url("https://github.com/org/oteam.git")
        == "https://github.com/org/oteam.git"
    )
    assert (
        normalize_and_validate_git_url("git@github.com:org/oteam.git")
        == "git@github.com:org/oteam.git"
    )
    for bad_url in (
        "https://user:secret@github.com/org/repo.git",
        "file:///etc/passwd",
        "ext::sh -c whoami",
        "--upload-pack=evil",
        "not a url",
    ):
        with pytest.raises(ValueError):
            normalize_and_validate_git_url(bad_url)

    assert normalize_and_validate_subdirectory("octop-bot\\dashboard/") == "octop-bot/dashboard"
    for bad_sub in ("../secret", "a/../../b", "C:/windows", "-flag"):
        with pytest.raises(ValueError):
            normalize_and_validate_subdirectory(bad_sub)

    assert normalize_and_validate_branch("feature/code-picker") == "feature/code-picker"
    for bad_branch in ("-bad", "main..dev", "bad name", "refs/foo.lock"):
        with pytest.raises(ValueError):
            normalize_and_validate_branch(bad_branch)


def test_git_source_crud_credential_redaction_and_team_isolation(
    code_sources_api_env: tuple[TestClient, dict[str, User], SqlitePool],
) -> None:
    client, ctx, pool = code_sources_api_env
    ctx["state"]["current"] = ctx["member"]

    # Regular team member can register a Git code source with sealed credential
    created = client.post(
        "/api/octop-bot/ai-team/code-sources",
        json={
            "name": "积分服务后端",
            "source_type": "git",
            "location": "https://github.com/org/points-api.git",
            "default_branch": "main",
            "subdirectory": "services/points",
            "credential": "ghp_super_secret_token_123",
        },
    )
    assert created.status_code == 200, created.text
    body = created.json()
    assert body["name"] == "积分服务后端"
    assert body["has_credential"] is True
    assert "ghp_super_secret_token_123" not in created.text
    sid = body["source_id"]

    # Stored credential in DB must not be raw plaintext
    with pool.connect() as conn:
        raw_enc = conn.execute(
            "SELECT credential_enc FROM ai_team_code_sources WHERE source_id = ?", (sid,)
        ).fetchone()["credential_enc"]
    assert raw_enc and raw_enc != "ghp_super_secret_token_123"

    # Same-team admin sees the source; external team member does NOT
    ctx["state"]["current"] = ctx["admin"]
    listed = client.get("/api/octop-bot/ai-team/code-sources")
    assert listed.status_code == 200
    assert any(item["source_id"] == sid for item in listed.json()["items"])
    assert listed.json()["capabilities"]["can_browse_server_dir"] is True

    ctx["state"]["current"] = ctx["ext"]
    ext_list = client.get("/api/octop-bot/ai-team/code-sources")
    assert ext_list.status_code == 200
    assert all(item["source_id"] != sid for item in ext_list.json()["items"])
    assert ext_list.json()["capabilities"]["can_browse_server_dir"] is False

    # External member cannot bind another team's code source when creating a task
    bad_task = client.post(
        "/api/octop-bot/ai-team/tasks",
        json={"name": "越权绑定测试", "goal": "测试跨团队隔离", "code_source_id": sid},
    )
    assert bad_task.status_code == 404

    # Creator can update and clear credential
    ctx["state"]["current"] = ctx["member"]
    patched = client.patch(
        f"/api/octop-bot/ai-team/code-sources/{sid}",
        json={"default_branch": "develop", "clear_credential": True},
    )
    assert patched.status_code == 200
    assert patched.json()["default_branch"] == "develop"
    assert patched.json()["has_credential"] is False

    # Non-admin cannot register a server_dir source
    forbidden_server = client.post(
        "/api/octop-bot/ai-team/code-sources",
        json={"name": "服务器目录", "source_type": "server_dir", "location": "/tmp"},
    )
    assert forbidden_server.status_code == 403


@pytest.mark.asyncio
async def test_local_git_probe_task_binding_redaction_and_snapshot(
    code_sources_api_env: tuple[TestClient, dict[str, User], SqlitePool],
    tmp_path: pathlib.Path,
) -> None:
    client, ctx, pool = code_sources_api_env
    repo_dir = tmp_path / "demo-service"
    _init_sample_git_repo(repo_dir)

    # Admin probes and registers as server_dir
    ctx["state"]["current"] = ctx["admin"]
    probed = client.post(
        "/api/octop-bot/ai-team/code-sources/probe",
        json={"source_type": "server_dir", "location": str(repo_dir)},
    )
    assert probed.status_code == 200, probed.text
    pdata = probed.json()
    assert pdata["ok"] is True
    assert pdata["is_git_repo"] is True
    assert pdata["default_branch"] == "main"
    assert "main" in pdata["branches"]
    assert pdata["head_commit"]
    assert "README.md" in pdata["top_entries"]

    created = client.post(
        "/api/octop-bot/ai-team/code-sources",
        json={
            "name": "示例研发仓库",
            "source_type": "server_dir",
            "location": str(repo_dir),
            "default_branch": "main",
        },
    )
    assert created.status_code == 200, created.text
    sid = created.json()["source_id"]

    # Non-admin member sees project name & masked location_display, never raw server path
    ctx["state"]["current"] = ctx["member"]
    member_sources = client.get("/api/octop-bot/ai-team/code-sources").json()["items"]
    row = next(item for item in member_sources if item["source_id"] == sid)
    assert row["location"] == ""
    assert row["location_display"].startswith("服务器目录")
    assert str(tmp_path).replace("\\", "/") not in row["location_display"]

    # Create task without code source (e.g. PM creates task), then collaborator developer binds it
    ctx["state"]["current"] = ctx["admin"]
    task_res = client.post(
        "/api/octop-bot/ai-team/tasks",
        json={"name": "简短标题", "goal": "短"},
    )
    assert task_res.status_code == 200, task_res.text
    gid = task_res.json()["group"]["group_id"]
    assert task_res.json()["group"]["code_source"] is None

    # Collaborator binds code project & subdirectory on the task
    ctx["state"]["current"] = ctx["member"]
    bound = client.put(
        f"/api/octop-bot/ai-team/tasks/{gid}/code-source",
        json={"code_source_id": sid, "code_branch": "main", "code_subdirectory": "src"},
    )
    assert bound.status_code == 200, bound.text
    cs = bound.json()["group"]["code_source"]
    assert cs["source_id"] == sid
    assert cs["branch"] == "main"
    assert cs["subdirectory"] == "src"
    assert cs["task_branch"].startswith("oteam/task-")
    assert cs["location"] == ""
    assert cs["sync_status"] == "ready"
    assert cs["head_commit"]

    # Verify prompt context block actually captures repo entries & recent commit
    snap = await refresh_task_code_snapshot_async(pool, gid)
    prompt_block = build_code_context_prompt_block(snap)
    assert "示例研发仓库" in prompt_block
    assert "main.py" in prompt_block
    assert "feat: init sample repo" in prompt_block

    # Unbind cleanly
    unbound = client.put(
        f"/api/octop-bot/ai-team/tasks/{gid}/code-source",
        json={"code_source_id": ""},
    )
    assert unbound.status_code == 200
    assert unbound.json()["group"]["code_source"] is None


def test_seal_credential_refuses_plaintext_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    from octop.infra.bot_groups.ai_team_domain import common as common_mod

    monkeypatch.setattr(
        common_mod,
        "seal_text",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(RuntimeError("boom")),
    )
    with pytest.raises(ValueError, match="加密"):
        common_mod.seal_setting_secret(SimpleNamespace(), "secret-token", strict=True)  # type: ignore[arg-type]


def test_scan_directory_snapshot_bfs_covers_nested_java_and_subproject_manifests(
    tmp_path: pathlib.Path,
) -> None:
    from octop.infra.bot_groups.ai_team_domain.code_sources import _scan_directory_snapshot

    # Create a large sibling frontend folder plus a nested Java subproject
    web_src = tmp_path / "app-web" / "src"
    web_src.mkdir(parents=True)
    (tmp_path / "app-web" / "package.json").write_text('{"name":"app-web"}', encoding="utf-8")
    for idx in range(30):
        (web_src / f"view_{idx:02d}.vue").write_text("<template/>", encoding="utf-8")

    java_pkg = tmp_path / "app-service" / "boot-plus" / "src" / "main"
    java_pkg.mkdir(parents=True)
    (tmp_path / "app-service" / "boot-plus" / "pom.xml").write_text(
        "<project><artifactId>boot-plus</artifactId></project>", encoding="utf-8"
    )
    (java_pkg / "App.java").write_text("class App {}", encoding="utf-8")

    snap = _scan_directory_snapshot(tmp_path)
    entries = snap["entries"]
    manifest_files = [m["file"] for m in snap["manifests"]]
    assert "app-service/boot-plus/src/main/" in entries
    assert "app-service/boot-plus/pom.xml" in manifest_files
    assert "app-web/package.json" in manifest_files
