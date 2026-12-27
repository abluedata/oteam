"""Worker-cached SQLite schema template and leaked-pool cleanup for pytest.

Preserves 100% real migration execution for database upgrade/backfill/doctor/
restore test modules and whenever ``octop.infra.db.migrate`` internals are
monkeypatched or a database already contains schema objects.
"""

from __future__ import annotations

import functools
import os
import sqlite3
import sys
import tempfile
import threading
import weakref
from contextlib import suppress
from pathlib import Path
from typing import Any

from octop.infra.db import migrate as _migrate_mod
from octop.infra.db.pool import DatabasePool, SqlitePool

_ORIG_RUN_MIGRATIONS = _migrate_mod.run_migrations
_ORIG_DISCOVER = _migrate_mod._discover
_ORIG_MIGRATIONS_DIR = _migrate_mod._MIGRATIONS_DIR
_ORIG_POOL_INIT = SqlitePool.__init__

# Modules that exercise historical schema upgrades, corrupt/legacy repairs,
# WAL checkpointing, file modes, or raw backup/restore byte layouts.
_REAL_MIGRATION_PREFIXES = (
    "tests/unit/db/",
    "tests/unit/backup/",
    "tests/live/",
)
_REAL_MIGRATION_MODULES = frozenset(
    {
        "tests/integration/test_control_upgrade.py",
        "tests/integration/test_setup_database.py",
        "tests/test_ai_team_org.py",
        "tests/unit/agents/test_sqlite_restore.py",
        "tests/unit/users/test_resource_policy.py",
        "tests/unit/test_user_locale.py",
        "tests/unit/test_connectors.py",
        "tests/unit/test_usage_thread_totals.py",
    }
)
# Multi-connection WAL tests keep default synchronous mode even after template clone.
_KEEP_SYNC_MODULES = frozenset(
    {
        "tests/integration/test_run_control.py",
        "tests/integration/test_run_control_recovery.py",
        "tests/integration/test_run_control_revocation.py",
    }
)

_TEMPLATE_CONN: sqlite3.Connection | None = None
_TEMPLATE_LOCK = threading.RLock()
_ACTIVE_MODULE: str = ""
_TRACKING_POOLS: bool = False
_OPENED_POOLS: list[weakref.ReferenceType[SqlitePool]] = []
_INSTALLED: bool = False


def begin_test_scope(module_path: str) -> None:
    """Activate fast-SQLite routing and leaked-pool tracking for one test item."""
    global _ACTIVE_MODULE, _TRACKING_POOLS
    _ACTIVE_MODULE = module_path
    _TRACKING_POOLS = True
    _OPENED_POOLS.clear()


def end_test_scope() -> None:
    """Close any SqlitePool instances left open by fixtures or test bodies."""
    global _ACTIVE_MODULE, _TRACKING_POOLS
    _TRACKING_POOLS = False
    _ACTIVE_MODULE = ""
    refs = list(_OPENED_POOLS)
    _OPENED_POOLS.clear()
    for ref in reversed(refs):
        pool = ref()
        if pool is not None and getattr(pool, "_conn", None) is not None:
            with suppress(Exception):
                pool.close()


def _should_use_template(db: DatabasePool) -> bool:
    if os.environ.get("OCTOP_DISABLE_FAST_SQLITE") == "1":
        return False
    if not isinstance(db, SqlitePool) or db.dialect != "sqlite":
        return False
    if (
        _migrate_mod._MIGRATIONS_DIR != _ORIG_MIGRATIONS_DIR
        or _migrate_mod._discover is not _ORIG_DISCOVER
    ):
        return False
    mod = _ACTIVE_MODULE
    if not mod:
        return False
    if mod in _REAL_MIGRATION_MODULES or mod.startswith(_REAL_MIGRATION_PREFIXES):
        return False
    with db.connect() as conn:
        if conn.in_transaction:
            return False
        existing = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' LIMIT 1"
        ).fetchone()
    return existing is None


def _get_template_connection() -> sqlite3.Connection:
    global _TEMPLATE_CONN
    with _TEMPLATE_LOCK:
        if _TEMPLATE_CONN is not None:
            return _TEMPLATE_CONN
        prev_tracking = _TRACKING_POOLS
        try:
            globals()["_TRACKING_POOLS"] = False
            with tempfile.TemporaryDirectory(prefix="octop-sql-tpl-") as td:
                tpl_pool = SqlitePool(Path(td) / "template.db")
                try:
                    _ORIG_RUN_MIGRATIONS(tpl_pool)
                    mem = sqlite3.connect(":memory:", check_same_thread=False)
                    with tpl_pool.connect() as src_conn:
                        src_conn.backup(mem)
                finally:
                    tpl_pool.close()
        finally:
            globals()["_TRACKING_POOLS"] = prev_tracking
        _TEMPLATE_CONN = mem
        return mem


def fast_run_migrations(db: DatabasePool) -> None:
    """Clone the pre-migrated schema into empty isolated test SQLite pools."""
    if not _should_use_template(db):
        _ORIG_RUN_MIGRATIONS(db)
        return
    assert isinstance(db, SqlitePool)
    with _TEMPLATE_LOCK:
        template = _get_template_connection()
        with db.connect() as conn:
            template.backup(conn)
            conn.execute("PRAGMA foreign_keys = ON")
            conn.execute("PRAGMA temp_store = MEMORY")
            if _ACTIVE_MODULE not in _KEEP_SYNC_MODULES:
                conn.execute("PRAGMA synchronous = OFF")


@functools.wraps(_ORIG_POOL_INIT)
def _tracked_pool_init(self: SqlitePool, path: Path, *args: Any, **kwargs: Any) -> None:
    _ORIG_POOL_INIT(self, path, *args, **kwargs)
    if _TRACKING_POOLS:
        _OPENED_POOLS.append(weakref.ref(self))


def install_fast_sqlite_hooks() -> None:
    """Patch ``run_migrations`` and ``SqlitePool.__init__`` before test imports."""
    global _INSTALLED
    if _INSTALLED:
        return
    _INSTALLED = True
    _migrate_mod.run_migrations = fast_run_migrations  # type: ignore[assignment]
    SqlitePool.__init__ = _tracked_pool_init  # type: ignore[method-assign]
    for mod in list(sys.modules.values()):
        name = getattr(mod, "__name__", "")
        if (
            name.startswith(("octop.", "tests."))
            and getattr(mod, "run_migrations", None) is _ORIG_RUN_MIGRATIONS
        ):
            mod.run_migrations = fast_run_migrations  # type: ignore[attr-defined]
