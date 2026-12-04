"""One-time grant of experts / tasks / token usage to existing accounts."""

from __future__ import annotations

import json
from pathlib import Path

from octop.infra.db.migrate import (
    _AI_TEAM_NAV_PERMISSIONS,
    _AI_TEAM_NAV_PERMISSIONS_FLAG,
    _NAV_PAGE_PERMISSIONS_FLAG,
    _PERSONALIZATION_TAB_PERMISSIONS,
    _PERSONALIZATION_TAB_PERMISSIONS_FLAG,
    _RETIRE_MYAI_PERMISSION_FLAG,
    _grant_ai_team_nav_permissions,
    _grant_default_nav_permissions,
    _grant_personalization_tab_permissions,
    _retire_myai_nav_permission,
    run_migrations,
)
from octop.infra.db.pool import SqlitePool


def _perms(pool: SqlitePool, sql: str, params: tuple[object, ...]) -> list[str]:
    with pool.connect() as conn:
        raw = conn.execute(sql, params).fetchone()[0]
    parsed = json.loads(raw)
    assert isinstance(parsed, list)
    return [str(item) for item in parsed]


def test_nav_page_permissions_are_granted_once(tmp_path: Path) -> None:
    pool = SqlitePool(tmp_path / "octop.db")
    run_migrations(pool)
    with pool.transaction() as conn:
        conn.execute(
            "DELETE FROM settings WHERE key = ?",
            (_NAV_PAGE_PERMISSIONS_FLAG,),
        )
        conn.execute(
            "INSERT INTO users(username, password_hash, role, created_at, permissions) "
            "VALUES (?, ?, 'user', 0, ?)",
            ("ada", "x", json.dumps(["channels"])),
        )
        conn.execute(
            "INSERT INTO users(username, password_hash, role, created_at, permissions) "
            "VALUES (?, ?, 'admin', 0, ?)",
            ("root", "x", "[]"),
        )
        conn.execute(
            "INSERT INTO user_role("
            "user_role_id, user_role_name, permissions, policies, created_at, updated_at"
            ") VALUES ('c_custom', 'Custom', ?, '[]', 0, 0)",
            (json.dumps(["channels"]),),
        )

    _grant_default_nav_permissions(pool)

    ada = _perms(
        pool,
        "SELECT permissions FROM users WHERE username = ?",
        ("ada",),
    )
    assert ada == ["channels", "experts", "tasks", "token_usage"]
    root = _perms(
        pool,
        "SELECT permissions FROM users WHERE username = ?",
        ("root",),
    )
    assert root == []
    custom = _perms(
        pool,
        "SELECT permissions FROM user_role WHERE user_role_id = ?",
        ("c_custom",),
    )
    assert "experts" in custom and "tasks" in custom and "token_usage" in custom
    admin_role = _perms(
        pool,
        "SELECT permissions FROM user_role WHERE user_role_id = ?",
        ("admin",),
    )
    assert admin_role == []

    with pool.transaction() as conn:
        conn.execute(
            "UPDATE users SET permissions = ? WHERE username = ?",
            (json.dumps(["channels"]), "ada"),
        )
    _grant_default_nav_permissions(pool)
    ada_again = _perms(
        pool,
        "SELECT permissions FROM users WHERE username = ?",
        ("ada",),
    )
    assert ada_again == ["channels"]


def test_personalization_tab_permissions_are_granted_once(tmp_path: Path) -> None:
    pool = SqlitePool(tmp_path / "octop.db")
    run_migrations(pool)
    with pool.transaction() as conn:
        conn.execute(
            "DELETE FROM settings WHERE key = ?",
            (_PERSONALIZATION_TAB_PERMISSIONS_FLAG,),
        )
        conn.execute(
            "INSERT INTO users(username, password_hash, role, created_at, permissions) "
            "VALUES (?, ?, 'user', 0, ?)",
            ("ada", "x", json.dumps(["channels"])),
        )
        conn.execute(
            "INSERT INTO users(username, password_hash, role, created_at, permissions) "
            "VALUES (?, ?, 'admin', 0, ?)",
            ("root", "x", "[]"),
        )

    _grant_personalization_tab_permissions(pool)

    ada = _perms(
        pool,
        "SELECT permissions FROM users WHERE username = ?",
        ("ada",),
    )
    assert ada == ["channels", *_PERSONALIZATION_TAB_PERMISSIONS]
    root = _perms(
        pool,
        "SELECT permissions FROM users WHERE username = ?",
        ("root",),
    )
    assert root == []

    with pool.transaction() as conn:
        conn.execute(
            "UPDATE users SET permissions = ? WHERE username = ?",
            (json.dumps(["channels"]), "ada"),
        )
    _grant_personalization_tab_permissions(pool)
    ada_again = _perms(
        pool,
        "SELECT permissions FROM users WHERE username = ?",
        ("ada",),
    )
    assert ada_again == ["channels"]


