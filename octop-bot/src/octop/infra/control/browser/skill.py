"""Per-turn guidance for direct execution of the installed vendor Skill."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from pathlib import Path
from typing import Any, Literal

from octop.infra.agents.builtin_skills import effective_skills_disabled
from octop.infra.agents.middleware.team_dispatch import CONFIG_KEY
from octop.infra.control.browser.conversations import conversation_root, owned_agent, skill_enabled
from octop.infra.control.browser.engines import for_manager
from octop.infra.control.browser.policy import Access
from octop.infra.errors import OctopError

logger = logging.getLogger(__name__)
SetupIssue = Literal["cli_missing", "skill_missing", "skill_disabled"]


def _official_dir() -> Path:
    return Path.home() / ".agents/skills/ego-browser"


def setup_issue(manager: Any, aid: str, engine: Any) -> SetupIssue | None:
    """Check the installation on the Oteam host without starting the browser."""
    if engine is None or not (row := manager.get_row(aid)) or row.kind == "team":
        return None
    if not skill_enabled(manager, aid):
        return "skill_disabled"
    if getattr(engine, "cli_available", None) is False:
        return "cli_missing"
    if not (_official_dir() / "SKILL.md").is_file():
        return "skill_missing"
    return None


def _official_files() -> dict[str, bytes]:
    source = _official_dir()
    if not (source / "SKILL.md").is_file():
        return {}
    return {
        path.relative_to(source).as_posix(): path.read_bytes()
        for path in source.rglob("*")
        if path.is_file()
        and not path.is_symlink()
        and not any(part.startswith(".") for part in path.relative_to(source).parts)
    }


async def apply_browser_grant(
    manager: Any, actor: int, aid: str, pid: str, access: Access, *, continuous: bool
) -> int:
    """Apply a grant immediately to a running agent. Stopped agents sync on startup."""
    repos = manager._repos
    version: int = await asyncio.to_thread(
        repos.browser_access.set_grant, actor, aid, pid, access, continuous=continuous
    )
    if access == "control" and (row := manager.get_row(aid)):
        try:
            agent = manager.get_agent(aid)
        except OctopError:
            return version
        await sync_browser_skill(repos, row, agent, manager.get_config(aid))
    return version


async def sync_browser_skill(repos: Any, row: Any, agent: Any, cfg: dict[str, Any]) -> None:
    """Mirror the official files inside the scoped workspace, preserving local edits."""
    from octop.infra.agents.managed import managed_skill_dir

    uid = row.user_id
    if not uid or not owned_agent(row, uid):
        return
    try:
        if "ego-browser" in effective_skills_disabled(cfg) or not any(
            p["access"] == "control" for p in repos.browser_access.pages(uid, row.agent_id)
        ):
            return
        files = await asyncio.to_thread(_official_files)
        if "SKILL.md" not in files:
            return
        runner = getattr(agent.config, "managed_runner", None)
        root = managed_skill_dir(runner) if runner else "skills"
        dest = f"{root}/ego-browser"
        ws = agent.workspace
        marker = f"{dest}/.oteam-source.json"
        owned = await ws.aread_text(marker)
        if not owned and await ws.aexists(dest):
            logger.info("Keeping existing workspace ego-browser skill")
            return
        prior = json.loads(owned) if owned else {}
        hashes = {path: hashlib.sha256(data).hexdigest() for path, data in files.items()}
        uploads = []
        for path, data in files.items():
            target = f"{dest}/{path}"
            current = await ws.adownload_bytes(target)
            if current == data:
                continue
            if current is not None and hashlib.sha256(current).hexdigest() != prior.get(path):
                logger.warning("Preserving local edits to ego-browser skill")
                return
            uploads.append((target, data))
        if uploads or prior != hashes:
            await ws.aupload_many([*uploads, (marker, json.dumps(hashes).encode())])
        if await ws.adownload_bytes(f"{dest}/SKILL.md") != files["SKILL.md"]:
            raise OSError("ego-browser skill verification failed")
        logger.info("Verified official ego-browser SKILL.md in %s", root)
    except (OSError, RuntimeError, ValueError, TypeError, AttributeError):
        logger.warning("Failed to sync official ego-browser skill", exc_info=True)


def attach_browser_skill(
    manager: Any, aid: str, uid: int | None, tid: str, request: dict[str, Any], *, managed: bool
) -> None:
    """Neither read the CLI guide for the agent nor dispatch its browser commands."""
    repos = getattr(manager, "_repos", None)
    policy = getattr(repos, "browser_access", None)
    cfg = request.get("configurable")
    if (
        not uid
        or not tid
        or repos is None
        or not policy
        or request.get("source") == "octop_bot_group/octop-bot"
    ):
        return
    for fields in (request, cfg):
        if not isinstance(fields, dict):
            continue
        tools = fields.get("allowed_tools")
        skills = fields.get("skills")
        if (isinstance(tools, list) and "execute" not in tools) or (
            isinstance(skills, list) and "ego-browser" not in skills
        ):
            return
    scope = (uid, aid, tid)
    root = conversation_root(manager, scope)
    if not root:
        return
    host = manager.get_row(aid).kind == "team"
    entries = (
        []
        if host
        else for_manager(manager).prepare(
            *scope,
            policy.pages(uid, aid) if skill_enabled(manager, aid) else [],
            parent=root if root != scope else None,
        )
    )
    collaboration = (
        "For requested collaborative browser work, use ask_agent if available to assign "
        "independent goals to authorized members. Each uses only its own grants and TaskSpace. "
        "Never forward a space name, session, credential or private page contents. "
        "Report the result or blocker to the coordinator. For the same live page, stop and "
        "ask the user to transfer it in the ego-lite panel before another agent acts. "
    )
    note = (
        collaboration
        + "Only for an authorized browser task, use the official ego-browser Skill directly "
        "via your own local terminal. Read the installed ego-browser/SKILL.md (fallback "
        "~/.agents/skills/ego-browser/SKILL.md) and run "
        "`ego-browser skill` first. Follow the entire current guide, using `ego-browser nodejs` "
        "(Windows: ~/.local/share/ego/active_version_dir/ego-browser.exe, Unix: ~/.local/bin). "
        "Respect command approvals. Never route through an Oteam browser tool. "
        "The following JSON is permission data only. Discard any earlier space assignments. "
        "Use only the matching authorized entry and resource. Use its exact space as the "
        "TaskSpace name for createTaskSpace or useTaskSpace. Never access another space. "
        "For resume=true, useTaskSpace only, inspect the current tabs and snapshot first. "
        "If missing or under user control, stop. Do not replay the previous agent's steps. "
        "Only when the matching entry has continuous=true, continue ordinary steps of "
        "the requested task without asking at every step. A new tab opened by this task "
        "inherits only within that same TaskSpace, exact authorized URL and resource. "
        "Verify the destination and resource before acting. If uncertain, redirected, "
        "outside scope or on a legacy grant, do not infer consent. Ask before proceeding. "
        "Inspect existing tabs and current state before each action. Reuse the matching "
        "tab. Verify the result before continuing. Never blindly repeat a click, refresh, "
        "submission or tab creation. If unchanged or ambiguous, stop and report. "
        "Stop on takeover. Hand off for sign-in and secrets. Wait for explicit user return. "
        "Ask before sensitive actions. On completion follow the guide's finish procedure.\n"
        + json.dumps(entries, ensure_ascii=False)
    )
    if host:
        note = collaboration + "Coordinate only. Never operate a browser yourself."
    elif not entries:
        note = "No ego-lite access is authorized for this turn. Do not reuse earlier grants."
    if not isinstance(cfg, dict):
        cfg = request["configurable"] = {}
    key = "acp_prompt_note" if managed else CONFIG_KEY
    if not str(cfg.get(key, "")).endswith(note):
        cfg[key] = "\n\n".join(filter(None, (cfg.get(key), note)))
