"""Shared pytest fixtures."""

from __future__ import annotations

import logging
import os
import shutil
from collections.abc import Iterator
from contextlib import suppress
from pathlib import Path
from tempfile import mkdtemp
from typing import Any

import pytest

from tests.support.fast_sqlite import begin_test_scope, end_test_scope

_REPO_ROOT = Path(__file__).resolve().parents[1]

# Modules whose tests boot OctopServer, real harness, browser tooling, or bwrap.
# Tagged ``slow`` so ``make test-fast`` can skip them during local iteration.
_SLOW_TEST_MODULES = frozenset(
    {
        "tests/unit/browser/test_browser_setup.py",
        "tests/unit/infra/utils/test_bwrap.py",
        "tests/unit/agents/test_skills_hub_raw.py",
        "tests/unit/agents/test_skillhub_market.py",
        "tests/unit/gateway/test_attachment_hints.py",
        "tests/unit/agents/test_agent_manager.py",
        "tests/unit/agents/test_agent_registry.py",
        "tests/unit/api/test_jwt_auth_middleware.py",
        "tests/unit/api/test_openapi_meta.py",
        "tests/unit/api/test_exception_handlers.py",
    },
)


def _module_path(nodeid: str) -> str:
    return nodeid.split("::", 1)[0]


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    for item in items:
        module = _module_path(item.nodeid)
        if module in _SLOW_TEST_MODULES or module.startswith("tests/integration/"):
            item.add_marker(pytest.mark.slow)


@pytest.fixture(scope="session")
def repo_root() -> Path:
    return _REPO_ROOT


# Creating an agent now starts a multi-hour asyncio.sleep (proactive care
# defaults to on). pytest-asyncio waits for leftover tasks before fixture
# teardown, so any test that boots OctopServer without going through
# ``octop_client`` would hang the suite. Scheduler unit tests opt out.
_PROACTIVE_SCHEDULER_TESTS = "tests/unit/proactive/test_scheduler.py"


@pytest.fixture(autouse=True)
def _suspend_proactive_care_loops(
    request: pytest.FixtureRequest,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    if _module_path(request.node.nodeid) == _PROACTIVE_SCHEDULER_TESTS:
        return
    from octop.infra.proactive.scheduler import ProactiveCareScheduler

    monkeypatch.setattr(ProactiveCareScheduler, "ensure_scheduled", lambda self, _id: None)

    async def _start_all(self: Any) -> None:
        return None

    monkeypatch.setattr(ProactiveCareScheduler, "start_all", _start_all)
    monkeypatch.setattr(ProactiveCareScheduler, "_schedule", lambda self, _id: None)


@pytest.fixture(scope="session", autouse=True)
def _fast_test_argon2_hasher() -> Iterator[None]:
    """Use minimum-cost genuine Argon2id parameters during automated tests.

    Preserves real ``$argon2id$`` encoding, salt randomness, and error handling
    while cutting per-hash CPU from ~35 ms (64 MiB, 4 threads) to <0.1 ms.
    """
    from argon2 import PasswordHasher

    from octop.infra.users import password as pw_mod

    saved = pw_mod._HASHER
    pw_mod._HASHER = PasswordHasher(time_cost=1, memory_cost=8, parallelism=1)
    try:
        yield
    finally:
        pw_mod._HASHER = saved


@pytest.hookimpl(hookwrapper=True, tryfirst=True)
def pytest_runtest_makereport(item: pytest.Item, call: pytest.CallInfo[None]) -> Iterator[None]:
    outcome = yield
    rep = outcome.get_result()
    if rep.failed:
        item.stash[_TEST_FAILED_KEY] = True


_TEST_FAILED_KEY = pytest.StashKey[bool]()


@pytest.fixture(scope="session")
def _user_homes(tmp_path_factory: pytest.TempPathFactory) -> Path:
    # Keep per-test homes out of pytest's numbered tmp_path directory scans.
    return tmp_path_factory.mktemp("homes", numbered=False)


@pytest.fixture(autouse=True)
def _isolated_user_home(
    request: pytest.FixtureRequest,
    _user_homes: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> Iterator[Path]:
    """Per-test HOME outside the test's ``tmp_path``.

    Keeping HOME off ``tmp_path`` avoids polluting directory listings and
    colliding with tests that create ``tmp_path / \"home\"`` themselves.
    Required for xdist so workers never share ``~/.octop`` / CLI state.
    """
    module = _module_path(request.node.nodeid)
    begin_test_scope(module)
    home = Path(mkdtemp(dir=_user_homes, prefix=""))
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    for key in (
        "OCTOP_CAPTCHA_PROVIDER",
        "OCTOP_CAPTCHA_SITE_KEY",
        "OCTOP_CAPTCHA_SECRET",
        "OCTOP_CAPTCHA_V3_MIN_SCORE",
    ):
        monkeypatch.delenv(key, raising=False)
    try:
        yield home
    finally:
        end_test_scope()
        home_prefix = os.path.abspath(str(home)) + os.sep
        for logger_name in ("", "uvicorn", "uvicorn.access", "uvicorn.error"):
            lg = logging.getLogger(logger_name)
            for handler in list(lg.handlers):
                base = getattr(handler, "baseFilename", None)
                if isinstance(base, str) and os.path.abspath(base).startswith(home_prefix):
                    lg.removeHandler(handler)
                    with suppress(Exception):
                        handler.close()
        if not request.node.stash.get(_TEST_FAILED_KEY, False):
            shutil.rmtree(home, ignore_errors=True)


@pytest.fixture
def tmp_octop_home(_isolated_user_home: Path) -> Iterator[Path]:
    """Redirect ``~/.octop`` under the autouse isolated HOME."""
    octop = _isolated_user_home / ".octop"
    octop.mkdir(exist_ok=True)
    yield octop
