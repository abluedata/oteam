"""Local verification must never expand a narrow selection into unfiltered test runs."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest
from scripts import verify


def test_staged_paths_ignore_unstaged_and_sibling_changes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for key in ("GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE"):
        monkeypatch.delenv(key, raising=False)
    app = tmp_path / "octop-bot"
    app.mkdir()
    monkeypatch.setattr(verify, "ROOT", app)
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    (tmp_path / "README.md").touch()
    (app / "带 空格.py").touch()
    subprocess.run(["git", "add", "."], cwd=tmp_path, check=True)
    (app / "conftest.py").touch()
    assert verify.staged_paths() == {"带 空格.py"}
    # Git exports GIT_DIR without GIT_WORK_TREE for linked worktree hooks.
    monkeypatch.setenv("GIT_DIR", str(tmp_path / ".git"))
    assert verify.staged_paths() == {"带 空格.py"}


def test_hook_index_and_identity_do_not_leak_into_test_repositories(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def read_index() -> set[str]:
        assert os.environ["GIT_INDEX_FILE"] == "commit.index"
        return {"tests/test_example.py"}

    monkeypatch.setenv("GIT_INDEX_FILE", "commit.index")
    monkeypatch.setenv("GIT_AUTHOR_NAME", "Hook Author")
    monkeypatch.setenv("GIT_COMMITTER_EMAIL", "hook@example.invalid")
    monkeypatch.setattr(verify, "staged_paths", read_index)
    probe = (
        "import os\n"
        "assert not {'GIT_INDEX_FILE', 'GIT_AUTHOR_NAME', 'GIT_COMMITTER_EMAIL'} & os.environ.keys()"
    )
    monkeypatch.setattr(
        verify, "checks", lambda paths, full: [(verify.ROOT, [sys.executable, "-c", probe])]
    )
    monkeypatch.setattr(sys, "argv", ["verify.py", "--staged"])
    assert verify.main() == 0


def test_styles_and_translations_do_not_start_application_suites() -> None:
    styles = "dashboard/src/pages/Sessions/SessionsRail.module.less"
    assert verify.checks({styles}) == [
        (verify.DASHBOARD, [*verify.PRETTIER, styles.removeprefix("dashboard/")])
    ]
    checks = verify.checks({"dashboard/src/locales/zh.json", "dashboard/src/locales/en.json"})
    assert len(checks) == 2
    assert checks[-1][1][-1] == "tests/unit/i18n/test_dashboard_locale_keys.py"


def test_python_imports_and_explicit_tests_are_deduplicated(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(verify, "ROOT", tmp_path)
    (tmp_path / "tests").mkdir()
    for name, statement in {
        "test_a.py": "from octop.foo import bar",
        "test_b.py": "from octop.foo.bar import thing",
        "test_c.py": "import octop.foo.bar as bar",
        "test_d.py": "from octop.foo import unrelated",
    }.items():
        (tmp_path / "tests" / name).write_text(statement, encoding="utf-8")
    # Include an old path from a deletion, which is absent from the working tree.
    checks = verify.checks({"src/octop/foo/bar.py", "tests/test_b.py"})
    assert checks[-1][1] == [
        *verify.PYTEST,
        "-q",
        "tests/test_a.py",
        "tests/test_b.py",
        "tests/test_c.py",
    ]


def test_frontend_source_and_test_select_related_files_only() -> None:
    source = "src/pages/Sessions/LocalSessionsRail.tsx"
    test = "src/pages/Sessions/index.test.tsx"
    assert verify.checks({"dashboard/" + test})[-1][1] == [*verify.VITEST, "run", test]
    checks = verify.checks({"dashboard/" + source, "dashboard/" + test})
    assert checks[-1][1][:3] == [*verify.VITEST, "related"]
    assert checks[-1][1][-2:] == [source, test]
    assert all(cwd == verify.DASHBOARD for cwd, _ in checks)


def test_full_regression_scope() -> None:
    backend = (verify.ROOT, [*verify.PYTEST, "-n", "auto"])
    frontend = (verify.DASHBOARD, [*verify.VITEST, "run"])
    assert verify.checks({"src/octop/infra/db/migrations/new.sql"}) == [backend]
    assert verify.checks({"dashboard/vitest.config.ts"}) == [frontend]
    assert verify.checks({"dashboard/src/context/ThemeContext.tsx"})[-1] == frontend
    assert verify.checks({"dashboard/src/context/AgentContext.test.ts"})[-1] != frontend
    assert verify.checks({"src/octop/infra/users/permissions.py"})[-2:] == [backend, frontend]
    assert verify.checks(set(), full=True) == [backend, frontend]
    assert verify.checks(set()) == []


def test_full_run_reports_failure_and_still_runs_both_suites(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = []

    def run(
        command: list[str], *, cwd: Path, env: dict[str, str] | None
    ) -> subprocess.CompletedProcess[str]:
        assert env is None
        calls.append(cwd)
        return subprocess.CompletedProcess(command, int(cwd == verify.ROOT))

    monkeypatch.setattr(sys, "argv", ["verify.py", "--full"])
    monkeypatch.setattr(subprocess, "run", run)
    assert verify.main() == 1
    assert calls == [verify.ROOT, verify.DASHBOARD]


def test_empty_cli_does_not_launch_a_full_run(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "argv", ["verify.py"])
    with pytest.raises(SystemExit, match="2"):
        verify.main()


def test_fast_mode_resolves_transitive_repo_and_router_tests_without_full_suite(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(verify, "ROOT", tmp_path)
    (tmp_path / "src/octop/infra/db/repos").mkdir(parents=True)
    (tmp_path / "src/octop/infra/run_control").mkdir(parents=True)
    (tmp_path / "src/octop/api/routers").mkdir(parents=True)
    (tmp_path / "tests/integration").mkdir(parents=True)

    (tmp_path / "src/octop/infra/db/repos/run_control.py").write_text(
        "class ControlRepo: pass\n", encoding="utf-8"
    )
    (tmp_path / "src/octop/infra/run_control/dispatch.py").write_text(
        "from octop.infra.db.repos.run_control import ControlRepo\n", encoding="utf-8"
    )
    (tmp_path / "src/octop/api/routers/network_settings.py").write_text(
        "router = object()\n", encoding="utf-8"
    )
    (tmp_path / "tests/integration/test_run_control.py").write_text(
        "from octop.infra.run_control import dispatch\n", encoding="utf-8"
    )
    (tmp_path / "tests/integration/test_network_settings.py").write_text(
        "def test_net(): pass\n", encoding="utf-8"
    )

    repo_checks = verify.checks({"src/octop/infra/db/repos/run_control.py"}, fast=True)
    assert repo_checks[-1][1] == [
        *verify.PYTEST,
        "-q",
        "tests/integration/test_run_control.py",
    ]

    router_checks = verify.checks({"src/octop/api/routers/network_settings.py"}, fast=True)
    assert router_checks[-1][1] == [
        *verify.PYTEST,
        "-q",
        "tests/integration/test_network_settings.py",
    ]


def test_import_index_cache_refreshes_when_test_file_changes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(verify, "ROOT", tmp_path)
    (tmp_path / "tests").mkdir()
    test_file = tmp_path / "tests/test_alpha.py"
    test_file.write_text("import octop.alpha\n", encoding="utf-8")
    assert verify.importing_tests({"octop.alpha"}) == {"tests/test_alpha.py"}
    assert (tmp_path / ".pytest_cache/verify_import_index.json").is_file()

    test_file.write_text("import octop.beta_updated\n", encoding="utf-8")
    assert verify.importing_tests({"octop.alpha"}) == set()
    assert verify.importing_tests({"octop.beta_updated"}) == {"tests/test_alpha.py"}
