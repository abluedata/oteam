"""Shared Codex ACP launch helpers.

Ensures ``@agentclientprotocol/codex-acp`` uses the host's installed ``codex``
CLI via ``CODEX_PATH`` instead of relying on its bundled ``@openai/codex``
optional platform binary inside ``~/.npm/_npx`` (which can break when an
earlier npx install/update was interrupted or when npm omits optional deps).
"""

from __future__ import annotations

import os
import shutil
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path

CODEX_ACP_ARGS = ("-y", "@agentclientprotocol/codex-acp")
_CODEX_ACP_VERSION = "2.18.0"
_CODEX_PATH_KEY = "CODEX_PATH"
_CODEX_ACP_BIN_NAMES = frozenset({"codex-acp", "codex-acp.exe", "codex-acp.cmd", "codex-acp.bat"})


def codex_adapter_argv(
    command: str, args: Sequence[str], env: Mapping[str, str]
) -> tuple[str, list[str]]:
    """Resolve the built-in adapter without updating a shared, unversioned npx cache."""
    if command != "npx" or tuple(args) != CODEX_ACP_ARGS:
        return command, list(args)
    path = env.get("PATH")
    adapter = shutil.which("codex-acp", path=path)
    if adapter:
        return adapter, []
    if sys.platform == "win32":
        # npm can leave an installed package without its .cmd shim. Only use the
        # host Codex npm prefix, never a project-relative node_modules directory.
        cli = shutil.which("codex", path=path)
        node = shutil.which("node", path=path)
        if cli and node and Path(cli).is_absolute() and Path(cli).suffix.lower() == ".cmd":
            script = Path(cli).parent / "node_modules/@agentclientprotocol/codex-acp/dist/index.js"
            if script.is_file():
                return node, [str(script)]
    yes, package = CODEX_ACP_ARGS
    return "npx", [yes, "--prefer-offline", f"{package}@{_CODEX_ACP_VERSION}"]


def is_codex_acp_command(command: str, args: Sequence[str] = ()) -> bool:
    """True when ``command``/``args`` launches the Codex ACP adapter."""
    name = Path((command or "").strip()).name.lower()
    if name in _CODEX_ACP_BIN_NAMES:
        return True
    for item in args:
        token = str(item or "").strip().lower()
        if "codex-acp" in token:
            return True
    return False


def _has_codex_path(env: Mapping[str, str]) -> bool:
    if sys.platform == "win32":
        for key, value in env.items():
            if key.upper() == _CODEX_PATH_KEY and str(value).strip():
                return True
        return False
    return bool(str(env.get(_CODEX_PATH_KEY) or "").strip())


def resolve_host_codex_binary(env: Mapping[str, str] | None = None) -> str | None:
    """Locate the host ``codex`` executable from *env* PATH (or process PATH)."""
    if env:
        for key, value in env.items():
            if (
                key.upper() == _CODEX_PATH_KEY
                if sys.platform == "win32"
                else key == _CODEX_PATH_KEY
            ):
                clean = str(value).strip()
                if clean:
                    return clean
    search_path = env.get("PATH") if env and env.get("PATH") else os.environ.get("PATH")
    return shutil.which("codex", path=search_path)


def apply_codex_launch_env(
    env: Mapping[str, str] | None = None,
    *,
    search_env: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """Return a copy of *env* with ``CODEX_PATH`` bound to the host ``codex`` binary when available."""
    out = dict(env or {})
    if _has_codex_path(out):
        return out
    codex_bin = resolve_host_codex_binary(search_env if search_env is not None else out)
    if codex_bin:
        out[_CODEX_PATH_KEY] = codex_bin
    return out


__all__ = [
    "apply_codex_launch_env",
    "codex_adapter_argv",
    "is_codex_acp_command",
    "resolve_host_codex_binary",
]
