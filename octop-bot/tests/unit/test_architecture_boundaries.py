"""Enforceable architecture boundary and dependency hygiene tests (AGENTS.md §5 & §8)."""

from __future__ import annotations

import ast
import importlib.util
import json
import re
import tomllib
from collections import defaultdict
from pathlib import Path
from types import ModuleType

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SRC_OCTOP = REPO_ROOT / "src" / "octop"
PYPROJECT = REPO_ROOT / "pyproject.toml"

_LEGACY_TOP_LEVEL_PREFIXES = (
    "octop.agents",
    "octop.channels",
    "octop.db",
    "octop.users",
    "octop.utils",
    "octop.errors",
    "octop.server",
    "octop.shared",
)

_SKIP_TREE_PARTS = frozenset({"dashboard", "library", "bundled"})


def _iter_python_modules() -> list[tuple[str, Path]]:
    out: list[tuple[str, Path]] = []
    for p in sorted(SRC_OCTOP.rglob("*.py")):
        if any(part in _SKIP_TREE_PARTS for part in p.parts):
            continue
        rel = p.relative_to(REPO_ROOT / "src").with_suffix("")
        parts = list(rel.parts)
        if parts[-1] == "__init__":
            parts = parts[:-1]
        out.append((".".join(parts), p))
    return out


_Imports = tuple[dict[str, set[str]], list[tuple[str, str, int, str, bool, bool]]]


@pytest.fixture(scope="module")
def runtime_imports() -> _Imports:
    """Return ``(top_level_graph, detailed_edges)`` across ``src/octop``."""
    modules = _iter_python_modules()
    known = {mod for mod, _ in modules}

    def resolve_target(raw: str) -> str | None:
        if not raw or not raw.startswith("octop"):
            return None
        parts = raw.split(".")
        for idx in range(len(parts), 0, -1):
            cand = ".".join(parts[:idx])
            if cand in known:
                return cand
        return None

    top_graph: dict[str, set[str]] = {mod: set() for mod in known}
    edges: list[tuple[str, str, int, str, bool, bool]] = []

    def walk(
        node: ast.AST,
        cur_mod: str,
        cur_rel: str,
        cur_path: Path,
        *,
        in_tc: bool = False,
        in_fn: bool = False,
    ) -> None:
        for child in ast.iter_child_nodes(node):
            if isinstance(child, ast.If):
                is_tc = "TYPE_CHECKING" in ast.unparse(child.test)
                walk(child, cur_mod, cur_rel, cur_path, in_tc=in_tc or is_tc, in_fn=in_fn)
            elif isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                walk(child, cur_mod, cur_rel, cur_path, in_tc=in_tc, in_fn=True)
            elif isinstance(child, ast.Import):
                for alias in child.names:
                    tgt = resolve_target(alias.name)
                    edges.append((cur_mod, cur_rel, child.lineno, tgt or alias.name, in_tc, in_fn))
                    if tgt and tgt != cur_mod and not in_tc and not in_fn:
                        top_graph[cur_mod].add(tgt)
            elif isinstance(child, ast.ImportFrom):
                base = child.module or ""
                if child.level > 0:
                    cur = cur_mod.split(".")
                    if cur_path.name != "__init__.py":
                        cur = cur[:-1]
                    up = child.level - 1
                    if up > 0:
                        cur = cur[:-up]
                    base = ".".join(cur + ([base] if base else []))
                for alias in child.names:
                    raw = f"{base}.{alias.name}" if base else alias.name
                    tgt = resolve_target(raw) or resolve_target(base)
                    edges.append((cur_mod, cur_rel, child.lineno, tgt or raw, in_tc, in_fn))
                    if tgt and tgt != cur_mod and not in_tc and not in_fn:
                        top_graph[cur_mod].add(tgt)
            else:
                walk(child, cur_mod, cur_rel, cur_path, in_tc=in_tc, in_fn=in_fn)

    for mod, py_path in modules:
        rel_str = py_path.relative_to(REPO_ROOT).as_posix()
        tree = ast.parse(py_path.read_text(encoding="utf-8"), filename=str(py_path))
        walk(tree, mod, rel_str, py_path)

    return top_graph, edges


