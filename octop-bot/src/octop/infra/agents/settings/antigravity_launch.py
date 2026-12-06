"""Shared Antigravity CLI launch isolation helpers (directory, flags, env).

Mirrors Orca's proven ``agy acp`` isolation strategy:
- Isolate Oteam's Antigravity CLI state under ``<OCTOP_HOME>/acp/antigravity``
  via ``--gemini-dir`` so personal ``~/.gemini/GEMINI.md`` rules and plugins
  never leak into Oteam experts, while still reusing the host keyring login.
- Pass ``--include-default-customizations=false`` and ``--process-per-session``
  with an empty process cwd (``<OCTOP_HOME>/acp/antigravity-cwd``) so parent
  workspace ``AGENTS.md`` files never leak into chat turns.
- Disable background CLI self-updates via ``AGY_CLI_DISABLE_AUTO_UPDATE=1``.
"""

from __future__ import annotations

import os
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path

_AGY_DISABLE_AUTO_UPDATE_KEY = "AGY_CLI_DISABLE_AUTO_UPDATE"
_AGY_BIN_NAMES = frozenset({"agy", "agy.exe", "agy.cmd", "agy.bat"})


def resolve_octop_home(octop_home: Path | None = None) -> Path:
    """Resolve the active Oteam runtime data root (OCTOP_HOME or ~/.octop)."""
    if octop_home is not None:
        return Path(octop_home).expanduser().resolve()
    raw = os.environ.get("OCTOP_HOME", "").strip()
    if raw:
        return Path(raw).expanduser().resolve()
    return (Path.home() / ".octop").resolve()


def antigravity_isolated_dirs(octop_home: Path | None = None) -> tuple[Path, Path]:
    """Return and ensure ``(gemini_dir, empty_server_cwd)`` under Oteam's data root."""
    root = resolve_octop_home(octop_home) / "acp"
    gemini_dir = root / "antigravity"
    empty_cwd = root / "antigravity-cwd"
    gemini_dir.mkdir(parents=True, exist_ok=True)
    empty_cwd.mkdir(parents=True, exist_ok=True)
    return gemini_dir, empty_cwd


def is_antigravity_command(command: str, args: Sequence[str] = ()) -> bool:
    """True when ``command`` targets Google's Antigravity CLI (``agy``)."""
    name = Path((command or "").strip()).name.lower()
    if name not in _AGY_BIN_NAMES:
        return False
    if not args:
        return True
    return str(args[0]).strip().lower() == "acp"


def _has_flag(args: Sequence[str], names: tuple[str, ...]) -> bool:
    for item in args:
        text = str(item).strip()
        for flag in names:
            if text == flag or text.startswith(f"{flag}="):
                return True
    return False


def apply_antigravity_launch_args(
    args: Sequence[str],
    *,
    octop_home: Path | None = None,
    process_per_session: bool = True,
) -> list[str]:
    """Append Oteam isolation flags to ``agy acp`` args without duplicating caller overrides."""
    out = [str(item) for item in args]
    if not out or out[0].strip().lower() != "acp":
        return out
    gemini_dir, _ = antigravity_isolated_dirs(octop_home)
    if not _has_flag(out, ("--gemini-dir", "-gemini-dir", "--gemini_dir", "-gemini_dir")):
        out.extend(["--gemini-dir", str(gemini_dir)])
    if not _has_flag(
        out,
        (
            "--include-default-customizations",
            "-include-default-customizations",
            "--include_default_customizations",
            "-include_default_customizations",
        ),
    ):
        out.append("--include-default-customizations=false")
    if process_per_session and not _has_flag(
        out,
        (
            "--process-per-session",
            "-process-per-session",
            "--process_per_session",
            "-process_per_session",
        ),
    ):
        out.append("--process-per-session")
    return out


def apply_antigravity_launch_env(env: Mapping[str, str] | None = None) -> dict[str, str]:
    """Return a copy of *env* with Antigravity auto-updates disabled cleanly across platforms."""
    out = dict(env or {})
    if sys.platform == "win32":
        for key in list(out):
            if key.upper() == _AGY_DISABLE_AUTO_UPDATE_KEY and key != _AGY_DISABLE_AUTO_UPDATE_KEY:
                out.pop(key, None)
    out[_AGY_DISABLE_AUTO_UPDATE_KEY] = "1"
    return out


__all__ = [
    "antigravity_isolated_dirs",
    "apply_antigravity_launch_args",
    "apply_antigravity_launch_env",
    "is_antigravity_command",
    "resolve_octop_home",
]
