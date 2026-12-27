"""Repo-root conftest.

Imported by pytest at startup (before any plugin's ``pytest_configure``), so the
testmon change-detection patch in ``tests.support.testmon_staged_changes`` is
applied before testmon reads file fingerprints. The patch only affects
testmon's internals and is a safe no-op when testmon is absent.
"""

from __future__ import annotations

import os
import sys
from collections.abc import Generator
from contextlib import suppress

import pytest
import tests.support.testmon_staged_changes  # noqa: F401  (applies the patch)
from tests.support.fast_sqlite import install_fast_sqlite_hooks
from tests.support.machine_test_lock import MachineHeavyLock, is_heavy_pytest_config

install_fast_sqlite_hooks()
_MACHINE_HEAVY_LOCK: MachineHeavyLock | None = None


@pytest.hookimpl(wrapper=True, optionalhook=True)
def pytest_xdist_auto_num_workers() -> Generator[None, int, int]:
    """Keep automatic parallelism bounded and thermally friendly on Apple Silicon."""
    detected = yield
    override = os.environ.get("OCTOP_PYTEST_WORKERS", "").strip()
    if override.isdigit() and int(override) > 0:
        return min(detected, int(override))
    profile = os.environ.get("OCTOP_TEST_PROFILE", "").strip().lower()
    if profile == "cool":
        return min(detected, 2)
    if profile == "max" or os.environ.get("CI"):
        return min(detected, 4)
    if sys.platform == "darwin":
        with suppress(OSError):
            if os.getloadavg()[0] >= 10.0:
                return min(detected, 2)
        # Leave at least 1 Performance core free on 4P+6E Apple Silicon hosts.
        return min(detected, 3)
    return min(detected, 4)


def pytest_configure(config: pytest.Config) -> None:
    global _MACHINE_HEAVY_LOCK
    if (
        _MACHINE_HEAVY_LOCK is None
        and "PYTEST_XDIST_WORKER" not in os.environ
        and is_heavy_pytest_config(config)
    ):
        lock = MachineHeavyLock(tool="pytest")
        if lock.acquire():
            _MACHINE_HEAVY_LOCK = lock
    # Don't queue hundreds of slow integration tests on the first worker.
    if config.getoption("dist", default="no") == "load" and config.option.maxschedchunk is None:
        config.option.maxschedchunk = 8
    if (
        sys.platform == "darwin"
        and not os.environ.get("CI")
        and "PYTEST_XDIST_WORKER" in os.environ
    ):
        with suppress(OSError):
            os.nice(5)


def pytest_unconfigure(config: pytest.Config) -> None:  # noqa: ARG001
    global _MACHINE_HEAVY_LOCK
    lock, _MACHINE_HEAVY_LOCK = _MACHINE_HEAVY_LOCK, None
    if lock is not None:
        lock.release()
