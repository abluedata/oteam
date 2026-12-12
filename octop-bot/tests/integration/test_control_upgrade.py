"""Migrate real v33 rows and race decisions across independent database connections."""

import asyncio
import os

import pytest

from octop.infra.bot_groups import ai_team_domain as team
from octop.infra.db import migrate
from octop.infra.db.pool import PostgresPool, SqlitePool
from octop.infra.remote_access.adapter import ControlAdapter
from octop.infra.run_control import ControlError
from tests.integration.test_postgresql_control_plane import _reset_public_schema
from tests.integration.test_team_control_compat import Executor, command, request
from tests.support.postgresql import requires_postgresql


@pytest.fixture(
    params=[
        "sqlite",
        pytest.param("postgresql", marks=[requires_postgresql, pytest.mark.postgresql]),
    ]
)
def pool(request, tmp_path):
    if request.param == "postgresql":
        # Make nested pool borrowing a deterministic regression, even at low traffic.
        db = PostgresPool(os.environ["OCTOP_TEST_DATABASE_URL"], max_size=1)
        db._pool.timeout = 2
        _reset_public_schema(db)
    else:
        db = SqlitePool(tmp_path / "upgrade.db")
    try:
        yield db
    finally:
        db.close()


async def test_upgrade_preserves_history_and_accepts_one_decision(pool, monkeypatch):
    discover = migrate._discover
    with monkeypatch.context() as patch:
        patch.setattr(
            migrate, "_discover", lambda dialect: [row for row in discover(dialect) if row[0] <= 33]
        )
        migrate.run_migrations(pool)
        # v33 has the historical seed schema but predates today's workspace projection.
        patch.setattr(
            "octop.infra.bot_groups.ai_team_domain.demo_seed.get_workspace_bundle",
            lambda *a, **kw: {},
        )
        team.ensure_demo_seeded(pool)
    assert migrate._current_version(pool) == 33
    migrate.run_migrations(pool)
    migrate.run_migrations(pool)
    with pool.connect() as conn:
        rows = conn.execute("SELECT control_scope FROM bot_groups").fetchall()
        assert rows and all(row["control_scope"] == "" for row in rows)
        assert conn.execute("SELECT 1 FROM remote_devices").fetchone() is None
    adapter = ControlAdapter(pool)
    org = adapter.org
    actor = org.principal(1)
    model = Executor()
    org.executor = model
    start = await org.create(1, request(prototype_first=True))
    snap = await org.drain(actor, start.run_id)
    assert snap.status == "waiting"
    results = await asyncio.gather(
        *(org.submit(actor, command(snap, "confirm_prototype")) for _ in range(2)),
        return_exceptions=True,
    )
    assert sum(isinstance(r, ControlError) for r in results) == 1, results
    ready = await org.drain(actor, start.run_id)
    assert ready.pending[0].kind == "delivery" and len(model.calls) == 2
    await org.submit(actor, command(ready, "accept_delivery"))
    final = await org.drain(actor, start.run_id)
    assert final.status == "completed"
    assert (await adapter.targets(1))["items"][0]["target_id"] == final.target_id
    events = await adapter.events(1, "team_task", final.target_id, start.run_id, 0, 1)
    assert [e["seq"] for e in events] == list(range(1, final.through_seq + 1))
