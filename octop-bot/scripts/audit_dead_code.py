"""Boundary-aware AST dead-module and unmounted-router auditor for ``src/octop``.

Respects Octop's architectural entrypoints and runtime library hooks (ADR-003):
- Composition & CLI roots: ``octop.launch``, ``octop.cli.main``, ``octop.api.app``
- Package roots & typed markers: ``__init__.py`` packages reachable from roots
- Dynamic/standalone entry modules (e.g. ``python -m`` workers or OS-specific
  compatibility shims imported conditionally on Windows/POSIX).

Reports:
1. FastAPI router modules under ``src/octop/api/routers/`` defining ``APIRouter``
   that are unreachable from ``octop.api.app``.
2. Production modules under ``src/octop/`` unreachable from production roots
   (highlighting test-only zombie shims vs zero-importer orphan modules).

Usage:
    uv run python scripts/audit_dead_code.py
    uv run python scripts/audit_dead_code.py --strict-routers
"""

from __future__ import annotations

import argparse
import ast
import json
from collections import defaultdict, deque
from pathlib import Path

OCTOP_ROOT = Path(__file__).resolve().parents[1]
SRC_ROOT = OCTOP_ROOT / "src"
SRC_OCTOP = SRC_ROOT / "octop"
TESTS_ROOT = OCTOP_ROOT / "tests"

_SKIP_PARTS = frozenset({"dashboard", "library", "bundled", "__pycache__"})

PRODUCTION_ENTRYPOINTS = (
    "octop",
    "octop.__main__",
    "octop.launch",
    "octop.cli.main",
    "octop.api.app",
)

# Standalone ``python -m`` subprocess entrypoints, skill scripts, or OS-conditional shims.
KNOWN_DYNAMIC_OR_SUBPROCESS_MODULES = frozenset(
    {
        "octop.infra.utils.posix_compat",
        "octop.infra.utils.subprocess_io_win",
        "octop.infra.gateway.bot_creators.feishu_bot_creator",
        "octop.infra.gateway.bot_creators.yuanbao_bot_creator",
    }
)


def _is_dynamic_seed_module(mod: str) -> bool:
    if mod in KNOWN_DYNAMIC_OR_SUBPROCESS_MODULES:
        return True
    if mod.endswith(".__main__"):
        return True
    return ".builtin_skills." in mod and ".scripts." in mod


def _iter_modules(base: Path, rel_root: Path) -> dict[str, Path]:
    out: dict[str, Path] = {}
    for p in sorted(base.rglob("*.py")):
        if any(part in _SKIP_PARTS for part in p.parts):
            continue
        rel = p.relative_to(rel_root).with_suffix("")
        parts = list(rel.parts)
        if parts[-1] == "__init__":
            parts = parts[:-1]
        if parts:
            out[".".join(parts)] = p
    return out


def _extract_octop_targets(
    tree: ast.AST,
    cur_mod: str,
    is_pkg_init: bool,
    known: set[str],
) -> set[str]:
    targets: set[str] = set()

    def add_resolved(raw: str) -> None:
        if not raw or not raw.startswith("octop"):
            return
        parts = raw.split(".")
        for idx in range(len(parts), 0, -1):
            cand = ".".join(parts[:idx])
            if cand in known:
                targets.add(cand)
                # Importing a submodule implicitly loads parent packages.
                for p_idx in range(1, idx):
                    parent = ".".join(parts[:p_idx])
                    if parent in known:
                        targets.add(parent)
                return

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                add_resolved(alias.name)
        elif isinstance(node, ast.ImportFrom):
            base = node.module or ""
            if node.level > 0:
                cur = cur_mod.split(".")
                if not is_pkg_init:
                    cur = cur[:-1]
                up = node.level - 1
                if up > 0:
                    cur = cur[:-up]
                base = ".".join(cur + ([base] if base else []))
            add_resolved(base)
            for alias in node.names:
                raw = f"{base}.{alias.name}" if base else alias.name
                add_resolved(raw)
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            val = node.value.strip()
            if val.startswith("."):
                pkg = cur_mod if is_pkg_init else ".".join(cur_mod.split(".")[:-1])
                dots = len(val) - len(val.lstrip("."))
                rem = val.lstrip(".")
                pkg_parts = pkg.split(".")
                up = dots - 1
                if up > 0:
                    pkg_parts = pkg_parts[:-up]
                val = ".".join(pkg_parts + ([rem] if rem else []))
            if val.startswith("octop.") and all(
                part.isidentifier() for part in val.split(":")[0].split(".")
            ):
                add_resolved(val.split(":")[0])

    targets.discard(cur_mod)
    return targets


