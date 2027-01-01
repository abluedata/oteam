"""User-scoped global ACP runner configuration (settings table)."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import shutil
import sys
import tempfile
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from octop_harness.acp.models import ACPConfig, ACPRunnerConfig

from octop.infra.agents.settings.acp_catalog import ACP_RUNNERS
from octop.infra.agents.settings.codex_launch import codex_adapter_argv
from octop.infra.db.repos.agents import AgentRepo, AgentRow
from octop.infra.db.repos.settings import SettingsRepo

logger = logging.getLogger(__name__)


def is_npx_launch(command: str, args: Sequence[str]) -> bool:
    """Windows resolves npx.cmd to node.exe + npx-cli.js before launch."""
    return Path(command).name.lower() in {"npx", "npx.cmd", "npx.exe"} or (
        bool(args) and Path(args[0]).name.lower() == "npx-cli.js"
    )


@asynccontextmanager
async def adapter_launch_dir(
    command: str, args: Sequence[str], cwd: str | None
) -> AsyncIterator[str | None]:
    """Keep npx adapters out of project package-manager policies. ACP session cwd is separate."""
    if not is_npx_launch(command, args) or not any(
        re.fullmatch(r"(?:@[\w.-]+/)?[\w.-]+-acp(?:@[\w.~-]+)?", a) for a in args
    ):
        yield cwd
        return
    launch = await asyncio.to_thread(tempfile.TemporaryDirectory, prefix="oteam-acp-")
    try:
        yield launch.name
    finally:
        await asyncio.to_thread(launch.cleanup)


def pi_bridge_argv() -> tuple[str, list[str]]:
    # Desktop's launch.py adds packages/ only to the parent. -I ignores both
    # PYTHONPATH and the workspace, so pin that same trusted installation here.
    root = Path(__file__).parents[4]
    module = "octop.infra.agents.acp.pi_bridge"
    if root.name == "packages" and root.is_absolute():
        bootstrap = (
            "import runpy, site, sys; "
            "root = sys.argv.pop(1); sys.path.insert(0, root); site.addsitedir(root); "
            "runpy.run_module(sys.argv.pop(1), run_name='__main__', alter_sys=True)"
        )
        return sys.executable, ["-I", "-c", bootstrap, str(root), module]
    return sys.executable, ["-I", "-m", module]


def host_runner_argv(command: str, args: list[str], env: dict[str, str]) -> tuple[str, list[str]]:
    """Resolve the default Codex adapter and bypass npm's Windows npx.cmd shim."""
    command, args = codex_adapter_argv(command, args, env)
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


def host_cli_path(current: str) -> str:
    """Search common CLI directories after the inherited PATH, for GUI and service launches."""
    home = Path.home()
    candidates = [
        home / ".local" / "bin",
        home / ".npm-global" / "bin",
        home / ".opencode" / "bin",
        home / ".claude" / "bin",
        home / ".codebuddy" / "bin",
        home / ".kimi" / "bin",
        home / ".pi" / "bin",
        home / "bin",
        home / ".cursor" / "bin",
        home / ".bun" / "bin",
        home / ".volta" / "bin",
        home / ".cargo" / "bin",
    ]
    if sys.platform == "win32":
        candidates += [
            home / "AppData" / "Local" / "codebuddy" / "bin",
            home / "AppData" / "Local" / "cursor-agent",
            home / "AppData" / "Local" / "agy" / "bin",
            home / "AppData" / "Roaming" / "npm",
        ]
    else:
        candidates += [Path("/opt/homebrew/bin"), Path("/usr/local/bin")]
        versions = (home / ".nvm" / "versions" / "node").glob("v*/bin")
        candidates += sorted(versions, key=_node_version, reverse=True)[:1]
    if sys.platform == "darwin":
        for root in (Path("/Applications"), home / "Applications"):
            resources = root / "WorkBuddy.app" / "Contents" / "Resources"
            candidates += [
                root / "ChatGPT.app" / "Contents" / "Resources" / "codex-cli" / "bin",
                resources / "app.asar.unpacked" / "cli" / "bin",
            ]
    paths = [p for p in current.split(os.pathsep) if p]
    paths.extend(str(path) for path in candidates if path.is_dir())
    return os.pathsep.join(dict.fromkeys(paths))


def _node_version(bin_dir: Path) -> tuple[int, ...]:
    return tuple(int(part) for part in bin_dir.parent.name[1:].split(".") if part.isdigit())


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
    cli_path = host_cli_path(os.environ.get("PATH", "")) if config.enabled_runner_names() else ""
    for runner_id, runner in config.runners.items():
        if runner.enabled:
            runner.env.setdefault("PATH", cli_path)
            runner.command, runner.args = host_runner_argv(runner.command, runner.args, runner.env)
            if runner_id == "antigravity" or is_antigravity_command(runner.command, runner.args):
                runner.args = apply_antigravity_launch_args(runner.args)
                runner.env = apply_antigravity_launch_env(runner.env)
            elif runner_id == "codex" or is_codex_acp_command(runner.command, runner.args):
                runner.env = apply_codex_launch_env(runner.env)
    return config


_SETTINGS_PREFIX = "acp_runners:user:"
_RENAMED_ADAPTERS = {
    "claude_code": {"@zed-industries/claude-agent-acp", "@zed-industries/claude-code-acp"},
    "codex": {"@zed-industries/codex-acp"},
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

    def enable_verified(self, user_id: int, checked: dict[str, Any]) -> tuple[set[str], bool]:
        """Enable only the verified snapshots, without losing concurrent settings edits."""
        if not checked:
            return set(), False
        key = _settings_key(user_id)
        for _ in range(3):
            expected = self._settings.get_or_insert(key, "{}")
            latest = self.load_runners(user_id)
            stale = {name for name, cfg in checked.items() if latest.get(name) != cfg}
            enable = [name for name in checked.keys() - stale if not latest[name]["enabled"]]
            if not enable:
                return stale, False
            for name in enable:
                latest[name]["enabled"] = True
            data = json.dumps({"runners": latest}, ensure_ascii=False)
            if self._settings.replace_if_current(key, expected, data):
                return stale, True
        return set(checked), False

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
    merged = ACPConfig.from_dict({"runners": raw_runners})
    for name, spec in ACP_RUNNERS.items():
        if name not in merged.runners:
            merged.runners[name] = ACPRunnerConfig(
                command=spec.command, args=list(spec.args), trusted=True
            )
        elif name == "cursor_cli":
            # Older clients saved the entire catalog, including the generic "agent" alias.
            runner = merged.runners[name]
            if runner.command == "agent" and runner.args == list(spec.args) and not runner.env:
                runner.command = spec.command
        elif name in _RENAMED_ADAPTERS:
            runner = merged.runners[name]
            if runner.command == spec.command:
                runner.args = [
                    spec.args[-1] if arg in _RENAMED_ADAPTERS[name] else arg for arg in runner.args
                ]
    return {name: runner.to_dict() for name, runner in merged.runners.items()}


def _parse_config_json(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        return {}
    return data if isinstance(data, dict) else {}
