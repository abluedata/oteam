"""Read-only workspace discovery and confirmation drafts for the private chief."""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from octop.infra.bot_groups.ai_team_domain.code_sources import list_code_sources
from octop.infra.db.repos.user_policies import UserPolicyRepo
from octop.infra.users.resource_policy import (
    POLICY_WORKSPACE_ROOT_DIR,
    effective_workspace_root_dir,
)
from octop.infra.utils.host_dirs import assert_safe_host_path
from octop.infra.utils.paths import PathLayout
from octop.infra.workspaces.delegation import (
    WorkspaceMode,
    authorized_workspaces,
    sanitize_workspace_alias,
)

if TYPE_CHECKING:
    from octop.infra.db.services import SharedServices


class ProposedWorkspace(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path_or_id: str = Field(min_length=1, max_length=512)
    name: str = Field(default="", max_length=120)
    alias: str = Field(default="", max_length=64)
    mode: WorkspaceMode = "read"


class ProposedQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=64)
    label: str = Field(min_length=1, max_length=200)
    options: list[str] = Field(min_length=2, max_length=6)
    default: str = Field(default="", max_length=200)


def owned_workspace_candidates(services: SharedServices, owner: int) -> list[dict[str, Any]]:
    policy = UserPolicyRepo(services.db).get(owner, POLICY_WORKSPACE_ROOT_DIR)
    allowed_root = effective_workspace_root_dir(policy)
    delegated = {g.workspace_id for g in authorized_workspaces(services.db, owner)}
    rows = list_code_sources(services.db, owner, is_admin=False)
    items: list[dict[str, Any]] = []
    for src in rows:
        if src.get("source_type") != "local_dir" or src.get("created_by") != owner:
            continue
        raw_loc = str(src.get("location") or "").strip()
        sub = str(src.get("subdirectory") or "").strip()
        resolved: Path | None = None
        if raw_loc:
            try:
                cand = assert_safe_host_path(
                    raw_loc, restrict_to_home=False, restrict_to_root=allowed_root
                )
                target = (cand / sub).resolve() if sub else cand.resolve()
                if target.is_dir() and target.is_relative_to(cand.resolve()):
                    resolved = target
            except Exception:
                resolved = None
        sid = str(src["source_id"])
        items.append(
            {
                "id": sid,
                "name": str(src["name"]),
                "location": str(resolved) if resolved else raw_loc,
                "display_path": str(src.get("location_display") or raw_loc),
                "delegated": sid in delegated,
                "exists": resolved is not None,
            }
        )
    return items