def test_module_layer_boundaries_and_hard_bans(runtime_imports: _Imports) -> None:
    """Enforce AGENTS.md §5 & §8 module dependency directions across all runtime imports."""
    _, edges = runtime_imports
    violations: list[str] = []

    for mod, rel_str, lineno, target, in_tc, _in_fn in edges:
        if any(target == p or target.startswith(p + ".") for p in _LEGACY_TOP_LEVEL_PREFIXES):
            violations.append(
                f"{rel_str}:{lineno} imports removed legacy namespace {target!r}; "
                "use octop.infra.* instead (AGENTS.md §8)."
            )
        if in_tc or not (target == "octop" or target.startswith("octop.")):
            continue
        if target == mod:
            continue

        if mod == "octop.config" and target.startswith(
            ("octop.infra", "octop.api", "octop.cli", "octop.launch")
        ):
            violations.append(
                f"{rel_str}:{lineno}: octop.config must stay free of upper-layer imports ({target})."
            )
        elif mod.startswith("octop.infra"):
            if target.startswith(("octop.api", "octop.cli")) or target == "octop.launch":
                violations.append(
                    f"{rel_str}:{lineno}: infra/ must never import transport layer {target} (AGENTS.md §5)."
                )
            if mod.startswith("octop.infra.utils") and not target.startswith(
                ("octop.infra.utils", "octop.config")
            ):
                violations.append(
                    f"{rel_str}:{lineno}: infra/utils/ leaf module must not import domain module {target}."
                )
            if mod.startswith("octop.infra.db.repos") and not target.startswith(
                ("octop.infra.db", "octop.infra.utils", "octop.infra.errors", "octop.config")
            ):
                violations.append(
                    f"{rel_str}:{lineno}: infra/db/repos/ must contain SQL/repo code only and "
                    f"must not import domain package {target}; move shared specs/SQL helpers to "
                    "octop.infra.db or octop.infra.utils."
                )
        elif mod.startswith("octop.api"):
            if target.startswith("octop.cli") or target == "octop.launch":
                violations.append(
                    f"{rel_str}:{lineno}: api/ must not import cli/ or launch.py ({target})."
                )
            if target.startswith("octop.infra.db.repos"):
                violations.append(
                    f"{rel_str}:{lineno}: api/ must not import infra/db/repos/* at runtime ({target}); "
                    "access repositories via server.services.*_repo or infra domain services."
                )
        elif mod.startswith("octop.cli") and target.startswith("octop.api"):
            violations.append(
                f"{rel_str}:{lineno}: cli/ must not import api/ ({target}); wire via launch.py or infra/."
            )

    assert not violations, "Architecture layer violations detected:\n" + "\n".join(violations)


def test_no_runtime_circular_dependencies(runtime_imports: _Imports) -> None:
    """Ensure top-level module imports across src/octop form a strict DAG (zero SCC cycles)."""
    top_graph, _ = runtime_imports

    idx_counter = 0
    stack: list[str] = []
    on_stack: set[str] = set()
    index: dict[str, int] = {}
    lowlink: dict[str, int] = {}
    cycles: list[list[str]] = []

    def strongconnect(v: str) -> None:
        nonlocal idx_counter
        index[v] = idx_counter
        lowlink[v] = idx_counter
        idx_counter += 1
        stack.append(v)
        on_stack.add(v)
        for w in sorted(top_graph.get(v, ())):
            if w not in index:
                strongconnect(w)
                lowlink[v] = min(lowlink[v], lowlink[w])
            elif w in on_stack:
                lowlink[v] = min(lowlink[v], index[w])
        if lowlink[v] == index[v]:
            scc: list[str] = []
            while True:
                w = stack.pop()
                on_stack.remove(w)
                scc.append(w)
                if w == v:
                    break
            if len(scc) > 1:
                cycles.append(sorted(scc))

    for mod in sorted(top_graph):
        if mod not in index:
            strongconnect(mod)

    assert not cycles, f"Top-level circular dependencies detected in src/octop: {cycles}"


