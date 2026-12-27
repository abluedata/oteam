"""Single-session reads must stay scoped even with large native histories."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import pytest
from tests.unit.api.test_local_sessions import (
    PATH,
    codex_log,
    codex_message,
    hub,
    register,
    workspace_server,
    write_log,
)

from octop.infra.users.resource_policy import POLICY_WORKSPACE_ROOT_DIR

_ = hub, workspace_server


def _track_walks(monkeypatch: pytest.MonkeyPatch, root: Path) -> list[Path]:
    original = os.scandir
    visits: list[Path] = []

    def observe(directory: Any) -> Any:
        if not isinstance(directory, int) and Path(directory).is_relative_to(root):
            visits.append(Path(directory))
        return original(directory)

    monkeypatch.setattr(os, "scandir", observe)
    return visits


def test_direct_detail_only_visits_the_requested_provider_then_rechecks_the_file(
    hub: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo = tmp_path / "repo"
    register(hub, repo, "Repo")
    first = codex_log(tmp_path, "first", repo, [codex_message("user", "initial")])
    for provider in ("claude", "pi"):
        (tmp_path / provider).mkdir(exist_ok=True)
    visits = _track_walks(monkeypatch, tmp_path)
    params = {"session_key": "codex:first"}
    detail = hub.client.get(f"{PATH}/detail", params=params)
    assert detail.status_code == 200
    assert not {tmp_path / "claude", tmp_path / "pi"}.intersection(visits)
    visits.clear()
    with first.open("a", encoding="utf8") as stream:
        stream.write('{"type":"event_msg","payload":{"type":"task_started"}}\n')
    assert hub.client.get(f"{PATH}/detail", params=params).json()["session"]["is_turn_active"]
    assert tmp_path / "codex" not in visits
    # A path hint never replaces the access check.
    outside = tmp_path / "elsewhere"
    outside.mkdir()
    hub.services.user_policy_repo.set(hub.admin.id, POLICY_WORKSPACE_ROOT_DIR, str(outside))
    assert hub.client.get(f"{PATH}/detail", params=params).status_code == 404


def test_overview_seeds_paths_and_a_reused_filename_cannot_redirect_a_read(
    hub: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo = tmp_path / "repo"
    register(hub, repo, "Repo")
    original = codex_log(tmp_path, "first", repo, [codex_message("user", "original")])
    assert hub.client.get(f"{PATH}/init-options").status_code == 200
    visits = _track_walks(monkeypatch, tmp_path)
    params = {"session_key": "codex:first"}
    assert hub.client.get(f"{PATH}/detail", params=params).status_code == 200
    assert tmp_path / "codex" not in visits
    original.rename(original.with_name("renamed.jsonl"))
    write_log(
        original,
        [
            {"type": "session_meta", "payload": {"id": "other", "cwd": str(repo)}},
            codex_message("user", "unrelated"),
        ],
    )
    result = hub.client.get(f"{PATH}/detail", params=params)
    assert result.json()["messages"][0]["content"] == "original"
    assert tmp_path / "codex" in visits
    new_root = tmp_path / "empty"
    new_root.mkdir()
    monkeypatch.setenv("OCTOP_CODEX_SESSIONS_DIR", str(new_root))
    assert hub.client.get(f"{PATH}/detail", params=params).status_code == 404


@pytest.mark.skipif(os.name != "posix", reason="Requires unprivileged symbolic links")
def test_cached_log_directory_moved_outside_the_native_root_is_rejected(
    hub: Any, tmp_path: Path
) -> None:
    repo = tmp_path / "repo"
    register(hub, repo, "Repo")
    original = codex_log(tmp_path, "first", repo, [codex_message("user", "original")])
    params = {"session_key": "codex:first"}
    assert hub.client.get(f"{PATH}/detail", params=params).status_code == 200
    elsewhere = tmp_path / "elsewhere"
    original.parent.rename(elsewhere)
    original.parent.symlink_to(elsewhere, target_is_directory=True)
    assert hub.client.get(f"{PATH}/detail", params=params).status_code == 404


@pytest.mark.parametrize("has_chain", [True, False])
def test_direct_detail_does_not_repeat_full_handoff_discovery(
    hub: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, has_chain: bool
) -> None:
    from octop.infra.workspaces.local_sessions_chain import (
        CHAIN_SETTINGS_PREFIX,
        SessionChain,
        save_chain,
    )

    repo = tmp_path / "repo"
    register(hub, repo, "Repo")
    codex_log(tmp_path, "first", repo, [codex_message("user", "hello")])
    key = "codex:first"
    if has_chain:
        chain = SessionChain(root_key=key, active_provider="codex", members={"codex": "first"})
        save_chain(hub.services, chain)
    settings = hub.services.settings_repo
    read = settings.with_prefix
    scans = 0

    def count(prefix: str) -> dict[str, str]:
        nonlocal scans
        if prefix == CHAIN_SETTINGS_PREFIX:
            scans += 1
        return read(prefix)

    monkeypatch.setattr(settings, "with_prefix", count)
    res = hub.client.get(f"{PATH}/detail", params={"session_key": key})
    assert res.json()["messages"][0]["content"] == "hello"
    # Only an unknown key needs a reverse lookup of possible member IDs.
    assert scans == (0 if has_chain else 1)


def test_mismatched_handoff_setting_cannot_redirect_an_existing_session(
    hub: Any, tmp_path: Path
) -> None:
    from octop.infra.workspaces.local_sessions_chain import SessionChain, chain_setting_key

    repo = tmp_path / "repo"
    register(hub, repo, "Repo")
    codex_log(tmp_path, "first", repo, [codex_message("user", "selected")])
    codex_log(tmp_path, "other", repo, [codex_message("user", "unrelated")])
    key = "codex:first"
    other = SessionChain(
        root_key="codex:other", active_provider="codex", members={"codex": "other"}
    )
    hub.services.settings_repo.set(chain_setting_key(key), other.model_dump_json())
    result = hub.client.get(f"{PATH}/detail", params={"session_key": key}).json()
    assert result["session"]["session_key"] == key
    assert result["messages"][0]["content"] == "selected"


def test_handoff_updated_during_provider_refresh_uses_the_current_members(
    hub: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import asyncio

    from octop.infra.workspaces import local_sessions_chain as chains
    from octop.infra.workspaces import local_sessions_discovery as discovery

    repo = tmp_path / "repo"
    register(hub, repo, "Repo")
    codex_log(tmp_path, "first", repo, [codex_message("user", "selected")])
    key = "codex:first"
    current = chains.SessionChain(root_key=key, active_provider="codex", members={"codex": "first"})
    previous = current.model_copy(update={"members": {"codex": "first", "antigravity": "old"}})
    chains.save_chain(hub.services, previous)
    waits = []

    async def refresh(*, wait: bool) -> list[Any]:
        waits.append(wait)
        await asyncio.to_thread(chains.save_chain, hub.services, current)
        return []

    async def stale_history(*args: Any) -> list[Any]:
        pytest.fail("A member removed during refresh must not contribute history")

    monkeypatch.setattr(discovery, "has_cached_antigravity_session", lambda _: False)
    monkeypatch.setattr(discovery, "list_antigravity_sessions", refresh)
    monkeypatch.setattr(chains, "antigravity_history", stale_history)
    result = hub.client.get(f"{PATH}/detail", params={"session_key": key}).json()
    assert waits == [True]
    assert result["messages"][0]["content"] == "selected"


def test_first_open_does_not_decode_unrelated_native_logs(
    hub: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo = tmp_path / "repo"
    register(hub, repo, "Repo")
    sid = "abcd-1234"
    original = codex_log(tmp_path, sid, repo, [codex_message("user", "selected")])
    original.rename(original.with_name(f"rollout-2026-01-01-{sid}.jsonl"))
    unrelated = codex_log(tmp_path, "unrelated", repo, [codex_message("user", "other")])
    reads = []
    original_open = Path.open

    def observe(path: Path, *args: Any, **kwargs: Any) -> Any:
        reads.append(path)
        return original_open(path, *args, **kwargs)

    monkeypatch.setattr(Path, "open", observe)
    res = hub.client.get(f"{PATH}/detail", params={"session_key": f"codex:{sid}"})
    assert res.json()["messages"][0]["content"] == "selected"
    assert unrelated not in reads


def test_rewrite_with_restored_mtime_and_length_rechecks_the_native_id(
    hub: Any, tmp_path: Path
) -> None:
    repo = tmp_path / "repo"
    register(hub, repo, "Repo")
    log = codex_log(tmp_path, "first", repo, [codex_message("user", "hello")])
    params = {"session_key": "codex:first"}
    assert hub.client.get(f"{PATH}/detail", params=params).status_code == 200
    before = log.stat()
    log.write_bytes(log.read_bytes().replace(b'"first"', b'"other"'))
    os.utime(log, ns=(before.st_atime_ns, before.st_mtime_ns))
    after = log.stat()
    assert (after.st_size, after.st_mtime_ns) == (before.st_size, before.st_mtime_ns)
    if before.st_ctime_ns == after.st_ctime_ns:
        pytest.skip("The filesystem does not expose a changed metadata timestamp")
    assert hub.client.get(f"{PATH}/detail", params=params).status_code == 404


def test_ambiguous_native_logs_use_the_latest_summary(hub: Any, tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    register(hub, repo, "Repo")
    sid = "duplicate"
    original = codex_log(tmp_path, sid, repo, [codex_message("user", "earlier")])
    latest = codex_message("user", "latest")
    latest["timestamp"] = "2026-01-01T00:00:00Z"
    write_log(
        original.with_name(f"rollout-different-{sid}.jsonl"),
        [
            {"type": "session_meta", "payload": {"id": sid, "cwd": str(repo)}},
            latest,
        ],
    )
    for _ in range(2):
        res = hub.client.get(f"{PATH}/detail", params={"session_key": f"codex:{sid}"})
        assert res.json()["messages"][0]["content"] == "latest"


@pytest.mark.parametrize("sibling", [False, True])
def test_new_duplicate_after_a_direct_hit_does_not_keep_showing_old_history(
    hub: Any, tmp_path: Path, sibling: bool
) -> None:
    repo = tmp_path / "repo"
    register(hub, repo, "Repo")
    original = codex_log(tmp_path, "dup", repo, [codex_message("user", "earlier")])
    target = original.parent.parent / "2026" if sibling else original.parent
    target.mkdir(exist_ok=True)
    params = {"session_key": "codex:dup"}
    assert (
        hub.client.get(f"{PATH}/detail", params=params).json()["messages"][0]["content"]
        == "earlier"
    )
    latest = codex_message("user", "latest")
    latest["timestamp"] = "2026-01-01T00:00:00Z"
    write_log(
        target / "rollout-new-dup.jsonl",
        [{"type": "session_meta", "payload": {"id": "dup", "cwd": str(repo)}}, latest],
    )
    stamp = target.stat().st_mtime + 3
    os.utime(target, (stamp, stamp))
    assert (
        hub.client.get(f"{PATH}/detail", params=params).json()["messages"][0]["content"] == "latest"
    )


def test_overview_larger_than_the_summary_cache_does_not_evict_every_hit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import io

    from octop.infra.workspaces import local_sessions_history as history

    root = (tmp_path / "codex").resolve()
    root.mkdir()
    monkeypatch.setenv("OCTOP_CODEX_SESSIONS_DIR", str(root))
    monkeypatch.setenv("OCTOP_CLAUDE_PROJECTS_DIR", str(tmp_path / "claude"))
    monkeypatch.setenv("OCTOP_PI_SESSIONS_DIR", str(tmp_path / "pi"))
    files = [(root / f"{n}.jsonl", 1, 8, 1) for n in range(8500)]
    monkeypatch.setattr(history, "walk_logs", lambda path, versions: files if path == root else [])
    reads = 0
    original_open = Path.open

    def open_log(path: Path, *args: Any, **kwargs: Any) -> Any:
        nonlocal reads
        if path.parent != root:
            return original_open(path, *args, **kwargs)
        reads += 1
        return io.BytesIO(b"{}\n")

    monkeypatch.setattr(Path, "open", open_log)
    history.file_sessions()
    assert reads == len(files)
    reads = 0
    history.file_sessions()
    assert reads < len(files) // 4
