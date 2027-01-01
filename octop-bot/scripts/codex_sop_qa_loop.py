"""Codex Loop QA & Test Self-Proof runner for Oteam Kanban SOP Canvas.

Runs periodic or single-shot verification across backend, frontend, architecture
guardrails, and isolated mutation self-proof (proving that removing signoff gates,
rework caps, or owner-only override checks causes the test suite to fail).
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path
from xml.etree import ElementTree as ET

REPO_ROOT = Path(__file__).resolve().parents[1]
DASHBOARD_DIR = REPO_ROOT / "dashboard"


@dataclass
class CheckStepResult:
    name: str
    command: str
    returncode: int
    duration_sec: float
    passed: bool
    summary: str
    counts: dict[str, int] | None = None


@dataclass
class MutationResult:
    name: str
    target_file: str
    mutated_exit_code: int
    caught_by_tests: bool
    detail: str


# JSON decoding, missing fields and invalid Vitest counts are report failures too.
_STEP_ERRORS = (subprocess.TimeoutExpired, OSError, ValueError, KeyError, TypeError, OverflowError)


def _failed_step(name: str, command: str, started: float, exc: Exception) -> CheckStepResult:
    return CheckStepResult(
        name=name,
        command=command,
        returncode=124 if isinstance(exc, subprocess.TimeoutExpired) else -1,
        duration_sec=round(time.monotonic() - started, 2),
        passed=False,
        summary=f"{type(exc).__name__}: {exc}",
    )


def _run_cmd(
    argv: list[str],
    *,
    cwd: Path,
    env: dict[str, str] | None = None,
    timeout: int = 300,
) -> tuple[int, str, float]:
    started = time.monotonic()
    proc = subprocess.run(
        argv,
        cwd=str(cwd),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=False,
    )
    elapsed = round(time.monotonic() - started, 2)
    merged = ((proc.stdout or "") + "\n" + (proc.stderr or "")).strip()
    return proc.returncode, merged, elapsed


def _git_meta() -> dict[str, str]:
    rc_sha, sha, _ = _run_cmd(["git", "rev-parse", "--short", "HEAD"], cwd=REPO_ROOT)
    rc_br, branch, _ = _run_cmd(["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd=REPO_ROOT)
    status = subprocess.run(
        ["git", "status", "--porcelain", "-uall"], cwd=REPO_ROOT, capture_output=True, timeout=300
    )
    return {
        "branch": branch.strip() if rc_br == 0 else "unknown",
        "head_sha": sha.strip() if rc_sha == 0 else "unknown",
        "dirty_files": str(len(status.stdout.splitlines()))
        if status.returncode == 0
        else "unknown",
    }


_DOMAIN = "src/octop/infra/bot_groups/ai_team_domain"
_RUNTIME_TEST = "tests/unit/ai_team/test_sop_runtime_and_checks.py"
_MODEL_TEST = "tests/unit/ai_team/test_sop_models_and_store.py"
_API_TEST = "tests/integration/test_sop_api.py"


@dataclass(frozen=True)
class Probe:
    name: str
    module: str
    before: str
    after: str
    nodeid: str
    expected_failure: str


PROBES = (
    Probe(
        "signoff_gate_bypass_must_fail",
        "sop_runtime.py",
        'if not gate["allowed"]:',
        "if False:",
        f"{_RUNTIME_TEST}::test_rework_keeps_failed_receipt_rechecks_and_signs_only_as_approver",
        "DID NOT RAISE",
    ),
    Probe(
        "fake_check_pass_must_fail",
        "sop_checks.py",
        "passed = code == 0 and not failures",
        "passed = True",
        f"{_RUNTIME_TEST}::test_python_gates_read_process_exit_and_structured_output[python_script_gate]",
        "assert (not True)",
    ),
    Probe(
        "graph_validation_bypass_must_fail",
        "sop_models.py",
        "TopologicalSorter(parents).prepare()",
        "pass",
        f"{_MODEL_TEST}::test_invalid_edges_report_structured_errors[edge3-cycle]",
        "assert not True",
    ),
    Probe(
        "http_signoff_gate_bypass_must_fail",
        "deliverables.py",
        "assert_sop_signoff_allowed(conn, group_id)",
        "pass",
        f"{_API_TEST}::test_failed_process_blocks_both_paths_then_rework_signoff_and_capture",
        "assert 200 == 400",
    ),
    Probe(
        "rework_limit_bypass_must_fail",
        "sop_dispatch.py",
        "flow.rework_edge(node_id, run.counts, edge_id=edge_id)",
        "flow.rework_edge(node_id, {}, edge_id=edge_id)",
        f"{_RUNTIME_TEST}::test_rework_limit_is_per_edge_and_cannot_be_reset_by_rerun",
        "DID NOT RAISE",
    ),
    Probe(
        "override_owner_bypass_must_fail",
        "sop_runtime.py",
        'if caller_user_id != (run.task["creator_user_id"] or run.task["user_id"]):',
        "if False:",
        f"{_RUNTIME_TEST}::test_override_preserves_exit_code_and_owner_audit[pass]",
        "DID NOT RAISE",
    ),
)


def _caught(probe: Probe, rc: int, report: Path) -> bool:
    if rc != 1 or not report.is_file():
        return False
    try:
        root = ET.parse(report).getroot()
    except ET.ParseError:
        return False
    cases = root.findall(".//testcase")
    if len(cases) != 1 or root.find(".//error") is not None:
        return False
    module, test = probe.nodeid.split("::")
    case = cases[0]
    failure = case.find("failure")
    return (
        case.get("classname") == module.removesuffix(".py").replace("/", ".")
        and case.get("name") == test
        and failure is not None
        and probe.expected_failure in failure.get("message", "")
    )


def _run_mutation_probe(probe: Probe) -> MutationResult:
    target = f"{_DOMAIN}/{probe.module}"
    source = REPO_ROOT / target
    original = source.read_text(encoding="utf-8") if source.is_file() else ""
    if original.count(probe.before) != 1:
        return MutationResult(probe.name, target, -1, False, "mutation target missing or ambiguous")
    with tempfile.TemporaryDirectory(prefix="sop_mutation_") as tmp:
        tmp_src = Path(tmp) / "src"
        shutil.copytree(
            REPO_ROOT / "src",
            tmp_src,
            ignore=shutil.ignore_patterns("__pycache__", "*.pyc", "dashboard"),
        )
        mutated = tmp_src / Path(target).relative_to("src")
        mutated.write_text(original.replace(probe.before, probe.after), encoding="utf-8")
        env = os.environ.copy()
        env["PYTHONPATH"] = os.pathsep.join(filter(None, (str(tmp_src), env.get("PYTHONPATH"))))
        report = Path(tmp) / "pytest.xml"
        rc, output, _ = _run_cmd(
            [
                "uv",
                "run",
                "--no-sync",
                "pytest",
                probe.nodeid,
                "-q",
                "--tb=short",
                "-p",
                "no:cacheprovider",
                f"--basetemp={tmp}/pytest",
                f"--junitxml={report}",
            ],
            cwd=REPO_ROOT,
            env=env,
            timeout=180,
        )
        caught = _caught(probe, rc, report)
        detail = (
            f"{probe.nodeid}: {probe.expected_failure}"
            if caught
            else "\n".join(output.splitlines()[-10:])
        )
        return MutationResult(probe.name, target, rc, caught, detail or f"exit {rc}")


_FRONTEND_TESTS = [
    "src/architectureBoundaries.test.ts",
    "src/pages/OctopBot/aiTeam/sopCanvas/sopCanvas.test.tsx",
    "src/pages/OctopBot/AiTeamWorkspace.sop.test.tsx",
    "src/pages/OctopBot/AiTeamWorkspace.boardAndCollab.test.tsx",
    "src/pages/OctopBot/AiTeamWorkspace.controlled.test.tsx",
    "src/pages/OctopBot/workspace/useWorkspaceOverviewState.test.ts",
]
_FRONTEND_NAME = "frontend_sop_and_board"
_FRONTEND_COMMAND = ["node", "node_modules/vitest/vitest.mjs", "run", *_FRONTEND_TESTS]


def _frontend_step() -> CheckStepResult:
    with tempfile.TemporaryDirectory(prefix="sop_vitest_") as tmp:
        report = Path(tmp) / "vitest.json"
        rc, output, elapsed = _run_cmd(
            [*_FRONTEND_COMMAND, "--reporter=json", f"--outputFile={report}"],
            cwd=DASHBOARD_DIR,
        )
        step = CheckStepResult(
            _FRONTEND_NAME,
            " ".join(_FRONTEND_COMMAND),
            rc,
            elapsed,
            False,
            output[-1000:] or "missing Vitest report",
        )
        if not report.is_file():
            return step
        result = json.loads(report.read_text(encoding="utf-8"))
        suites = result["testResults"]
        executed = {
            Path(s["name"]).resolve()
            for s in suites
            if any(t["status"] == "passed" for t in s["assertionResults"])
        }
        missing = [
            name for name in _FRONTEND_TESTS if (DASHBOARD_DIR / name).resolve() not in executed
        ]
        passed, failed, skipped = (
            int(result[key]) for key in ("numPassedTests", "numFailedTests", "numPendingTests")
        )
        step.counts = {"files": len(suites), "passed": passed, "failed": failed, "skipped": skipped}
        step.summary = f"{len(suites)} files, {passed} passed, {failed} failed, {skipped} skipped"
        step.passed = rc == 0 and result["success"] and not missing and not failed
        if missing:
            step.summary += "; missing passing tests in " + ", ".join(missing)
        if failed:
            step.summary += ": " + ", ".join(
                t["fullName"]
                for s in suites
                for t in s["assertionResults"]
                if t["status"] == "failed"
            )
        return step


def run_qa_cycle(*, with_mutation: bool = True, include_frontend: bool = True) -> dict[str, object]:
    steps: list[CheckStepResult] = []
    started = time.monotonic()
    try:
        meta = _git_meta()
    except _STEP_ERRORS as exc:
        meta = {"branch": "unknown", "head_sha": "unknown", "dirty_files": "unknown"}
        steps.append(_failed_step("git_meta", "git rev-parse / git status", started, exc))

    backend_tests = [
        "tests/unit/db/test_db_pool.py",
        "tests/unit/test_user_locale.py",
        _MODEL_TEST,
        _RUNTIME_TEST,
        _API_TEST,
        "tests/unit/ai_team/test_sop_expert.py",
        "tests/unit/ai_team/test_sop_leases.py",
        "tests/unit/ai_team/test_sop_pytest_subset.py",
        "tests/unit/ai_team/test_task_assignment.py",
        "tests/unit/test_codex_sop_qa_loop.py",
        "tests/unit/test_architecture_boundaries.py",
    ]
    commands: list[tuple[str, list[str], Path]] = [
        (
            "backend_sop_and_boundaries",
            ["uv", "run", "--no-sync", "pytest", *backend_tests, "-q"],
            REPO_ROOT,
        ),
        (
            "size_ledger",
            ["uv", "run", "--no-sync", "python", "scripts/update_size_ledger.py", "--verify"],
            REPO_ROOT,
        ),
        (
            "dead_code_routers",
            ["uv", "run", "--no-sync", "python", "scripts/audit_dead_code.py", "--strict-routers"],
            REPO_ROOT,
        ),
        (
            "ruff_sop",
            [
                "uv",
                "run",
                "--no-sync",
                "ruff",
                "check",
                f"{_DOMAIN}/sop_models.py",
                f"{_DOMAIN}/sop_checks.py",
                f"{_DOMAIN}/sop_store.py",
                f"{_DOMAIN}/sop_runtime.py",
                f"{_DOMAIN}/sop_ai_edit.py",
                f"{_DOMAIN}/sop_expert.py",
                f"{_DOMAIN}/sop_dispatch.py",
                f"{_DOMAIN}/pipeline_stage.py",
                f"{_DOMAIN}/deliverable_store.py",
                f"{_DOMAIN}/deliverables.py",
                f"{_DOMAIN}/approval.py",
                "scripts/codex_sop_qa_loop.py",
                "tests/unit/test_codex_sop_qa_loop.py",
            ],
            REPO_ROOT,
        ),
    ]
    for name, argv, cwd in commands:
        started = time.monotonic()
        try:
            rc, tail, elapsed = _run_cmd(argv, cwd=cwd)
        except _STEP_ERRORS as exc:
            steps.append(_failed_step(name, " ".join(argv), started, exc))
            continue
        steps.append(
            CheckStepResult(
                name=name,
                command=" ".join(argv),
                returncode=rc,
                duration_sec=elapsed,
                passed=(rc == 0),
                summary=tail.splitlines()[-1] if tail else f"exit {rc}",
            )
        )

    if include_frontend:
        started = time.monotonic()
        try:
            steps.append(_frontend_step())
        except _STEP_ERRORS as exc:
            steps.append(_failed_step(_FRONTEND_NAME, " ".join(_FRONTEND_COMMAND), started, exc))
    mutations = []
    if with_mutation and all(s.passed for s in steps):
        for probe in PROBES:
            started = time.monotonic()
            try:
                mutations.append(_run_mutation_probe(probe))
            except _STEP_ERRORS as exc:
                failure = _failed_step(probe.name, f"pytest {probe.nodeid}", started, exc)
                steps.append(failure)
                mutations.append(
                    MutationResult(
                        probe.name,
                        f"{_DOMAIN}/{probe.module}",
                        failure.returncode,
                        False,
                        failure.summary,
                    )
                )

    all_passed = all(s.passed for s in steps) and all(m.caught_by_tests for m in mutations)
    return {
        "timestamp_utc": datetime.now(UTC).isoformat(),
        "git": meta,
        "all_passed": all_passed,
        "steps": [asdict(s) for s in steps],
        "mutations": [asdict(m) for m in mutations],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Codex SOP QA Loop & Mutation Self-Proof")
    parser.add_argument("--once", action="store_true", help="Run a single QA & self-proof cycle")
    parser.add_argument("--interval", type=int, default=600, help="Seconds between loop cycles")
    parser.add_argument("--iterations", type=int, default=1, help="Max loop iterations")
    parser.add_argument("--no-mutation", action="store_true", help="Skip mutation self-proof")
    parser.add_argument("--no-frontend", action="store_true", help="Skip frontend Vitest suite")
    parser.add_argument(
        "--report",
        type=Path,
        default=REPO_ROOT / ".sop-qa-loop" / "latest-report.json",
        help="Path to write JSON report",
    )
    args = parser.parse_args()

    total_runs = 1 if args.once else max(1, args.iterations)
    last_ok = False
    for idx in range(total_runs):
        report = run_qa_cycle(
            with_mutation=not args.no_mutation,
            include_frontend=not args.no_frontend,
        )
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(
            json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        print(json.dumps(report, ensure_ascii=False, indent=2))
        last_ok = bool(report["all_passed"])
        if idx + 1 < total_runs:
            time.sleep(max(5, args.interval))
    return 0 if last_ok else 1


if __name__ == "__main__":
    sys.exit(main())
