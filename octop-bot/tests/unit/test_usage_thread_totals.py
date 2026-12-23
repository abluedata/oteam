"""tests/unit/test_usage_thread_totals.py"""

from __future__ import annotations

from pathlib import Path

from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.agents import AgentRepo
from octop.infra.db.repos.usage import UsageRepo
from octop.infra.db.repos.users import UserRepo


def test_thread_totals_aggregate(tmp_path: Path):
    db = SqlitePool(tmp_path / "u.db")
    run_migrations(db)
    uid = UserRepo(db).create(username="u", password_hash="h", role="user")
    AgentRepo(db).create(agent_id="a1", user_id=uid, name="a")
    repo = UsageRepo(db)
    repo.record(
        agent_id="a1",
        user_id=uid,
        thread_id="thr_1",
        input_tokens=10,
        uncached_input_tokens=4,
        cache_read_tokens=6,
        output_tokens=5,
        model="m",
    )
    repo.record(
        agent_id="a1",
        user_id=uid,
        thread_id="thr_1",
        input_tokens=3,
        output_tokens=2,
        model="m",
    )
    totals = repo.thread_totals(agent_id="a1", thread_id="thr_1")
    assert totals["input_tokens"] == 13
    assert totals["uncached_input_tokens"] == 7
    assert totals["cache_read_tokens"] == 6
    assert totals["output_tokens"] == 7
    assert totals["total_tokens"] == 20
    assert totals["model_calls"] == 2
    assert totals["turns"] == 2


def test_migration_repair_preserves_fully_cached_input(tmp_path: Path) -> None:
    db = SqlitePool(tmp_path / "cached.db")
    run_migrations(db)
    uid = UserRepo(db).create(username="u", password_hash="h", role="user")
    AgentRepo(db).create(agent_id="a1", user_id=uid, name="a")
    repo = UsageRepo(db)
    repo.record(
        agent_id="a1",
        user_id=uid,
        thread_id="thr_1",
        input_tokens=10,
        uncached_input_tokens=0,
        cache_read_tokens=10,
        output_tokens=1,
    )

    run_migrations(db)

    totals = repo.thread_totals(agent_id="a1", thread_id="thr_1")
    assert totals["uncached_input_tokens"] == 0
    assert totals["cache_read_tokens"] == 10


def test_stale_turn_cannot_replace_result_or_duplicate_usage(tmp_path: Path):
    from octop.infra.db.repos.threads import ThreadRepo
    from octop.infra.gateway.process.usage_record import record_turn_usage

    db = SqlitePool(tmp_path / "turn.db")
    run_migrations(db)
    uid = UserRepo(db).create(username="u", password_hash="h", role="user")
    AgentRepo(db).create(agent_id="a1", user_id=uid, name="a")
    threads = ThreadRepo(db)
    threads.insert(
        thread_id="tid", agent_id="a1", user_id=uid, channel_type="dashboard", session_key="sk"
    )
    running = '{"id":"first","status":"running"}'
    assert threads.save_turn("tid", "first", running, None)
    repo = UsageRepo(db)
    for status in ("failed", "done"):
        record_turn_usage(
            repo,
            agent_id="a1",
            user_id=uid,
            thread_id="tid",
            usage={"model_calls": 1},
            outcome={"id": "first", "status": status, "_checkpoint": {"id": "private"}},
            expected_turn=running,
        )
    row = threads.get("tid")
    assert row.last_turn == {"id": "first", "status": "failed"}
    assert repo.thread_totals(agent_id="a1", thread_id="tid")["turns"] == 1
    assert not threads.save_turn("tid", "stale", "{}", running)
    assert threads.save_turn("tid", "next", "{}", row.last_turn_json)
