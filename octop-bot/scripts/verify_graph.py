"""Cached AST / regex import graphs for fast incremental verification."""

from __future__ import annotations

import ast
import json
import os
import re
import tempfile
from contextlib import suppress
from pathlib import Path

_IMPORT_INDEX_VERSION = 1
_TRANSITIVE_HUB_MODULES = frozenset(
    {
        "octop.api.app",
        "octop.cli.main",
        "octop.infra.agents.manager",
        "octop.infra.db.services",
        "octop.infra.gateway.gateway",
        "octop.infra.server",
        "tests.support.app",
        "tests.support.auth",
        "tests.support.harness",
        "tests.support.scenarios",
    }
)
_UI_IMPORT_RE = re.compile(
    r"""(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)"""
)


def _extract_file_imports(path: Path, current_module: str = "") -> set[str]:
    source = path.read_text(encoding="utf-8-sig")
    imports: set[str] = set()
    if current_module:
        pkg_parts = (
            current_module.split(".")
            if path.name == "__init__.py"
            else current_module.split(".")[:-1]
        )
    else:
        pkg_parts = []
    for node in ast.walk(ast.parse(source, filename=str(path))):
        if isinstance(node, ast.ImportFrom):
            base = node.module or ""
            if node.level > 0 and pkg_parts:
                up = max(0, len(pkg_parts) - (node.level - 1))
                prefix = ".".join(pkg_parts[:up])
                base = f"{prefix}.{base}".strip(".") if base else prefix
            if base:
                imports.add(base)
                imports.update(f"{base}.{alias.name}" for alias in node.names)
        elif isinstance(node, ast.Import):
            imports.update(alias.name for alias in node.names)
    return imports


def module_name_for_path(rel_posix: str) -> str:
    base = rel_posix.removeprefix("src/") if rel_posix.startswith("src/") else rel_posix
    return base.removesuffix(".py").replace("/", ".").removesuffix(".__init__")


def load_python_import_index(root: Path) -> dict[str, set[str]]:
    """Build or update an mtime-validated AST import map for ``src/`` and ``tests/``."""
    cache_dir = root / ".pytest_cache"
    cache_file = cache_dir / "verify_import_index.json"
    cached_files: dict[str, list[object]] = {}
    if cache_file.is_file():
        with suppress(Exception):
            payload = json.loads(cache_file.read_text(encoding="utf-8"))
            if (
                isinstance(payload, dict)
                and payload.get("version") == _IMPORT_INDEX_VERSION
                and isinstance(payload.get("files"), dict)
            ):
                cached_files = payload["files"]

    updated_files: dict[str, list[object]] = {}
    result: dict[str, set[str]] = {}
    dirty = False

    scan_roots = [
        (root / "tests", "test_*.py", True),
        (root / "tests" / "support", "*.py", False),
        (root / "src" / "octop", "*.py", False),
    ]
    seen_rels: set[str] = set()
    for base_dir, pattern, skip_live in scan_roots:
        if not base_dir.is_dir():
            continue
        for file_path in base_dir.rglob(pattern):
            if not file_path.is_file():
                continue
            rel_parts = file_path.relative_to(root).parts
            if skip_live and "live" in rel_parts:
                continue
            rel = file_path.relative_to(root).as_posix()
            if rel in seen_rels:
                continue
            seen_rels.add(rel)
            try:
                st = file_path.stat()
            except OSError:
                continue
            entry = cached_files.get(rel)
            if (
                isinstance(entry, list)
                and len(entry) == 3
                and entry[0] == st.st_mtime_ns
                and entry[1] == st.st_size
                and isinstance(entry[2], list)
            ):
                names = {str(x) for x in entry[2]}
                updated_files[rel] = entry
                result[rel] = names
                continue
            try:
                names = _extract_file_imports(file_path, module_name_for_path(rel))
            except SyntaxError:
                names = set()
            updated_files[rel] = [st.st_mtime_ns, st.st_size, sorted(names)]
            result[rel] = names
            dirty = True

    if dirty or len(updated_files) != len(cached_files):
        with suppress(OSError):
            cache_dir.mkdir(parents=True, exist_ok=True)
            fd, tmp_name = tempfile.mkstemp(dir=cache_dir, prefix="verify_idx_", suffix=".tmp")
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as fh:
                    json.dump(
                        {"version": _IMPORT_INDEX_VERSION, "files": updated_files},
                        fh,
                        separators=(",", ":"),
                    )
                os.replace(tmp_name, cache_file)
            except Exception:
                with suppress(OSError):
                    os.unlink(tmp_name)
    return result


