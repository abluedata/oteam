"""File operations against an assignment's explicitly named workspace mounts."""

from __future__ import annotations

import asyncio
from typing import Any

from octop.infra.agents.acp.team_workspace_mcp import TeamWorkspaceScope, run_workspace_tool
from octop.infra.run_control import ControlError
from octop.infra.workspaces.assignment_copy import AssignmentTarget


def _prefix_lines(alias: str, text: str) -> str:
    if text in {"", "(empty)", "(no matches)"} or text.startswith("Error:"):
        return text
    lines = []
    for line in text.splitlines():
        clean = line.lstrip("/")
        lines.append(f"{alias}/{clean}" if clean else f"{alias}/")
    return "\n".join(lines)


async def run_mounted_tool(target: AssignmentTarget, name: str, args: dict[str, Any]) -> str:
    mounts = target.mounts
    assert mounts is not None
    raw_path = str(args.get("file_path") or args.get("path") or "").strip()
    is_root = raw_path in {"", ".", "./"}
    if is_root:
        try:
            await asyncio.to_thread(mounts.root)
        except ControlError as exc:
            return f"Error: {exc.code}"
        if name == "ls":
            return "\n".join(f"{alias}/" for alias in mounts.aliases) or "(empty)"
        if name in {"glob", "grep"}:
            collected: list[str] = []
            for copy in mounts.copies:
                ws = target.mount_workspaces[copy.grant.alias]
                sub_args = {**args, "path": "."}
                res = await run_workspace_tool(
                    name,
                    sub_args,
                    scope=TeamWorkspaceScope(host_agent_id="", directory="", execute=False),
                    workspace=ws,
                    backend=ws.backend,
                )
                if res.startswith("Error:"):
                    return res
                if res not in {"", "(empty)", "(no matches)"}:
                    collected.append(_prefix_lines(copy.grant.alias, res))
            if collected:
                return "\n".join(collected)
            return "(empty)" if name == "glob" else "(no matches)"
        return "Error: workspace_forbidden"
    try:
        copy, inner_rel = mounts.resolve(raw_path)
    except ControlError as exc:
        return f"Error: {exc.code}"
    writing = name in {"write_file", "edit_file", "delete"}
    if writing and not inner_rel:
        return "Error: workspace_forbidden"
    key = f"{copy.grant.alias}/{inner_rel}" if inner_rel else copy.grant.alias
    if writing:
        target.write_failures[key] = "workspace_write_failed"
    try:
        await asyncio.to_thread(copy.before_tool, name, inner_rel)
    except ControlError as exc:
        if writing:
            target.write_failures[key] = exc.code
        return f"Error: {exc.code}"
    rewritten = dict(args)
    target_key = "file_path" if "file_path" in rewritten else "path"
    rewritten[target_key] = inner_rel or "."
    ws = target.mount_workspaces[copy.grant.alias]
    result = await run_workspace_tool(
        name,
        rewritten,
        scope=TeamWorkspaceScope(host_agent_id="", directory="", execute=False),
        workspace=ws,
        backend=ws.backend,
    )
    if writing and not result.startswith("Error:"):
        target.write_failures.pop(key, None)
    if name in {"ls", "glob", "grep"}:
        return _prefix_lines(copy.grant.alias, result)
    return result