def test_launch_is_sole_infra_server_and_api_app_composer(runtime_imports: _Imports) -> None:
    """AGENTS.md §5: Only launch.py may import both infra.server and api.app in the same module."""
    _, edges = runtime_imports
    by_mod: dict[str, set[str]] = defaultdict(set)
    for mod, _rel, _line, target, in_tc, _in_fn in edges:
        if not in_tc:
            by_mod[mod].add(target)

    offenders = [
        mod
        for mod, targets in sorted(by_mod.items())
        if mod != "octop.launch" and "octop.infra.server" in targets and "octop.api.app" in targets
    ]
    assert not offenders, (
        f"Only octop.launch may compose octop.infra.server and octop.api.app; found: {offenders}"
    )


def test_mypy_strict_has_no_untyped_defs_exemptions_for_octop() -> None:
    """Ensure pyproject.toml never re-introduces disallow_untyped_defs=false on src/octop."""
    data = tomllib.loads(PYPROJECT.read_text(encoding="utf-8"))
    overrides = data.get("tool", {}).get("mypy", {}).get("overrides", [])
    exemptions: list[str] = []
    for entry in overrides:
        if entry.get("disallow_untyped_defs") is False:
            mods = entry.get("module", [])
            if isinstance(mods, str):
                mods = [mods]
            for m in mods:
                if m == "octop" or m.startswith("octop."):
                    exemptions.append(m)
    assert not exemptions, (
        f"disallow_untyped_defs = false is forbidden for octop modules in pyproject.toml: {exemptions}"
    )


def test_ai_team_domain_public_surface_and_leaf_isolation() -> None:
    """Enforce Deep Modules & Acyclic Common Leaf on octop.infra.bot_groups.ai_team_domain."""
    legacy_shim = SRC_OCTOP / "infra" / "bot_groups" / "ai_team.py"
    assert not legacy_shim.exists(), "Legacy wildcard shim ai_team.py must stay deleted."

    from octop.infra.bot_groups import ai_team_domain

    private_exports = [name for name in ai_team_domain.__all__ if name.startswith("_")]
    assert not private_exports, (
        f"ai_team_domain.__all__ must not leak private underscore helpers: {private_exports}"
    )

    common_path = SRC_OCTOP / "infra" / "bot_groups" / "ai_team_domain" / "common.py"
    tree = ast.parse(common_path.read_text(encoding="utf-8"))
    sibling_imports: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and (
            node.level > 0 or (node.module and "ai_team_domain" in node.module)
        ):
            sibling_imports.append(f"L{node.lineno}: {node.module}")
    assert not sibling_imports, (
        f"ai_team_domain/common.py must stay a pure leaf without sibling imports: {sibling_imports}"
    )


def test_bot_ai_team_routes_all_declare_openapi_summary() -> None:
    """AGENTS.md §7 & P1: Every route in bot_ai_team must declare non-empty summary and unique operation_id."""
    from octop.api.routers.bot_ai_team import router

    missing = [
        getattr(route, "path", repr(route))
        for route in router.routes
        if not str(getattr(route, "summary", "") or "").strip()
    ]
    assert not missing, f"bot_ai_team routes missing OpenAPI summary: {missing}"

    op_ids: list[str] = []
    missing_ops: list[str] = []
    for route in router.routes:
        op_id = str(getattr(route, "operation_id", "") or "").strip()
        if not op_id:
            missing_ops.append(getattr(route, "path", repr(route)))
        else:
            op_ids.append(op_id)
    assert not missing_ops, f"bot_ai_team routes missing explicit operation_id: {missing_ops}"
    assert len(op_ids) == len(set(op_ids)), f"Duplicate operation_id in bot_ai_team: {op_ids}"


