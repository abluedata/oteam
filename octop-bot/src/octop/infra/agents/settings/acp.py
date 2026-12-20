"""User-scoped global ACP runner configuration (settings table)."""

from __future__ import annotations

import asyncio
import json
import logging
import re
import shutil
import sys
import tempfile
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from octop_harness.acp.models import ACPConfig, default_acp_runners

from octop.infra.agents.settings.codex_launch import CODEX_ACP_ARGS
from octop.infra.db.repos.agents import AgentRepo, AgentRow
from octop.infra.db.repos.settings import SettingsRepo

logger = logging.getLogger(__name__)


@asynccontextmanager
async def adapter_launch_dir(
    command: str, args: Sequence[str], cwd: str | None
) -> AsyncIterator[str | None]:
    """Keep npx adapters out of project package-manager policies. ACP session cwd is separate."""
    npx = Path(command).name.lower() in {"npx", "npx.cmd"} or (
        bool(args) and Path(args[0]).name.lower() == "npx-cli.js"
    )
    if not npx or not any(
        re.fullmatch(r"(?:@[\w.-]+/)?[\w.-]+-acp(?:@[\w.~-]+)?", a) for a in args
    ):
        yield cwd
        return
    launch = await asyncio.to_thread(tempfile.TemporaryDirectory, prefix="oteam-acp-")
    try:
        yield launch.name
    finally:
        await asyncio.to_thread(launch.cleanup)


def host_runner_argv(command: str, args: list[str], env: dict[str, str]) -> tuple[str, list[str]]:
    """Resolve Windows ACP commands from ``env['PATH']`` and bypass npm's ``npx.cmd`` shim."""
    if sys.platform != "win32" or not command:
        return command, args
    search_path = env.get("PATH")
    resolved = shutil.which(command, path=search_path)
    if (
        Path(command).name.lower() in {"npx", "npx.cmd"}
        and resolved
        and Path(resolved).suffix.lower() == ".cmd"
    ):
        root = Path(resolved).parent
        script = root / "node_modules" / "npm" / "bin" / "npx-cli.js"
        node = shutil.which("node", path=search_path)
        if node and script.is_file():
            return node, [str(script), *args]
    return resolved or command, args


def runtime_acp_config(runners: dict[str, Any]) -> ACPConfig:
    from octop.infra.agents.settings.antigravity_launch import (  # noqa: PLC0415
        apply_antigravity_launch_args,
        apply_antigravity_launch_env,
        is_antigravity_command,
    )
    from octop.infra.agents.settings.codex_launch import (  # noqa: PLC0415
        apply_codex_launch_env,
        is_codex_acp_command,
    )

    config = ACPConfig.from_dict({"runners": runners})
    for runner_id, runner in config.runners.items():
        if runner.enabled:
            runner.command, runner.args = host_runner_argv(runner.command, runner.args, runner.env)
            if runner_id == "antigravity" or is_antigravity_command(runner.command, runner.args):
                runner.args = apply_antigravity_launch_args(runner.args)
                runner.env = apply_antigravity_launch_env(runner.env)
            elif runner_id == "codex" or is_codex_acp_command(runner.command, runner.args):
                runner.env = apply_codex_launch_env(runner.env)
    return config


_SETTINGS_PREFIX = "acp_runners:user:"
# Until octop-harness ships these builtins, merge Octop-side defaults.
_OCTOP_BUILTIN_RUNNERS: dict[str, dict[str, Any]] = {
    "kimi_code": {
        "command": "kimi",
        "args": ["acp"],
        "trusted": True,
        "tool_parse_mode": "update_detail",
    },
    "cursor_cli": {
        "command": "agent",
        "args": ["acp"],
        "trusted": True,
        "tool_parse_mode": "update_detail",
    },
    "pi": {
        "command": "npx",
        "args": ["-y", "pi-acp"],
        "trusted": True,
        "tool_parse_mode": "update_detail",
    },
    "antigravity": {
        "command": "agy",
        "args": ["acp"],
        "trusted": True,
        "tool_parse_mode": "update_detail",
    },
}


