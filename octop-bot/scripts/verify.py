"""Run local checks for explicit files, the staged diff, or both full suites."""

from __future__ import annotations

import argparse
import concurrent.futures
import os
import shutil
import subprocess
import sys
from collections.abc import Iterator  # noqa: F401
from contextlib import suppress
from pathlib import Path

try:
    from scripts.verify_graph import (
        fast_ui_related_tests,
        load_python_import_index,
        transitive_impacted_tests,
    )
except ModuleNotFoundError:  # pragma: no cover - direct script execution
    from verify_graph import (  # type: ignore[import-not-found,no-redef]
        fast_ui_related_tests,
        load_python_import_index,
        transitive_impacted_tests,
    )

ROOT = Path(__file__).resolve().parents[1]
DASHBOARD = ROOT / "dashboard"
DESKTOP = ROOT / "desktop/src"
UV = ["uv", "run", "--no-sync"]
PYTEST = [*UV, "pytest", "-m", "not live"]
VITEST = ["node", "node_modules/vitest/vitest.mjs"]
PRETTIER = ["node", "node_modules/prettier/bin/prettier.cjs", "--check", "--end-of-line", "auto"]
CORE = {
    "src/octop/config.py",
    "src/octop/launch.py",
    "src/octop/infra/server.py",
    "src/octop/api/app.py",
    "src/octop/api/middleware/jwt_auth.py",
    "src/octop/infra/users/permissions.py",
}
BACKEND = {"pyproject.toml", "uv.lock", "conftest.py", "tests/conftest.py"}
FAST_BACKEND = {"pyproject.toml", "uv.lock"}
FRONTEND = {
    "dashboard/package.json",
    "dashboard/package-lock.json",
    "dashboard/vite.config.ts",
    "dashboard/vitest.config.ts",
    "dashboard/src/App.tsx",
    "dashboard/src/main.tsx",
    "dashboard/src/test/setup.ts",
}
FAST_FRONTEND = {
    "dashboard/package.json",
    "dashboard/package-lock.json",
    "dashboard/vitest.config.ts",
    "dashboard/src/test/setup.ts",
}


def staged_paths() -> set[str]:
    # Linked-worktree hooks set GIT_DIR, so Git can treat cwd as the worktree root.
    output = subprocess.check_output(
        [
            "git",
            "diff",
            "--cached",
            f"--relative={ROOT.name}/",
            "--name-only",
            "--no-renames",
            "-z",
            "--",
            ROOT.name,
        ],
        cwd=ROOT.parent,
    )
    return {os.fsdecode(name) for name in output.split(b"\0") if name}


def changed_paths(since: str | None = None) -> set[str]:
    """Collect modified, staged, deleted, and untracked paths under ``octop-bot``."""
    prefix = f"{ROOT.name}/"
    paths: set[str] = set()
    if since:
        diff_out = subprocess.check_output(
            [
                "git",
                "diff",
                f"--relative={prefix}",
                "--name-only",
                "--no-renames",
                "-z",
                since,
                "--",
                ROOT.name,
            ],
            cwd=ROOT.parent,
        )
        paths.update(os.fsdecode(item) for item in diff_out.split(b"\0") if item)
    status_out = subprocess.check_output(
        ["git", "status", "--porcelain=v1", "-z", "-uall", "--", ROOT.name],
        cwd=ROOT.parent,
    )
    entries = status_out.split(b"\0")
    idx = 0
    while idx < len(entries):
        raw = entries[idx]
        idx += 1
        if not raw or len(raw) < 4:
            continue
        xy = os.fsdecode(raw[:2])
        rel = os.fsdecode(raw[3:])
        if rel.startswith(prefix):
            paths.add(rel.removeprefix(prefix))
        if "R" in xy or "C" in xy:
            if idx < len(entries) and entries[idx]:
                orig = os.fsdecode(entries[idx])
                if orig.startswith(prefix):
                    paths.add(orig.removeprefix(prefix))
            idx += 1
    if not paths and not since:
        with suppress(subprocess.CalledProcessError):
            fallback = subprocess.check_output(
                [
                    "git",
                    "diff",
                    f"--relative={prefix}",
                    "--name-only",
                    "--no-renames",
                    "-z",
                    "HEAD~1",
                    "HEAD",
                    "--",
                    ROOT.name,
                ],
                cwd=ROOT.parent,
            )
            paths.update(os.fsdecode(item) for item in fallback.split(b"\0") if item)
            if paths:
                print(
                    "[verify] Working tree clean; verifying last commit (HEAD~1..HEAD).",
                    flush=True,
                )
    return paths


