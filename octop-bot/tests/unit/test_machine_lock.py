"""Tests for the machine-wide heavy test suite lock."""

from __future__ import annotations

import os
import subprocess
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from tests.support.machine_test_lock import (
    MachineHeavyLock,
    is_heavy_pytest_config,
)


def test_is_heavy_pytest_config_distinguishes_full_and_targeted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("OCTOP_FORCE_HEAVY_LOCK", raising=False)
    (tmp_path / "tests").mkdir()
    for idx in range(30):
        (tmp_path / "tests" / f"test_mod_{idx}.py").write_text("def test_x(): pass\n")

    # Serial runs (numprocesses=None, 0, or 1) NEVER queue, even on the full suite.
    for serial_workers in (None, 0, 1):
        serial_full = SimpleNamespace(
            option=SimpleNamespace(
                collectonly=False,
                help=False,
                numprocesses=serial_workers,
                file_or_dir=[],
            ),
            invocation_params=SimpleNamespace(dir=tmp_path),
        )
        assert is_heavy_pytest_config(serial_full, threshold=25) is False

    # Parallel xdist (-n 2 / -n auto) on full suite (>threshold files) DOES queue.
    parallel_full = SimpleNamespace(
        option=SimpleNamespace(
            collectonly=False,
            help=False,
            numprocesses=2,
            file_or_dir=[],
        ),
        invocation_params=SimpleNamespace(dir=tmp_path),
    )
    assert is_heavy_pytest_config(parallel_full, threshold=25) is True

    parallel_dir = SimpleNamespace(
        option=SimpleNamespace(
            collectonly=False,
            help=False,
            numprocesses="auto",
            file_or_dir=["tests"],
        ),
        invocation_params=SimpleNamespace(dir=tmp_path),
    )
    assert is_heavy_pytest_config(parallel_dir, threshold=25) is True

    # Parallel xdist with -k keyword or <=threshold targeted files does NOT queue.
    keyword_cfg = SimpleNamespace(
        option=SimpleNamespace(
            collectonly=False,
            help=False,
            numprocesses=3,
            keyword="test_x",
            file_or_dir=[],
        ),
        invocation_params=SimpleNamespace(dir=tmp_path),
    )
    assert is_heavy_pytest_config(keyword_cfg, threshold=25) is False

    single_cfg = SimpleNamespace(
        option=SimpleNamespace(
            collectonly=False,
            help=False,
            numprocesses=3,
            file_or_dir=["tests/test_mod_0.py::test_x"],
        ),
        invocation_params=SimpleNamespace(dir=tmp_path),
    )
    assert is_heavy_pytest_config(single_cfg, threshold=25) is False


@pytest.fixture
def lock_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    lock_file = tmp_path / "machine.lock"
    monkeypatch.setenv("OCTOP_MACHINE_LOCK_PATH", str(lock_file))
    monkeypatch.delenv("CI", raising=False)
    monkeypatch.delenv("OCTOP_NO_TEST_LOCK", raising=False)
    monkeypatch.delenv("PYTEST_XDIST_WORKER", raising=False)
    monkeypatch.delenv("OCTOP_HEAVY_LOCK_OWNER_PID", raising=False)
    return lock_file


@pytest.mark.skipif(os.name == "posix", reason="Non-POSIX hosts have no flock")
def test_machine_heavy_lock_is_inactive_without_posix(lock_file: Path) -> None:
    assert MachineHeavyLock(tool="pytest").acquire() is False
    assert not lock_file.exists()


@pytest.mark.skipif(os.name != "posix", reason="Requires POSIX flock")
def test_machine_heavy_lock_serializes_processes_and_releases_on_eof(lock_file: Path) -> None:
    script = Path(__file__).resolve().parents[1] / "support" / "machine_test_lock.py"

    holder = subprocess.Popen(
        [sys.executable, str(script), "--hold-stdin", "vitest"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        assert holder.stdout is not None
        assert holder.stdout.readline().strip() == "LOCKED"

        # A second non-reentrant process must wait until holder closes stdin.
        probe_code = (
            "import time\n"
            "from tests.support.machine_test_lock import MachineHeavyLock\n"
            "t0 = time.perf_counter()\n"
            "lk = MachineHeavyLock(tool='pytest')\n"
            "assert lk.acquire() is True\n"
            "dt = time.perf_counter() - t0\n"
            "lk.release()\n"
            "print(f'{dt:.3f}')\n"
        )
        waiter = subprocess.Popen(
            [sys.executable, "-c", probe_code],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            cwd=Path(__file__).resolve().parents[2],
        )
        time.sleep(0.25)
        assert waiter.poll() is None, "second heavy suite should block while first holds lock"
        assert holder.stdin is not None
        holder.stdin.close()
        out, err = waiter.communicate(timeout=5)
        assert waiter.returncode == 0, err
        assert float(out.strip()) >= 0.05
    finally:
        holder.kill()
        holder.wait(timeout=3)

    # Re-entrant child inheriting OCTOP_HEAVY_LOCK_OWNER_PID never deadlocks.
    parent_lock = MachineHeavyLock(tool="pytest", lock_path=lock_file)
    assert parent_lock.acquire() is True
    try:
        child_lock = MachineHeavyLock(tool="pytest", lock_path=lock_file)
        assert child_lock.acquire() is False
    finally:
        parent_lock.release()