def _settings_key(user_id: int) -> str:
    return f"{_SETTINGS_PREFIX}{user_id}"


class ACPSettingsStore:
    """Persist ACP runner definitions once per user; agents only store ``tool_enabled``."""

    def __init__(self, *, settings_repo: SettingsRepo, agents_repo: AgentRepo) -> None:
        self._settings = settings_repo
        self._agents = agents_repo

    def load_runners(self, user_id: int) -> dict[str, Any]:
        """Return merged runner dict (built-ins + saved overrides)."""
        raw = self._settings.get(_settings_key(user_id))
        if raw:
            try:
                data = json.loads(raw)
            except json.JSONDecodeError:
                logger.warning("invalid acp_runners JSON for user %s; using defaults", user_id)
                data = {}
            if isinstance(data, dict):
                runners_raw = data.get("runners")
                if isinstance(runners_raw, dict):
                    return _runners_response(runners_raw)
                return _runners_response(data)

        migrated = self._migrate_legacy_from_agents(user_id)
        if migrated is not None:
            self._save_raw_runners(user_id, migrated)
            return _runners_response(migrated)

        return _runners_response({})

    def enabled_builtin_runners(self, user_id: int) -> set[str]:
        """Only use host accounts when no custom command or credentials were configured."""
        saved = self.load_runners(user_id)
        return {
            name
            for name, default in _runners_response({}).items()
            if (cfg := saved.get(name))
            and cfg["enabled"]
            and all(cfg[k] == default[k] for k in ("command", "args", "env"))
        }

    def save_runners(self, user_id: int, runners: dict[str, Any]) -> dict[str, Any]:
        self._save_raw_runners(user_id, runners)
        return self.load_runners(user_id)

    def _save_raw_runners(self, user_id: int, runners: dict[str, Any]) -> None:
        self._settings.set(
            _settings_key(user_id), json.dumps({"runners": runners}, ensure_ascii=False)
        )

    def _migrate_legacy_from_agents(self, user_id: int) -> dict[str, Any] | None:
        best: dict[str, Any] | None = None
        best_score = -1
        touched: list[AgentRow] = []
        for row in self._agents.list_by_user(user_id):
            cfg = _parse_config_json(row.config_json)
            acp = cfg.get("acp")
            if not isinstance(acp, dict):
                continue
            legacy = acp.get("runners")
            if not isinstance(legacy, dict) or not legacy:
                continue
            touched.append(row)
            score = sum(1 for v in legacy.values() if isinstance(v, dict) and v.get("enabled"))
            if score > best_score or (score == best_score and len(legacy) > len(best or {})):
                best = legacy
                best_score = score
        if best is None:
            return None
        logger.info("migrated legacy per-agent ACP runners to global settings for user %s", user_id)
        self._strip_legacy_runners(touched)
        return best

    def _strip_legacy_runners(self, rows: list[AgentRow]) -> None:
        for row in rows:
            cfg = _parse_config_json(row.config_json)
            acp = cfg.get("acp")
            if not isinstance(acp, dict) or "runners" not in acp:
                continue
            slim = {k: v for k, v in acp.items() if k != "runners"}
            if slim:
                cfg["acp"] = slim
            else:
                cfg.pop("acp", None)
            self._agents.update_config(
                row.agent_id, config_json=json.dumps(cfg, ensure_ascii=False)
            )


def _runners_response(raw_runners: dict[str, Any]) -> dict[str, Any]:
    merged_raw = dict(raw_runners)
    defaults = default_acp_runners()
    for name, spec in _OCTOP_BUILTIN_RUNNERS.items():
        if name not in defaults and name not in merged_raw:
            merged_raw[name] = spec
    merged = ACPConfig.from_dict({"runners": merged_raw})
    # Use the same official package for managed experts and the global Codex selector.
    codex = merged.runners.get("codex")
    if codex and codex.command == "npx" and not codex.env and codex.args == defaults["codex"].args:
        codex.args = list(CODEX_ACP_ARGS)
    return {name: runner.to_dict() for name, runner in merged.runners.items()}


def _parse_config_json(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        return {}
    return data if isinstance(data, dict) else {}