def test_p1_decomposed_subsystems_are_strictly_acyclic_and_public() -> None:
    """P1: Enforce strict acyclic sub-DAG (including lazy imports) and zero private cross-imports."""
    subsystem_groups = [
        (
            SRC_OCTOP / "infra" / "bot_groups" / "ai_team_domain",
            "octop.infra.bot_groups.ai_team_domain",
            (
                "role_engine_store",
                "external_stage_policy",
                "external_runner",
                "llm_resolver",
                "llm",
                "pipeline_guards",
                "pipeline_launch",
                "pipeline_context",
                "pipeline_execution",
                "pipeline_controls",
                "pipeline_qa",
                "pipeline",
                "sop_models",
                "sop_checks",
                "sop_subflow",
                "sop_store",
                "sop_runtime",
                "sop_expert",
                "sop_dispatch",
                "pipeline_stage",
                "sop_ai_edit",
            ),
        ),
        (
            SRC_OCTOP / "infra" / "agents" / "settings",
            "octop.infra.agents.settings",
            ("execution_engine", "execution_engine_catalog", "execution_engine_probe"),
        ),
        (
            SRC_OCTOP / "infra" / "bot_groups",
            "octop.infra.bot_groups",
            ("turns", "turn_goals", "turn_speaking"),
        ),
        (
            SRC_OCTOP / "api" / "routers" / "ai_team",
            "octop.api.routers.ai_team",
            (
                "schemas",
                "deps",
                "tasks",
                "teams_roles",
                "deliverables_qa",
                "experiences",
                "code_sources",
                "sop_schemas",
                "sop",
            ),
        ),
    ]
    private_violations: list[str] = []
    cycle_violations: list[str] = []
    for folder, pkg_prefix, member_names in subsystem_groups:
        member_set = set(member_names)
        graph: dict[str, set[str]] = {m: set() for m in member_names}
        for name in member_names:
            py_path = folder / f"{name}.py"
            assert py_path.is_file(), f"Expected decomposed module missing: {py_path}"
            tree = ast.parse(py_path.read_text(encoding="utf-8"), filename=str(py_path))
            for node in ast.walk(tree):
                if isinstance(node, ast.ImportFrom):
                    target_short: str | None = None
                    if node.level == 1 and node.module in member_set:
                        target_short = node.module
                    elif node.level == 0 and node.module:
                        for cand in member_set:
                            if node.module == f"{pkg_prefix}.{cand}":
                                target_short = cand
                                break
                    if target_short and target_short != name:
                        graph[name].add(target_short)
                        for alias in node.names:
                            if alias.name.startswith("_"):
                                private_violations.append(
                                    f"{pkg_prefix}.{name}:{node.lineno} imports private {alias.name} from {target_short}"
                                )

        # Topological cycle check (DFS 3-color) across ALL imports (including function-body lazy imports)
        color: dict[str, int] = dict.fromkeys(member_names, 0)

        def has_cycle(
            u: str,
            adj: dict[str, set[str]] = graph,
            state: dict[str, int] = color,
        ) -> bool:
            state[u] = 1
            for v in adj[u]:
                if state[v] == 1 or (state[v] == 0 and has_cycle(v, adj, state)):
                    return True
            state[u] = 2
            return False

        for m in member_names:
            if color[m] == 0 and has_cycle(m):
                cycle_violations.append(f"Cycle detected in {pkg_prefix}: {dict(graph)}")
                break

    assert not private_violations, "Private cross-imports in P1 modules:\n" + "\n".join(
        private_violations
    )
    assert not cycle_violations, "Sub-DAG cycles in P1 modules:\n" + "\n".join(cycle_violations)


def test_unique_pydantic_model_names_across_api_layer() -> None:
    """Prevent OpenAPI component schema name collisions across all api/ modules."""
    api_root = SRC_OCTOP / "api"
    by_name: dict[str, list[str]] = defaultdict(list)
    for py_path in sorted(api_root.rglob("*.py")):
        tree = ast.parse(py_path.read_text(encoding="utf-8"), filename=str(py_path))
        rel_str = py_path.relative_to(REPO_ROOT).as_posix()
        for node in tree.body:
            if isinstance(node, ast.ClassDef) and any(
                "BaseModel" in ast.unparse(base) for base in node.bases
            ):
                by_name[node.name].append(f"{rel_str}:{node.lineno}")

    collisions = {name: locs for name, locs in sorted(by_name.items()) if len(locs) > 1}
    assert not collisions, (
        "Duplicate Pydantic BaseModel names in src/octop/api/ cause OpenAPI schema collisions; "
        f"share via octop.api.common or give distinct names: {collisions}"
    )


