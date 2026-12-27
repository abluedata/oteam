"""Keep the divergent 039 (turn result) and 042 (workspace apps) databases usable."""

from __future__ import annotations

import pytest

from octop.infra.db import migrate
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.users import UserRepo


@pytest.mark.parametrize("source", ["turn_result", "task_publication", "workspace_apps"])
def test_parallel_upgrade_preserves_data(tmp_path, monkeypatch, source):
    db = SqlitePool(tmp_path / "candidate.db")
    paths = dict(migrate._discover())
    original, fork = {
        "turn_result": (39, 41),
        "task_publication": (42, 42),
        "workspace_apps": (42, 43),
    }[source]
    try:
        # Materialize the previous release without consulting a Git checkout.
        with monkeypatch.context() as patch:
            earlier = [(v, path) for v, path in paths.items() if v < original]
            patch.setattr(migrate, "_discover", lambda dialect: earlier)
            migrate.run_migrations(db)
        uid = UserRepo(db).create(username="existing", password_hash="h", role="user")
        with db.connect() as conn:
            if fork != 41:
                conn.executescript(paths[fork].read_text(encoding="utf-8"))
            # The schema repair on startup already ensures the turn result columns.
            conn.execute("UPDATE _schema_version SET version = ?", (original,))
            if source == "workspace_apps":
                conn.execute(
                    """INSERT INTO workspace_apps
                       (app_id, owner_id, title, brief, audience, template, created_at, updated_at)
                       VALUES ('saved-app', ?, '已有应用', 'before', 'internal', 'list', 1, 1)""",
                    (uid,),
                )
            if source == "turn_result":
                assert "source_message_id" not in {
                    col[1] for col in conn.execute("PRAGMA table_info(organization_message_links)")
                }
        migrate.run_migrations(db)
        migrate.run_migrations(db)
        with db.connect() as conn:
            assert conn.execute("SELECT version FROM _schema_version").fetchone()[0] == max(paths)
            assert (
                conn.execute("SELECT username FROM users WHERE id = ?", (uid,)).fetchone()[0]
                == "existing"
            )
            conn.execute("SELECT source_message_id FROM organization_message_links LIMIT 0")
            conn.execute("SELECT last_turn_id, last_turn_json FROM threads LIMIT 0")
            conn.execute("SELECT turn_id, outcome_json FROM usage_log LIMIT 0")
            conn.execute("SELECT source_id, source_message_id FROM task_chat_sources LIMIT 0")
            conn.execute("SELECT group_id, version FROM deliverable_handoffs LIMIT 0")
            conn.execute("SELECT app_id FROM workspace_app_events LIMIT 0")
            if source == "workspace_apps":
                assert (
                    conn.execute(
                        "SELECT title FROM workspace_apps WHERE app_id='saved-app' AND owner_id=?",
                        (uid,),
                    ).fetchone()[0]
                    == "已有应用"
                )
            assert not conn.execute("PRAGMA foreign_key_check").fetchall()
    finally:
        db.close()