def importing_tests(modules: set[str]) -> set[str]:
    """Find direct imports, including 'from package import module'."""
    if not modules:
        return set()
    index = load_python_import_index(ROOT)
    return {
        rel
        for rel, names in index.items()
        if rel.startswith("tests/") and Path(rel).name.startswith("test_") and bool(names & modules)
    }


def checks(
    paths: set[str], *, full: bool = False, fast: bool = False
) -> list[tuple[Path, list[str]]]:
    if fast and not full:
        both = False
        backend = bool(paths & FAST_BACKEND) or any(
            p.startswith("src/octop/infra/db/migrations/") for p in paths
        )
        frontend = bool(paths & FAST_FRONTEND) or any(
            p.startswith("dashboard/tsconfig") and p.endswith(".json") for p in paths
        )
    else:
        both = full or bool(paths & CORE)
        backend = (
            both or bool(paths & BACKEND) or any(p.startswith("src/octop/infra/db/") for p in paths)
        )
        frontend = (
            both
            or bool(paths & FRONTEND)
            or any(
                (p.startswith("dashboard/tsconfig") and p.endswith(".json"))
                or (
                    p.startswith("dashboard/src/context/")
                    and p.endswith(("Context.ts", "Context.tsx"))
                )
                for p in paths
            )
        )
    files = {p for p in paths if (ROOT / p).is_file()}
    commands: list[tuple[Path, list[str]]] = []
    python = sorted(p for p in files if p.endswith(".py"))
    if python:
        commands.append((ROOT, [*UV, "ruff", "check", "--", *python]))
        commands.append((ROOT, [*UV, "ruff", "format", "--check", "--", *python]))
        runtime = [p for p in python if p.startswith("src/octop/")]
        if runtime:
            commands.append((ROOT, [*UV, "mypy", "--follow-imports=silent", *runtime]))

    ui = sorted(
        p.removeprefix("dashboard/")
        for p in files
        if p.startswith("dashboard/src/") and p.endswith((".ts", ".tsx", ".less", ".css", ".json"))
    )
    if ui:
        commands.append((DASHBOARD, [*PRETTIER, *ui]))
    sources = [p for p in ui if p.endswith((".ts", ".tsx"))]
    has_app_code = any(not p.endswith((".test.ts", ".test.tsx")) for p in sources)
    if has_app_code:
        commands.append((DASHBOARD, ["node", "node_modules/typescript/bin/tsc", "-b"]))

    if backend:
        commands.append((ROOT, [*PYTEST, "-n", "auto"]))
    else:
        targets = {p for p in python if p.startswith("tests/") and Path(p).name.startswith("test_")}
        modules = {
            p.removeprefix("src/").removesuffix(".py").replace("/", ".").removesuffix(".__init__")
            for p in paths
            if p.startswith(("src/octop/", "scripts/", "tests/support/")) and p.endswith(".py")
        }
        if modules:
            found_tests: set[str] = set()
            unresolved: set[str] = set()
            for mod in modules:
                hits = importing_tests({mod})
                if hits:
                    found_tests.update(hits)
                else:
                    unresolved.add(mod)
            if unresolved:
                found_tests.update(transitive_impacted_tests(ROOT, unresolved, paths))
            if not found_tests:
                print(
                    "No direct Python test imports found. Select scenarios per AGENTS.md section 6."
                )
            targets.update(found_tests)
        if fast and "tests/integration/conftest.py" in paths:
            targets.update(transitive_impacted_tests(ROOT, set(), paths))
        if any(p.startswith("src/octop/i18n/") for p in paths):
            targets = {p for p in targets if not p.startswith("tests/unit/i18n/")}
            targets.add("tests/unit/i18n")
        elif any(p.startswith("dashboard/src/locales/") for p in paths):
            targets.add("tests/unit/i18n/test_dashboard_locale_keys.py")
        if targets:
            sorted_targets = sorted(targets)
            pytest_args = ["-n", "auto", "-q"] if fast and len(sorted_targets) >= 12 else ["-q"]
            commands.append((ROOT, [*PYTEST, *pytest_args, *sorted_targets]))

    if frontend:
        commands.append((DASHBOARD, [*VITEST, "run"]))
    elif has_app_code:
        ui_tests = fast_ui_related_tests(ROOT, DASHBOARD, sources) if fast else None
        if ui_tests is not None:
            if ui_tests:
                commands.append((DASHBOARD, [*VITEST, "run", *ui_tests]))
            else:
                print(
                    "[verify] No frontend unit tests directly import the changed UI files.",
                    flush=True,
                )
        else:
            commands.append(
                (DASHBOARD, [*VITEST, "related", "--run", "--passWithNoTests", *sources])
            )
    elif sources:
        commands.append((DASHBOARD, [*VITEST, "run", *sources]))

    desktop = set()
    for name in paths:
        if name.startswith("desktop/src/") and name.endswith((".ts", ".mjs")):
            src = Path(name.removeprefix("desktop/src/"))
            test = src if src.stem.endswith(".test") else src.with_suffix(".test" + src.suffix)
            if (DESKTOP / test).is_file():
                desktop.add(test.as_posix())
    if desktop:
        commands.append(
            (
                DESKTOP,
                [
                    "node",
                    "--experimental-strip-types",
                    "--import",
                    "./scripts/register-extensionless-ts.mjs",
                    "--test",
                    "--test-concurrency=4",
                    *sorted(desktop),
                ],
            )
        )
    return commands


