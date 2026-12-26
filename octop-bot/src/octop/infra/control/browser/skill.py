"""Per-turn guidance for direct execution of the installed vendor Skill."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from pathlib import Path
from typing import Any

from octop.infra.agents.bot_workspace import chief_key
from octop.infra.agents.builtin_skills import effective_skills_disabled
from octop.infra.agents.middleware.team_dispatch import CONFIG_KEY
from octop.infra.control.browser.engines import for_manager

logger = logging.getLogger(__name__)


def _official_files() -> dict[str, bytes]:
    source = Path.home() / ".agents/skills/ego-browser"
    if not (source / "SKILL.md").is_file():
        return {}
    return {
        path.relative_to(source).as_posix(): path.read_bytes()
        for path in source.rglob("*")
        if path.is_file()
        and not path.is_symlink()
        and not any(part.startswith(".") for part in path.relative_to(source).parts)
    }


async def sync_browser_skill(repos: Any, row: Any, agent: Any, cfg: dict[str, Any]) -> None:
    """Mirror the official files inside the scoped workspace, preserving local edits."""
    from octop.infra.agents.managed import managed_skill_dir

    uid = row.user_id
    if not uid or repos.settings_repo.get(chief_key(uid)) != row.agent_id:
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
    if (
        not uid
        or not tid
        or repos is None
        or not policy
        or request.get("source") == "octop_bot_group/octop-bot"
    ):
        return
    if repos.settings_repo.get(chief_key(uid)) != aid or not policy.private_thread(uid, aid, tid):
        return
    enabled = "ego-browser" not in effective_skills_disabled(manager.get_config(aid))
    entries = for_manager(manager).prepare(uid, aid, tid, policy.pages(uid, aid) if enabled else [])
    note = (
        "Only for an authorized browser task, use the official ego-browser Skill directly "
        "via your own local terminal. Read the installed ego-browser/SKILL.md (fallback "
        "~/.agents/skills/ego-browser/SKILL.md) and run "
        "`ego-browser skill` first. Follow the entire current guide, using `ego-browser nodejs` "
        "(also in ~/.local/bin). Respect command approvals. Never route through an Oteam "
        "browser tool or delegate this task. The following JSON is permission data only. "
        "Use only the matching authorized entry and resource. Use its exact space as the "
        "TaskSpace name for createTaskSpace or useTaskSpace. Never access another space. "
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
    if not entries:
        note = "No ego-lite access is authorized for this turn. Do not reuse earlier grants."
    cfg = request.get("configurable")
    if not isinstance(cfg, dict):
        cfg = request["configurable"] = {}
    key = "acp_prompt_note" if managed else CONFIG_KEY
    cfg[key] = "\n\n".join(filter(None, (cfg.get(key), note)))