def test_ai_team_and_chat_nav_permissions_are_granted_once(tmp_path: Path) -> None:
    pool = SqlitePool(tmp_path / "octop.db")
    run_migrations(pool)
    with pool.transaction() as conn:
        conn.execute(
            "DELETE FROM settings WHERE key = ?",
            (_AI_TEAM_NAV_PERMISSIONS_FLAG,),
        )
        conn.execute(
            "INSERT INTO users(username, password_hash, role, created_at, permissions) "
            "VALUES (?, ?, 'user', 0, ?)",
            ("ada", "x", json.dumps(["experts"])),
        )
        conn.execute(
            "INSERT INTO users(username, password_hash, role, created_at, permissions) "
            "VALUES (?, ?, 'admin', 0, ?)",
            ("root", "x", "[]"),
        )
        conn.execute(
            "INSERT INTO user_role("
            "user_role_id, user_role_name, permissions, policies, created_at, updated_at"
            ") VALUES ('c_team', 'TeamOnly', ?, '[]', 0, 0)",
            (json.dumps(["experts"]),),
        )

    _grant_ai_team_nav_permissions(pool)

    ada = _perms(
        pool,
        "SELECT permissions FROM users WHERE username = ?",
        ("ada",),
    )
    assert ada == ["experts", *_AI_TEAM_NAV_PERMISSIONS]
    root = _perms(
        pool,
        "SELECT permissions FROM users WHERE username = ?",
        ("root",),
    )
    assert root == []
    role_perms = _perms(
        pool,
        "SELECT permissions FROM user_role WHERE user_role_id = ?",
        ("c_team",),
    )
    for key in _AI_TEAM_NAV_PERMISSIONS:
        assert key in role_perms

    with pool.transaction() as conn:
        conn.execute(
            "UPDATE users SET permissions = ? WHERE username = ?",
            (json.dumps(["octop_bot"]), "ada"),
        )
    _grant_ai_team_nav_permissions(pool)
    ada_after = _perms(
        pool,
        "SELECT permissions FROM users WHERE username = ?",
        ("ada",),
    )
    assert ada_after == ["octop_bot"]


def test_retire_myai_nav_permission_expands_legacy_grant_once(tmp_path: Path) -> None:
    pool = SqlitePool(tmp_path / "octop.db")
    run_migrations(pool)
    with pool.transaction() as conn:
        conn.execute(
            "DELETE FROM settings WHERE key = ?",
            (_RETIRE_MYAI_PERMISSION_FLAG,),
        )
        conn.execute(
            "INSERT INTO users(username, password_hash, role, created_at, permissions) "
            "VALUES (?, ?, 'user', 0, ?)",
            ("legacy_user", "x", json.dumps(["octop_bot_myai", "octop_bot"])),
        )
        conn.execute(
            "INSERT INTO user_role("
            "user_role_id, user_role_name, permissions, policies, created_at, updated_at"
            ") VALUES ('c_legacy', 'LegacyMyAi', ?, '[]', 0, 0)",
            (json.dumps(["octop_bot_myai", "experts"]),),
        )

    _retire_myai_nav_permission(pool)

    user_perms = _perms(
        pool,
        "SELECT permissions FROM users WHERE username = ?",
        ("legacy_user",),
    )
    assert "chat" in user_perms
    assert "octop_bot" in user_perms
    assert "octop_bot_myai" not in user_perms

    role_perms = _perms(
        pool,
        "SELECT permissions FROM user_role WHERE user_role_id = ?",
        ("c_legacy",),
    )
    assert "chat" in role_perms
    assert "experts" in role_perms
    assert "octop_bot_myai" not in role_perms
