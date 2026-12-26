"""Smart-approval preparation for private managed Chief turns."""

from __future__ import annotations

from typing import Any


def is_smart_private_turn(
    manager: Any,
    agent_id: str,
    request: dict[str, Any],
    *,
    tid: str,
    user_id: int | None,
) -> bool:
    """Return True when the turn is a smart-approval private Chief dashboard turn."""
    from octop.infra.agents.bot_workspace import chief_key
    from octop.infra.agents.security.hitl_session import parse_hitl_session_policy

    repo = getattr(getattr(manager, "_hitl_session_store", None), "_repo", None)
    get_thread = getattr(repo, "get", None)
    if not tid or not callable(get_thread):
        return False
    thread = get_thread(tid)
    owner = getattr(thread, "user_id", None)
    if (
        not owner
        or getattr(thread, "channel_type", None) != "dashboard"
        or getattr(thread, "agent_id", None) != agent_id
        or user_id != owner
        or request.get("source") == "octop_bot_group/octop-bot"
    ):
        return False
    raw = getattr(thread, "hitl_policy", None)
    return bool(
        (not raw or parse_hitl_session_policy(raw).mode == "smart")
        and manager._repos.settings_repo.get(chief_key(owner)) == agent_id
        and manager._user_is_admin(owner)
    )


def apply_smart_approval(
    manager: Any,
    agent_id: str,
    request: dict[str, Any],
    configurable: dict[str, Any],
    note: str | None,
    *,
    runner: str,
    tid: str,
    user_id: int | None,
) -> str | None:
    """Attach smart-approval overrides and return the updated prompt note."""
    from octop.infra.agents.acp import smart_approval

    supported = runner in {"antigravity", "codex"} or (
        runner == "pi" and getattr(manager.get_row(agent_id), "kind", None) == "expert"
    )
    smart = supported and is_smart_private_turn(
        manager, agent_id, request, tid=tid, user_id=user_id
    )
    extra_note = smart_approval.prepare(tid, smart)
    if extra_note:
        configurable["acp_permission_mode"] = "ask"
        configurable["acp_session_mode"] = "read-only" if runner == "codex" else "default"
        return f"{note}\n{extra_note}" if note else extra_note
    return note


def normalize_catalog(raw: Any) -> tuple[tuple[str, str, str], ...]:
    """Normalize knowledge-base catalog rows into immutable tuples."""
    if not isinstance(raw, list):
        return ()
    rows: list[tuple[str, str, str]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        kb_id = str(item.get("id") or "").strip()
        name = str(item.get("name") or kb_id).strip()
        if not kb_id and not name:
            continue
        rows.append((kb_id or name, name or kb_id, str(item.get("description") or "").strip()))
    return tuple(rows)


def unique_ids(raw: Any) -> list[str]:
    """Deduplicate non-empty string ids while preserving order."""
    if not isinstance(raw, list):
        return []
    seen: set[str] = set()
    out: list[str] = []
    for item in raw:
        text = str(item).strip()
        if text and text not in seen:
            seen.add(text)
            out.append(text)
    return out
