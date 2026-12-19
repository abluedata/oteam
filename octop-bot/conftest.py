"""Repo-root conftest.

Imported by pytest at startup (before any plugin's ``pytest_configure``), so the
testmon change-detection patch in ``tests.support.testmon_staged_changes`` is
applied before testmon reads file fingerprints. The patch only affects
testmon's internals and is a safe no-op when testmon is absent.
"""

from __future__ import annotations

from collections.abc import Generator

import pytest
import tests.support.testmon_staged_changes  # noqa: F401  (applies the patch)


@pytest.hookimpl(wrapper=True, optionalhook=True)
def pytest_xdist_auto_num_workers() -> Generator[None, int, int]:
    """Keep automatic parallelism bounded while respecting smaller hosts."""
    detected = yield
    return min(detected, 4)


def pytest_configure(config: pytest.Config) -> None:
    # Don't queue hundreds of slow integration tests on the first worker.
    if config.getoption("dist", default="no") == "load" and config.option.maxschedchunk is None:
        config.option.maxschedchunk = 8