def _defines_api_router(tree: ast.AST) -> bool:
    return any(
        isinstance(node, ast.Call) and "APIRouter" in ast.unparse(node.func)
        for node in ast.walk(tree)
    )


def run_audit() -> dict[str, object]:
    prod_modules = _iter_modules(SRC_OCTOP, SRC_ROOT)
    known = set(prod_modules)
    prod_graph: dict[str, set[str]] = defaultdict(set)
    router_modules: set[str] = set()

    for mod, path in prod_modules.items():
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        is_init = path.name == "__init__.py"
        prod_graph[mod] = _extract_octop_targets(tree, mod, is_init, known)
        if mod.startswith("octop.api.routers.") and _defines_api_router(tree):
            router_modules.add(mod)

    def bfs(seeds: tuple[str, ...]) -> set[str]:
        seen: set[str] = set()
        queue: deque[str] = deque()
        for s in seeds:
            if s in known and s not in seen:
                seen.add(s)
                queue.append(s)
        while queue:
            cur = queue.popleft()
            for nxt in prod_graph.get(cur, ()):
                if nxt not in seen:
                    seen.add(nxt)
                    queue.append(nxt)
        return seen

    api_reachable = bfs(("octop.api.app",))
    dynamic_seeds = tuple(sorted(m for m in known if _is_dynamic_seed_module(m)))
    prod_seeds = tuple(s for s in (*PRODUCTION_ENTRYPOINTS, *dynamic_seeds) if s in known)
    prod_reachable = bfs(prod_seeds)

    test_imported: set[str] = set()
    if TESTS_ROOT.is_dir():
        for t_path in sorted(TESTS_ROOT.rglob("*.py")):
            tree = ast.parse(t_path.read_text(encoding="utf-8"), filename=str(t_path))
            test_imported |= _extract_octop_targets(tree, "tests", False, known)

    unmounted_routers = sorted(router_modules - api_reachable)
    unreachable = sorted(known - prod_reachable)
    test_only = [m for m in unreachable if m in test_imported]
    completely_orphan = [m for m in unreachable if m not in test_imported]

    return {
        "total_production_modules": len(prod_modules),
        "reachable_production_modules": len(prod_reachable),
        "total_router_modules": len(router_modules),
        "unmounted_routers": unmounted_routers,
        "test_only_modules": test_only,
        "orphan_modules": completely_orphan,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", action="store_true", help="Emit JSON report.")
    parser.add_argument(
        "--strict-routers",
        action="store_true",
        help="Exit non-zero if any FastAPI router module is unmounted from octop.api.app.",
    )
    args = parser.parse_args(argv)

    report = run_audit()
    if args.json:
        print(json.dumps(report, indent=2, ensure_ascii=False))
    else:
        print(
            f"[Backend Dead-Code Audit] scanned {report['total_production_modules']} modules "
            f"({report['reachable_production_modules']} reachable from production roots; "
            f"{report['total_router_modules']} APIRouter modules)."
        )
        unmounted = report["unmounted_routers"]
        assert isinstance(unmounted, list)
        print(f"  Unmounted APIRouter modules: {len(unmounted)}")
        for mod in unmounted:
            print(f"    - {mod}")
        test_only = report["test_only_modules"]
        assert isinstance(test_only, list)
        print(f"  Test-only (production-unreachable) modules: {len(test_only)}")
        for mod in test_only:
            print(f"    - {mod}")
        orphans = report["orphan_modules"]
        assert isinstance(orphans, list)
        print(f"  Zero-importer orphan modules: {len(orphans)}")
        for mod in orphans:
            print(f"    - {mod}")

    if args.strict_routers and report["unmounted_routers"]:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
