"""Enforce and ratchet module complexity line-count watermarks (P0 governance).

Line thresholds act as complexity warning guardrails rather than mechanical
code-golf KPIs. Existing over-threshold files are recorded in
``tests/architecture_size_ledger.json`` and may only shrink or be removed; new
files must stay within their category guardrail unless explicitly documented in
``adr_exemptions`` with a valid ADR reference and architectural rationale.

Usage:
    uv run python scripts/update_size_ledger.py --verify
    uv run python scripts/update_size_ledger.py --ratchet
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

OCTOP_ROOT = Path(__file__).resolve().parents[1]
LEDGER_PATH = OCTOP_ROOT / "tests" / "architecture_size_ledger.json"

DEFAULT_GUARDRAILS: dict[str, int] = {
    "code": 600,
    "style": 500,
    "test": 1000,
}

_SKIP_DIR_NAMES = frozenset(
    {
        ".dev-runtime",
        ".git",
        "__pycache__",
        ".mypy_cache",
        ".pytest_cache",
        ".ruff_cache",
        ".venv",
        "node_modules",
        "dist",
        "out",
        "release",
        "coverage",
    }
)

_SKIP_REL_PREFIXES = (
    "src/octop/dashboard/",
    "src/octop/infra/agents/experts/library/",
    "src/octop/infra/agents/plugins/bundled/",
    "src/octop/infra/agents/subagents/library/",
    "desktop/portable/",
    "desktop/resources/",
    "desktop/src/resources/portable/",
)


def count_lines(path: Path) -> int:
    """Platform-independent line count matching ``len(text.splitlines())``."""
    text = path.read_text(encoding="utf-8")
    return len(text.splitlines())


def classify_file(rel_posix: str) -> str | None:
    """Return ``'code'``, ``'style'``, ``'test'``, or ``None`` if out of scope."""
    if any(rel_posix.startswith(prefix) for prefix in _SKIP_REL_PREFIXES):
        return None
    if rel_posix.endswith(".less"):
        return "style"
    if not rel_posix.endswith((".py", ".ts", ".tsx")):
        return None
    if rel_posix.endswith(".d.ts"):
        return None
    name = rel_posix.rsplit("/", 1)[-1]
    is_test = (
        rel_posix.startswith("tests/")
        or "/tests/" in rel_posix
        or "/__tests__/" in rel_posix
        or name.startswith("test_")
        or name.endswith((".test.ts", ".test.tsx", ".spec.ts", ".spec.tsx"))
    )
    return "test" if is_test else "code"


def iter_scoped_files(root: Path = OCTOP_ROOT) -> list[tuple[str, str, int]]:
    """Yield sorted ``(rel_posix, category, line_count)`` across governed trees."""
    scan_roots = (
        root / "src" / "octop",
        root / "scripts",
        root / "tests",
        root / "dashboard" / "src",
        root / "desktop",
    )
    collected: list[tuple[str, str, int]] = []

    def walk(directory: Path) -> None:
        if not directory.is_dir():
            return
        for entry in sorted(directory.iterdir(), key=lambda p: p.name):
            if entry.name in _SKIP_DIR_NAMES:
                continue
            if entry.is_dir():
                rel_dir = entry.relative_to(root).as_posix() + "/"
                if any(rel_dir.startswith(prefix) for prefix in _SKIP_REL_PREFIXES):
                    continue
                walk(entry)
            elif entry.is_file():
                rel_posix = entry.relative_to(root).as_posix()
                category = classify_file(rel_posix)
                if category is not None:
                    collected.append((rel_posix, category, count_lines(entry)))

    for scan_root in scan_roots:
        walk(scan_root)
    collected.sort(key=lambda item: item[0])
    return collected


def load_ledger(path: Path = LEDGER_PATH) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def verify_against_ledger(
    files: list[tuple[str, str, int]],
    ledger: dict[str, Any],
) -> list[str]:
    guardrails: dict[str, int] = {
        **DEFAULT_GUARDRAILS,
        **ledger.get("guardrails", {}),
    }
    exemptions: dict[str, dict[str, Any]] = ledger.get("adr_exemptions", {})
    watermarks: dict[str, int] = ledger.get("watermarks", {})
    errors: list[str] = []

    by_path = {rel: (cat, lines) for rel, cat, lines in files}

    for rel, meta in sorted(exemptions.items()):
        if not isinstance(meta, dict):
            errors.append(f"adr_exemptions[{rel!r}] must be an object.")
            continue
        adr = str(meta.get("adr") or "").strip()
        reason = str(meta.get("reason") or "").strip()
        max_lines = meta.get("max_lines")
        if not adr or not reason or not isinstance(max_lines, int) or max_lines <= 0:
            errors.append(
                f"adr_exemptions[{rel!r}] must specify non-empty 'adr', 'reason', and positive int 'max_lines'."
            )
        if rel not in by_path:
            errors.append(f"adr_exemptions[{rel!r}] references a non-existent file.")
        if rel in watermarks:
            errors.append(f"{rel}: cannot appear in both 'adr_exemptions' and 'watermarks'.")

    for rel, recorded in sorted(watermarks.items()):
        if rel not in by_path:
            errors.append(
                f"{rel}: listed in watermarks ({recorded} lines) but file no longer exists; "
                "run `uv run python scripts/update_size_ledger.py --ratchet`."
            )
            continue
        cat, lines = by_path[rel]
        limit = guardrails[cat]
        if lines <= limit:
            errors.append(
                f"{rel}: shrank to {lines} lines (<= {cat} guardrail {limit}); "
                "run `uv run python scripts/update_size_ledger.py --ratchet` to graduate it from debt."
            )

    for rel, cat, lines in files:
        default_limit = guardrails[cat]
        if rel in exemptions and isinstance(exemptions[rel], dict):
            limit = int(exemptions[rel].get("max_lines", default_limit))
            if lines > limit:
                errors.append(
                    f"{rel}: {lines} lines exceeds ADR exemption cap {limit} ({exemptions[rel].get('adr')})."
                )
        elif rel in watermarks:
            watermark = int(watermarks[rel])
            if lines > watermark:
                errors.append(
                    f"{rel}: grew from watermark {watermark} to {lines} lines; "
                    "decouple cohesive responsibilities instead of inflating legacy debt."
                )
        elif lines > default_limit:
            errors.append(
                f"{rel}: {lines} lines exceeds {cat} guardrail ({default_limit} lines); "
                "extract cohesive deep modules or document an explicit ADR exemption."
            )

    return errors


def ratchet_ledger(
    files: list[tuple[str, str, int]],
    ledger: dict[str, Any],
) -> tuple[dict[str, Any], list[str], list[str]]:
    """Lower/remove improved watermarks while rejecting any upward growth."""
    guardrails: dict[str, int] = {
        **DEFAULT_GUARDRAILS,
        **ledger.get("guardrails", {}),
    }
    exemptions: dict[str, dict[str, Any]] = ledger.get("adr_exemptions", {})
    old_watermarks: dict[str, int] = ledger.get("watermarks", {})

    by_path = {rel: (cat, lines) for rel, cat, lines in files}
    changes: list[str] = []
    violations: list[str] = []
    new_watermarks: dict[str, int] = {}

    for rel, old_val in sorted(old_watermarks.items()):
        if rel not in by_path:
            changes.append(f"removed deleted file {rel} (was {old_val})")
            continue
        cat, lines = by_path[rel]
        if lines > old_val:
            violations.append(
                f"{rel}: grew from {old_val} to {lines} lines (cannot ratchet upward)."
            )
            new_watermarks[rel] = old_val
        elif lines <= guardrails[cat]:
            changes.append(f"graduated {rel} ({lines} <= {guardrails[cat]}, was {old_val})")
        elif lines < old_val:
            changes.append(f"ratcheted {rel}: {old_val} -> {lines}")
            new_watermarks[rel] = lines
        else:
            new_watermarks[rel] = old_val

    for rel, cat, lines in files:
        if rel in old_watermarks or rel in exemptions:
            continue
        if lines > guardrails[cat]:
            violations.append(
                f"{rel}: new over-threshold {cat} file ({lines} > {guardrails[cat]})."
            )

    updated = {
        "guardrails": guardrails,
        "adr_exemptions": exemptions,
        "watermarks": dict(sorted(new_watermarks.items())),
    }
    return updated, changes, violations


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--verify",
        action="store_true",
        help="Verify all governed files against guardrails and watermarks (default).",
    )
    mode.add_argument(
        "--ratchet",
        action="store_true",
        help="Monotonically lower/graduate watermarks for shrunk or deleted files.",
    )
    args = parser.parse_args(argv)

    files = iter_scoped_files()
    ledger = load_ledger()

    if args.ratchet:
        updated, changes, violations = ratchet_ledger(files, ledger)
        if violations:
            for msg in violations:
                print(f"[VIOLATION] {msg}", file=sys.stderr)
            return 1
        LEDGER_PATH.write_text(
            json.dumps(updated, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        if changes:
            for change in changes:
                print(f"[RATCHET] {change}")
        else:
            print("Ledger already at tightest watermarks.")
        return 0

    errors = verify_against_ledger(files, ledger)
    if errors:
        for err in errors:
            print(f"[FAIL] {err}", file=sys.stderr)
        return 1
    print(
        f"OK: verified {len(files)} governed files "
        f"({len(ledger.get('watermarks', {}))} legacy watermarks, "
        f"{len(ledger.get('adr_exemptions', {}))} ADR exemptions)."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