def test_internal_mcp_servers_use_canonical_jsonrpc_framing() -> None:
    """Ensure all 7 internal MCP servers use octop.infra.utils.mcp_jsonrpc instead of ad-hoc framing."""
    mcp_server_files = [
        SRC_OCTOP / "infra" / "agent_mcp" / "protocol.py",
        SRC_OCTOP / "infra" / "agents" / "acp" / "mcp_tools.py",
        SRC_OCTOP / "infra" / "agents" / "acp" / "agents_mcp.py",
        SRC_OCTOP / "infra" / "agents" / "acp" / "files_mcp.py",
        SRC_OCTOP / "infra" / "agents" / "acp" / "team_workspace_mcp.py",
        SRC_OCTOP / "infra" / "connectors" / "gateway" / "protocol.py",
        SRC_OCTOP / "infra" / "knowledge" / "mcp_gateway.py",
    ]
    forbidden_local_helpers = {"_ok", "_err", "_error", "_arguments"}
    violations: list[str] = []
    for py_path in mcp_server_files:
        rel_str = py_path.relative_to(REPO_ROOT).as_posix()
        tree = ast.parse(py_path.read_text(encoding="utf-8"), filename=str(py_path))
        imports_canonical = any(
            isinstance(node, ast.ImportFrom) and node.module == "octop.infra.utils.mcp_jsonrpc"
            for node in ast.walk(tree)
        )
        if not imports_canonical:
            violations.append(f"{rel_str}: must import from octop.infra.utils.mcp_jsonrpc")
        for node in tree.body:
            if isinstance(node, ast.FunctionDef) and node.name in forbidden_local_helpers:
                violations.append(
                    f"{rel_str}:{node.lineno}: defines local {node.name}(); use mcp_jsonrpc instead"
                )
    assert not violations, "MCP JSON-RPC framing violations:\n" + "\n".join(violations)