def transitive_impacted_tests(root: Path, modules: set[str], paths: set[str]) -> set[str]:
    """Expand leaf modules across domain consumers without fanning out through global hubs."""
    index = load_python_import_index(root)
    expanded = set(modules)
    non_test_modules = {
        rel: (module_name_for_path(rel), names)
        for rel, names in index.items()
        if not (rel.startswith("tests/") and Path(rel).name.startswith("test_"))
    }
    for _ in range(2):
        added: set[str] = set()
        for mod_name, names in non_test_modules.values():
            if mod_name in _TRANSITIVE_HUB_MODULES:
                continue
            if mod_name not in expanded and (names & expanded):
                added.add(mod_name)
                pkg = mod_name.rpartition(".")[0]
                if (
                    pkg
                    and pkg not in _TRANSITIVE_HUB_MODULES
                    and (root / "src" / Path(*pkg.split(".")) / "__init__.py").is_file()
                ):
                    init_rel = f"src/{pkg.replace('.', '/')}/__init__.py"
                    if index.get(init_rel, set()) & (expanded | added):
                        added.add(pkg)
        if not added:
            break
        expanded.update(added)

    found = {
        rel
        for rel, names in index.items()
        if rel.startswith("tests/")
        and Path(rel).name.startswith("test_")
        and bool(names & expanded)
    }
    all_tests = [
        rel for rel in index if rel.startswith("tests/") and Path(rel).name.startswith("test_")
    ]
    for p in paths:
        if p.startswith(("src/octop/api/routers/", "src/octop/infra/db/repos/")):
            prefix = (
                "src/octop/api/routers/"
                if p.startswith("src/octop/api/routers/")
                else "src/octop/infra/db/repos/"
            )
            parts = Path(p.removeprefix(prefix)).parts
            stem = Path(parts[0]).stem
            if stem and not stem.startswith("_"):
                for rel in all_tests:
                    if f"test_{stem}" in Path(rel).stem:
                        found.add(rel)
        elif p == "tests/integration/conftest.py" and "tests/integration/test_health.py" in index:
            found.add("tests/integration/test_health.py")
    return found


def _resolve_ui_import(importer_rel: str, spec: str) -> str | None:
    if spec.startswith("@/"):
        base = Path("src") / spec.removeprefix("@/")
    elif spec.startswith("."):
        base = Path(importer_rel).parent / spec
    else:
        return None
    norm = Path(os.path.normpath(base.as_posix())).as_posix()
    return norm.removesuffix(".tsx").removesuffix(".ts")


def fast_ui_related_tests(root: Path, dashboard: Path, sources: list[str]) -> list[str] | None:
    """Resolve impacted frontend test files in milliseconds via cached import edges."""
    src_root = dashboard / "src"
    if not src_root.is_dir():
        return None
    cache_dir = root / ".pytest_cache"
    cache_file = cache_dir / "verify_ui_import_index.json"
    cached_files: dict[str, list[object]] = {}
    if cache_file.is_file():
        with suppress(Exception):
            payload = json.loads(cache_file.read_text(encoding="utf-8"))
            if isinstance(payload, dict) and isinstance(payload.get("files"), dict):
                cached_files = payload["files"]

    updated: dict[str, list[object]] = {}
    graph: dict[str, set[str]] = {}
    dirty = False

    for fp in src_root.rglob("*"):
        if not fp.is_file() or fp.suffix not in (".ts", ".tsx"):
            continue
        rel = fp.relative_to(dashboard).as_posix()
        try:
            st = fp.stat()
        except OSError:
            continue
        entry = cached_files.get(rel)
        if (
            isinstance(entry, list)
            and len(entry) == 3
            and entry[0] == st.st_mtime_ns
            and entry[1] == st.st_size
            and isinstance(entry[2], list)
        ):
            edges = {str(x) for x in entry[2]}
            updated[rel] = entry
            graph[rel] = edges
            continue
        text = fp.read_text(encoding="utf-8", errors="ignore")
        edges = set()
        for m in _UI_IMPORT_RE.finditer(text):
            spec = m.group(1) or m.group(2) or ""
            resolved = _resolve_ui_import(rel, spec)
            if resolved:
                edges.add(resolved)
        updated[rel] = [st.st_mtime_ns, st.st_size, sorted(edges)]
        graph[rel] = edges
        dirty = True

    if dirty or len(updated) != len(cached_files):
        with suppress(OSError):
            cache_dir.mkdir(parents=True, exist_ok=True)
            fd, tmp_name = tempfile.mkstemp(dir=cache_dir, prefix="verify_ui_", suffix=".tmp")
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as fh:
                    json.dump({"files": updated}, fh, separators=(",", ":"))
                os.replace(tmp_name, cache_file)
            except Exception:
                with suppress(OSError):
                    os.unlink(tmp_name)

    target_stems = {
        s.removesuffix(".tsx").removesuffix(".ts")
        for s in sources
        if not s.endswith((".test.ts", ".test.tsx"))
    }
    explicit_tests = {s for s in sources if s.endswith((".test.ts", ".test.tsx"))}
    for stem in list(target_stems):
        if stem.endswith("/index"):
            target_stems.add(stem.removesuffix("/index"))

    while True:
        added_stems: set[str] = set()
        for rel, edges in graph.items():
            if rel.endswith((".test.ts", ".test.tsx")):
                continue
            if edges & target_stems:
                st_key = rel.removesuffix(".tsx").removesuffix(".ts")
                if st_key not in target_stems:
                    added_stems.add(st_key)
                    if st_key.endswith("/index"):
                        added_stems.add(st_key.removesuffix("/index"))
        if not added_stems:
            break
        target_stems.update(added_stems)

    matched_tests = set(explicit_tests)
    for rel, edges in graph.items():
        if rel.endswith((".test.ts", ".test.tsx")) and (edges & target_stems):
            matched_tests.add(rel)
    if not matched_tests:
        return None
    return sorted(matched_tests)