def _is_heavy_suite_run(commands: list[tuple[Path, list[str]]]) -> bool:
    full_backend = [*PYTEST, "-n", "auto"]
    full_frontend = [*VITEST, "run"]
    return any(cmd in (full_backend, full_frontend) for _, cmd in commands)


def _apply_cool_policy(command: list[str], *, cool: bool) -> list[str]:
    if not cool or sys.platform != "darwin":
        return command
    taskpolicy = shutil.which("taskpolicy") or "/usr/sbin/taskpolicy"
    if not Path(taskpolicy).is_file():
        return command
    # -b binds the process tree to Background QoS (Apple Silicon Efficiency cores).
    return [taskpolicy, "-b", *command]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--staged", action="store_true")
    mode.add_argument("--changed", action="store_true")
    mode.add_argument("--full", action="store_true")
    parser.add_argument("--since", type=str, default=None)
    parser.add_argument("--fast", action="store_true")
    parser.add_argument("--cool", action="store_true")
    parser.add_argument("files", nargs="*", type=Path)
    args = parser.parse_args()
    has_mode = args.staged or args.changed or args.full or bool(args.since)
    if bool(args.files) == has_mode:
        parser.error("specify files, --changed, --since, --staged or --full")

    use_fast = args.fast or args.changed or bool(args.since)
    if args.staged:
        paths = staged_paths()
    elif args.changed or args.since:
        paths = changed_paths(args.since)
    else:
        paths = set()

    env: dict[str, str] | None = None
    if args.staged:
        # Read the hook's index above, then let test repositories use their own index and authors.
        local = subprocess.check_output(
            ["git", "rev-parse", "--local-env-vars"], cwd=ROOT, text=True
        )
        excluded = set(local.splitlines())
        env = {
            key: value
            for key, value in os.environ.items()
            if key not in excluded and not key.startswith(("GIT_AUTHOR_", "GIT_COMMITTER_"))
        }
    if args.cool:
        env = dict(os.environ if env is None else env)
        env.setdefault("OCTOP_TEST_PROFILE", "cool")
        env.setdefault("VITEST_MAX_THREADS", "2")

    for path in args.files:
        file = path.resolve()
        if not file.is_file() or not file.is_relative_to(ROOT):
            parser.error(f"expected a project file: {path}")
        paths.add(file.relative_to(ROOT).as_posix())

    commands = (
        checks(paths, full=args.full, fast=True) if use_fast else checks(paths, full=args.full)
    )
    if not commands:
        print("No automatic checks selected. Follow AGENTS.md section 6 for manual verification.")
    failed = False
    heavy = _is_heavy_suite_run(commands)
    if use_fast and not heavy and len(commands) > 1:
        exec_items = [(cwd, _apply_cool_policy(cmd, cool=args.cool)) for cwd, cmd in commands]
        for cwd, exec_cmd in exec_items:
            print(f"[{cwd.name}] {subprocess.list2cmdline(exec_cmd)}", flush=True)
        with concurrent.futures.ThreadPoolExecutor(max_workers=min(3, len(exec_items))) as pool:
            futures = [
                pool.submit(
                    subprocess.run,
                    exec_cmd,
                    cwd=cwd,
                    env=env,
                    capture_output=True,
                    text=True,
                )
                for cwd, exec_cmd in exec_items
            ]
            for fut in futures:
                res = fut.result()
                if res.stdout:
                    sys.stdout.write(res.stdout)
                if res.stderr:
                    sys.stderr.write(res.stderr)
                if res.returncode:
                    failed = True
        sys.stdout.flush()
        sys.stderr.flush()
        return int(failed)

    for cwd, command in commands:
        exec_cmd = _apply_cool_policy(command, cool=args.cool)
        print(f"[{cwd.name}] {subprocess.list2cmdline(exec_cmd)}", flush=True)
        if subprocess.run(exec_cmd, cwd=cwd, env=env).returncode:
            failed = True
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