def _load_script_module(module_name: str, script_rel: str) -> ModuleType:
    script_path = REPO_ROOT / script_rel
    spec = importlib.util.spec_from_file_location(module_name, script_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_module_complexity_size_guardrails_and_ratchet_ledger() -> None:
    """P0: Enforce 600/500/1000 complexity guardrails, ADR exemptions, and monotonic legacy watermarks."""
    size_mod = _load_script_module("update_size_ledger", "scripts/update_size_ledger.py")
    files = size_mod.iter_scoped_files(REPO_ROOT)
    ledger = size_mod.load_ledger()
    errors = size_mod.verify_against_ledger(files, ledger)
    assert not errors, "Module complexity guardrail / watermark violations:\n" + "\n".join(errors)

    # Self-verify monotonic ratchet invariants (reject growth & unexempted big files; graduate shrunk files).
    sample_ledger = {
        "guardrails": {"code": 600, "style": 500, "test": 1000},
        "adr_exemptions": {
            "src/octop/declarative_table.py": {
                "adr": "ADR-006",
                "reason": "Cohesive declarative state-machine table",
                "max_lines": 750,
            }
        },
        "watermarks": {
            "src/octop/legacy_big.py": 1200,
            "src/octop/graduated.py": 800,
        },
    }
    ratcheted, changes, violations = size_mod.ratchet_ledger(
        [
            ("src/octop/declarative_table.py", "code", 700),
            ("src/octop/legacy_big.py", "code", 950),
            ("src/octop/graduated.py", "code", 520),
        ],
        sample_ledger,
    )
    assert not violations
    assert ratcheted["watermarks"] == {"src/octop/legacy_big.py": 950}
    assert len(changes) == 2

    _, _, growth_violations = size_mod.ratchet_ledger(
        [
            ("src/octop/declarative_table.py", "code", 700),
            ("src/octop/legacy_big.py", "code", 1201),
            ("src/octop/brand_new_giant.py", "code", 601),
        ],
        sample_ledger,
    )
    assert len(growth_violations) == 2


def test_all_api_router_modules_are_mounted() -> None:
    """P0: Ensure no FastAPI APIRouter module under src/octop/api/routers/ is left unmounted."""
    audit_mod = _load_script_module("audit_dead_code", "scripts/audit_dead_code.py")
    report = audit_mod.run_audit()
    assert report["unmounted_routers"] == [], (
        f"Unmounted FastAPI router modules detected: {report['unmounted_routers']}"
    )


def _pep440_to_semver(version: str) -> str:
    """Convert PEP 440 pre-release tags (e.g. ``1.0.3b7``) to SemVer (``1.0.3-beta.7``)."""
    stage_map = {"a": "alpha", "b": "beta", "rc": "rc"}
    match = re.fullmatch(r"(\d+\.\d+\.\d+)(a|b|rc)(\d+)", version)
    if match:
        return f"{match.group(1)}-{stage_map[match.group(2)]}.{match.group(3)}"
    if re.fullmatch(r"\d+\.\d+\.\d+", version):
        return version
    raise AssertionError(f"Unsupported product version format in pyproject.toml: {version!r}")


def test_product_versions_stay_in_sync() -> None:
    """Check server and desktop as one release, and each Android app against its signed release."""
    import octop

    py_version: str = tomllib.loads(PYPROJECT.read_text(encoding="utf-8"))["project"]["version"]
    semver = _pep440_to_semver(py_version)
    mismatches: list[str] = []

    if octop.__version__ != py_version:
        mismatches.append(f"src/octop/__init__.py: {octop.__version__!r} != {py_version!r}")

    # com.oteam.mobile and com.oteam.phone ship side by side, on independent schedules.
    manifests = REPO_ROOT / "deploy" / "phone-worker"
    mobile = json.loads((manifests / "mobile.json").read_text(encoding="utf-8"))["version"]
    native = json.loads((manifests / "android.json").read_text(encoding="utf-8"))["version"]
    for package, expected in (("dashboard", semver), ("desktop/src", semver), ("android", mobile)):
        rel_path = f"{package}/package.json"
        got = json.loads((REPO_ROOT / rel_path).read_text(encoding="utf-8"))["version"]
        if got != expected:
            mismatches.append(f"{rel_path}: {got!r} != {expected!r}")

    for package, expected in (("dashboard", semver), ("android", mobile)):
        rel_path = f"{package}/package-lock.json"
        data = json.loads((REPO_ROOT / rel_path).read_text(encoding="utf-8"))
        root_ver = data.get("version")
        pkg_ver = data.get("packages", {}).get("", {}).get("version")
        if root_ver != expected or pkg_ver != expected:
            mismatches.append(
                f"{rel_path}: root={root_ver!r}, packages['']={pkg_ver!r} (expected {expected!r})"
            )

    for module, expected in (("android/app", mobile), ("phone-native", native)):
        rel_path = f"android/{module}/build.gradle"
        gradle = (REPO_ROOT / rel_path).read_text(encoding="utf-8")
        match = re.search(r"""^\s*versionName\s+["']([^"']+)["']""", gradle, re.M)
        got = match.group(1) if match else None
        if got != expected:
            mismatches.append(f"{rel_path} versionName: {got!r} != {expected!r}")

    chart_path = REPO_ROOT / "deploy" / "helm" / "octop" / "Chart.yaml"
    chart_match = re.search(
        r'^appVersion:\s*"([^"]+)"', chart_path.read_text(encoding="utf-8"), re.M
    )
    chart_ver = chart_match.group(1) if chart_match else None
    if chart_ver != py_version:
        mismatches.append(
            f"deploy/helm/octop/Chart.yaml appVersion: {chart_ver!r} != {py_version!r}"
        )

    app_py = (REPO_ROOT / "src" / "octop" / "api" / "app.py").read_text(encoding="utf-8")
    tree = ast.parse(app_py)
    fastapi_versions = [
        kw.value
        for node in ast.walk(tree)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Name)
        and node.func.id == "FastAPI"
        for kw in node.keywords
        if kw.arg == "version"
    ]
    if not fastapi_versions or not all(
        isinstance(expr, ast.Name) and expr.id == "__version__" for expr in fastapi_versions
    ):
        mismatches.append("src/octop/api/app.py: FastAPI(version=...) must reference __version__")

    assert not mismatches, (
        "Product versions are out of sync with their release manifests. Core "
        f"({py_version} / SemVer {semver}):\n- " + "\n- ".join(mismatches)
    )
