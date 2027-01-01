"""Regression tests for the scheduled SOP mutation proof and test totals."""

from __future__ import annotations

import json
import subprocess
import sys
import time
from pathlib import Path

import pytest
from scripts import codex_sop_qa_loop as qa


def test_probe_requires_the_expected_failed_assertion(tmp_path: Path) -> None:
    probe = qa.PROBES[0]
    report = tmp_path / "result.xml"
    assert not qa._caught(probe, 1, report)
    module, name = probe.nodeid.split("::")
    cls = module.removesuffix(".py").replace("/", ".")
    case = (
        f'<testcase classname="{cls}" name="{name}"><failure message="DID NOT RAISE" /></testcase>'
    )

    def write(body: str) -> None:
        report.write_text(f"<testsuite>{body}</testsuite>", encoding="utf-8")

    write(case)
    assert qa._caught(probe, 1, report)
    for rc in (0, 2, 3, 4, 5, 124):
        assert not qa._caught(probe, rc, report)
    for invalid in (
        case.replace("failure", "error"),
        case.replace("DID NOT RAISE", "ValueError"),
        case.replace(name, "test_other"),
        case.replace(cls, "tests.other"),
        case + '<testcase name="collection"><error /></testcase>',
        "<incomplete>",
    ):
        write(invalid)
        assert not qa._caught(probe, 1, report)


def test_mutations_target_distinct_source_guards() -> None:
    assert len({(p.module, p.before) for p in qa.PROBES}) == len(qa.PROBES) == 6
    for probe in qa.PROBES:
        path = qa.REPO_ROOT / qa._DOMAIN / probe.module
        original = path.read_text(encoding="utf-8")
        assert original.count(probe.before) == 1
        compile(original.replace(probe.before, probe.after), str(path), "exec")


def test_git_meta_counts_the_entire_worktree(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for key in ("GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE"):
        monkeypatch.delenv(key, raising=False)
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    monkeypatch.setattr(qa, "REPO_ROOT", tmp_path)
    for i in range(20):
        (tmp_path / f"file {i}.txt").touch()
    nested = tmp_path / "untracked"
    nested.mkdir()
    (nested / "first.txt").touch()
    (nested / "second.txt").touch()
    assert qa._git_meta()["dirty_files"] == "22"


def test_backend_suite_includes_leases_and_task_assignment(monkeypatch: pytest.MonkeyPatch) -> None:
    commands: list[list[str]] = []

    def run(argv: list[str], *, cwd: Path) -> tuple[int, str, float]:
        if "pytest" in argv:
            commands.append(argv)
        return 0, "passed", 0.1

    monkeypatch.setattr(qa, "_git_meta", lambda: {})
    monkeypatch.setattr(qa, "_run_cmd", run)
    qa.run_qa_cycle(with_mutation=False, include_frontend=False)
    [backend] = commands
    assert "tests/unit/ai_team/test_sop_leases.py" in backend
    assert "tests/unit/ai_team/test_task_assignment.py" in backend


def _vitest_report(targets: list[str]) -> str:
    suites = [
        {"name": str(qa.DASHBOARD_DIR / name), "assertionResults": [{"status": "passed"}]}
        for name in targets
    ]
    return json.dumps(
        {
            "success": True,
            "numPassedTests": len(suites),
            "numFailedTests": 0,
            "numPendingTests": 0,
            "testResults": suites,
        }
    )


@pytest.mark.parametrize("missing", [False, True])
def test_frontend_counts_use_report_and_require_all_files(
    missing: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    targets = qa._FRONTEND_TESTS[:-1] if missing else qa._FRONTEND_TESTS

    def run(argv: list[str], *, cwd: Path) -> tuple[int, str, float]:
        assert cwd == qa.DASHBOARD_DIR
        path = Path(next(a for a in argv if a.startswith("--outputFile=")).split("=", 1)[1])
        path.write_text(_vitest_report(targets), encoding="utf-8")
        return 0, "irrelevant final log line", 0.1

    monkeypatch.setattr(qa, "_run_cmd", run)
    result = qa._frontend_step()
    assert result.passed is not missing
    assert result.counts == {
        "files": len(targets),
        "passed": len(targets),
        "failed": 0,
        "skipped": 0,
    }
    assert "irrelevant" not in result.summary


@pytest.mark.parametrize(
    ("step_name", "error"),
    [
        ("git_meta", "OSError"),
        ("backend_sop_and_boundaries", "TimeoutExpired"),
        ("size_ledger", "OSError"),
        ("frontend_sop_and_board", "JSONDecodeError"),
        ("frontend_sop_and_board", "KeyError"),
        (qa.PROBES[0].name, "TimeoutExpired"),
    ],
)
def test_step_error_overwrites_previous_green_report(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, step_name: str, error: str
) -> None:
    report = tmp_path / "latest-report.json"
    monkeypatch.setattr(sys, "argv", ["qa", "--iterations", "2", "--report", str(report)])
    second_cycle = False

    def next_cycle(_interval: int) -> None:
        nonlocal second_cycle
        assert json.loads(report.read_text(encoding="utf-8"))["all_passed"] is True
        second_cycle = True

    def git_meta() -> dict[str, str]:
        if second_cycle and step_name == "git_meta":
            raise OSError("git unavailable")
        return {"branch": "test", "head_sha": "abc", "dirty_files": "0"}

    def run(argv: list[str], *, cwd: Path) -> tuple[int, str, float]:
        if second_cycle and step_name == "backend_sop_and_boundaries" and "pytest" in argv:
            raise subprocess.TimeoutExpired(argv, 300)
        if second_cycle and step_name == "size_ledger" and "--verify" in argv:
            raise OSError("cannot start process")
        if cwd == qa.DASHBOARD_DIR:
            path = Path(argv[-1].removeprefix("--outputFile="))
            content = _vitest_report(qa._FRONTEND_TESTS)
            if second_cycle and step_name == "frontend_sop_and_board":
                content = "{" if error == "JSONDecodeError" else "{}"
            path.write_text(content, encoding="utf-8")
        return 0, "passed", 0.1

    def probe_result(probe: qa.Probe) -> qa.MutationResult:
        if second_cycle and step_name == probe.name:
            raise subprocess.TimeoutExpired(["pytest", probe.nodeid], 180)
        return qa.MutationResult(probe.name, probe.module, 1, True, "caught")

    monkeypatch.setattr(time, "sleep", next_cycle)
    monkeypatch.setattr(qa, "_git_meta", git_meta)
    monkeypatch.setattr(qa, "_run_cmd", run)
    monkeypatch.setattr(qa, "_run_mutation_probe", probe_result)
    assert qa.main() == 1
    latest = json.loads(report.read_text(encoding="utf-8"))
    assert latest["all_passed"] is False
    [failed] = [step for step in latest["steps"] if not step["passed"]]
    assert failed["name"] == step_name and failed["passed"] is False
    assert failed["returncode"] != 0 and error in failed["summary"]
    assert any(step["name"] == "frontend_sop_and_board" for step in latest["steps"])
    if step_name == qa.PROBES[0].name:
        assert latest["mutations"][0]["caught_by_tests"] is False
        assert len(latest["mutations"]) == len(qa.PROBES)
    else:
        assert latest["mutations"] == []
