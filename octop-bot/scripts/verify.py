"""Run local checks for explicit files, the staged diff, or both full suites."""

from __future__ import annotations

import argparse
import ast
import os
import subprocess
from pathlib import Path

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
FRONTEND = {
    "dashboard/package.json",
    "dashboard/package-lock.json",
    "dashboard/vite.config.ts",
    "dashboard/vitest.config.ts",
    "dashboard/src/App.tsx",
    "dashboard/src/main.tsx",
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


def importing_tests(modules: set[str]) -> set[str]:
    """Find direct imports, including 'from package import module'."""
    found: set[str] = set()
    for path in (ROOT / "tests").rglob("test_*.py"):
        if "live" in path.relative_to(ROOT).parts:
            continue
        source = path.read_text(encoding="utf-8-sig")
        if not any(mod.rpartition(".")[0] in source for mod in modules):
            continue
        for node in ast.walk(ast.parse(source, filename=str(path))):
            if isinstance(node, ast.ImportFrom) and node.module:
                names = {node.module, *(f"{node.module}.{alias.name}" for alias in node.names)}
            elif isinstance(node, ast.Import):
                names = {alias.name for alias in node.names}
            else:
                continue
            if names & modules:
                found.add(path.relative_to(ROOT).as_posix())
                break
    return found


def checks(paths: set[str], *, full: bool = False) -> list[tuple[Path, list[str]]]:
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
                p.startswith("dashboard/src/context/") and p.endswith(("Context.ts", "Context.tsx"))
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
            direct = importing_tests(modules)
            if not direct:
                print(
                    "No direct Python test imports found. Select scenarios per AGENTS.md section 6."
                )
            targets.update(direct)
        if any(p.startswith("src/octop/i18n/") for p in paths):
            targets = {p for p in targets if not p.startswith("tests/unit/i18n/")}
            targets.add("tests/unit/i18n")
        elif any(p.startswith("dashboard/src/locales/") for p in paths):
            targets.add("tests/unit/i18n/test_dashboard_locale_keys.py")
        if targets:
            commands.append((ROOT, [*PYTEST, "-q", *sorted(targets)]))

    if frontend:
        commands.append((DASHBOARD, [*VITEST, "run"]))
    elif has_app_code:
        commands.append((DASHBOARD, [*VITEST, "related", "--run", "--passWithNoTests", *sources]))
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


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--staged", action="store_true")
    mode.add_argument("--full", action="store_true")
    parser.add_argument("files", nargs="*", type=Path)
    args = parser.parse_args()
    if bool(args.files) == (args.staged or args.full):
        parser.error("specify files, --staged or --full")
    paths = staged_paths() if args.staged else set()
    env = None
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
    for path in args.files:
        file = path.resolve()
        if not file.is_file() or not file.is_relative_to(ROOT):
            parser.error(f"expected a project file: {path}")
        paths.add(file.relative_to(ROOT).as_posix())

    commands = checks(paths, full=args.full)
    if not commands:
        print("No automatic checks selected. Follow AGENTS.md section 6 for manual verification.")
    failed = False
    for cwd, command in commands:
        print(f"[{cwd.name}] {subprocess.list2cmdline(command)}", flush=True)
        if subprocess.run(command, cwd=cwd, env=env).returncode:
            failed = True
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