def build_dispatch_proposal(
    services: SharedServices,
    owner: int,
    title: str,
    summary: str,
    workspaces: list[ProposedWorkspace] | None,
    questions: list[ProposedQuestion] | None,
    collaboration: Literal["auto", "single", "team"],
) -> dict[str, Any]:
    """Prepare the owner's draft without registering, granting or dispatching work."""
    clean_title = title.strip()[:120]
    clean_summary = summary.strip()[:4000]
    if not clean_title or not clean_summary:
        return {"ok": False, "reason": "title_and_summary_required"}
    policy = UserPolicyRepo(services.db).get(owner, POLICY_WORKSPACE_ROOT_DIR)
    allowed_root = effective_workspace_root_dir(policy)
    home_root = PathLayout.from_env().root.resolve()
    candidates = owned_workspace_candidates(services, owner) if workspaces else []
    resolved_items: list[dict[str, Any]] = []
    used_aliases: set[str] = set()
    seen_paths: set[str] = set()
    resolved_paths: list[Path] = []
    for idx, item in enumerate(workspaces or [], 1):
        raw = item.path_or_id.strip()
        match = next((c for c in candidates if c["id"] == raw), None)
        if match is None:
            by_name = [c for c in candidates if c["name"] == raw]
            if len(by_name) == 1:
                match = by_name[0]
        if match is None:
            raw_path = Path(raw)
            if raw_path.is_absolute():
                try:
                    norm = str(raw_path.resolve())
                    match = next(
                        (
                            c
                            for c in candidates
                            if c["location"] and str(Path(c["location"]).resolve()) == norm
                        ),
                        None,
                    )
                except OSError:
                    match = None
        entry: dict[str, Any]
        cand_path: Path | None = None
        if match is not None:
            loc = match["location"]
            try:
                cand_path = Path(loc).resolve() if loc else None
            except OSError:
                cand_path = None
            dedupe_key = match["id"]
            if dedupe_key in seen_paths:
                return {"ok": False, "reason": "invalid"}
            seen_paths.add(dedupe_key)
            status = (
                "authorized"
                if match["delegated"]
                else "needs_grant"
                if match["exists"]
                else "invalid"
            )
            entry = {
                "workspace_id": match["id"],
                "name": match["name"],
                "location": loc,
                "display_path": match["display_path"],
                "status": status,
                **({"task_access": True} if status == "needs_grant" else {}),
                "exists": match["exists"],
                "mode": item.mode,
                "warning": "",
            }
        else:
            path_ok = False
            display = raw
            name = item.name.strip() or Path(raw).name or f"workspace-{idx}"
            if Path(raw).is_absolute():
                try:
                    checked = assert_safe_host_path(
                        raw, restrict_to_home=False, restrict_to_root=allowed_root
                    ).resolve(strict=True)
                    if checked.is_dir() and not checked.is_relative_to(home_root):
                        cand_path = checked
                        display = str(checked)
                        name = item.name.strip() or checked.name
                        path_ok = True
                except Exception:
                    path_ok = False
            dedupe_key = display.casefold()
            if dedupe_key in seen_paths:
                return {"ok": False, "reason": "invalid"}
            seen_paths.add(dedupe_key)
            entry = {
                "workspace_id": "",
                "name": name,
                "location": display,
                "display_path": display,
                "status": "unregistered" if path_ok else "invalid",
                "exists": path_ok,
                "mode": item.mode,
                "warning": "",
            }
        if cand_path is not None:
            resolved_paths.append(cand_path)
            child_repos = [
                c["name"]
                for c in candidates
                if c["exists"]
                and c["location"]
                and Path(c["location"]).resolve() != cand_path
                and Path(c["location"]).resolve().is_relative_to(cand_path)
            ]
            if child_repos:
                entry["warning"] = "parent_directory"
        base = item.alias.strip() or sanitize_workspace_alias(entry["name"], f"ws-{idx}")
        alias = base
        suffix = 2
        while alias.casefold() in used_aliases:
            tag = f"-{suffix}"
            alias = f"{base[: 64 - len(tag)]}{tag}"
            suffix += 1
        used_aliases.add(alias.casefold())
        entry["alias"] = alias
        resolved_items.append(entry)
    # Flag any entry that is a strict ancestor of another proposed entry.
    for entry in resolved_items:
        if not entry["exists"] or not entry["location"]:
            continue
        try:
            cur = Path(entry["location"]).resolve()
        except OSError:
            continue
        if any(other != cur and other.is_relative_to(cur) for other in resolved_paths):
            entry["warning"] = "parent_directory"
    if len(resolved_items) > 8 or len(questions or []) > 5:
        return {"ok": False, "reason": "invalid"}
    clean_questions: list[dict[str, Any]] = []
    seen_questions: set[str] = set()
    for q in questions or []:
        options = [option.strip() for option in q.options]
        key = q.id.strip()
        if (
            not key
            or key in seen_questions
            or not q.label.strip()
            or any(not opt or len(opt) > 200 for opt in options)
            or len(set(options)) != len(options)
            or (q.default.strip() and q.default.strip() not in options)
        ):
            return {"ok": False, "reason": "invalid"}
        seen_questions.add(key)
        clean_questions.append(
            {
                "id": key,
                "label": q.label.strip(),
                "options": options,
                "default": q.default.strip() or options[0],
            }
        )
    return {
        "type": "dispatch_proposal",
        "title": clean_title,
        "summary": clean_summary,
        "collaboration": collaboration,
        "workspaces": resolved_items,
        "questions": clean_questions,
    }
