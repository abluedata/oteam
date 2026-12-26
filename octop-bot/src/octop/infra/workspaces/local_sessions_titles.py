"""Compact main titles for imported CLI sessions without rewriting their transcripts."""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from functools import partial
from hashlib import sha256

from octop.infra.agents.manager import AgentManager
from octop.infra.db.services import SharedServices
from octop.infra.gateway.process.thread_title import clean_generated_title, clip_title_source
from octop.infra.text_assist import run_text_assist
from octop.infra.users.identity import User
from octop.infra.utils.locale import resolve_user_locale
from octop.infra.workspaces.local_sessions_discovery import SessionIndex, session_detail
from octop.infra.workspaces.local_sessions_types import LocalSessionsOverview, LocalSessionSummary

logger = logging.getLogger(__name__)
_PREFIX = "local_session_title:"
_MAX_INFLIGHT = 2
_RETRY_SECONDS = 300
_tasks: dict[tuple[int, str], asyncio.Task[None]] = {}


def _finished(key: tuple[int, str], task: asyncio.Task[None]) -> None:
    _tasks.pop(key, None)
    if not task.cancelled():
        task.exception()


def _key(user: User, session: LocalSessionSummary) -> str:
    digest = sha256(session.session_key.encode()).hexdigest()
    return f"{_PREFIX}{user.id}:{digest}"


def _record(raw: str | None) -> dict[str, str | int]:
    try:
        value = json.loads(raw or "{}")
    except (TypeError, ValueError):
        return {}
    if not isinstance(value, dict):
        return {}
    return {k: v for k, v in value.items() if isinstance(v, (str, int))}


def _eligible(session: LocalSessionSummary) -> bool:
    # Oteam already generates titles and Antigravity supplies its own title.
    root_provider, _, root_native = session.session_key.partition(":")
    return (
        root_provider in {"codex", "claude_code"}
        and bool(session.title.strip())
        and session.title != root_native
        and not root_native.startswith("pending-")
    )


def _apply(session: LocalSessionSummary, record: dict[str, str | int]) -> LocalSessionSummary:
    title = record.get("title")
    if record.get("source") == session.title and isinstance(title, str) and title:
        return session.model_copy(update={"title": title})
    return session


async def cached_session_title(
    services: SharedServices, user: User, session: LocalSessionSummary
) -> LocalSessionSummary:
    """Use the same cached main title in the selected session header."""
    if not _eligible(session):
        return session
    raw = await asyncio.to_thread(services.settings_repo.get, _key(user, session))
    return _apply(session, _record(raw))


def _compact(text: str) -> str:
    title = clean_generated_title(text).strip("`# ")
    if re.search(r"[\u4e00-\u9fff]", title):
        return title[:20].strip()
    return " ".join(title.split()[:8])[:40].strip()


async def _generate(
    services: SharedServices,
    manager: AgentManager,
    user: User,
    index: SessionIndex,
    session: LocalSessionSummary,
    key: str,
) -> None:
    record: dict[str, str | int] = {"source": session.title}
    try:
        detail = await session_detail(services, index, session.session_key)
        source = next((m.content for m in detail.messages if m.role == "user" and m.content), "")
        source = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", source)
        # Desktop exports can prepend attachment inventories to the actual request.
        source = re.split(r"(?m)^## My request:\s*", source, maxsplit=1)[-1].strip()
        if not source or source.startswith("/"):
            record["title"] = session.title
        else:
            locale = await asyncio.to_thread(
                resolve_user_locale, user_repo=services.user_repo, user_id=user.id
            )
            generated = await run_text_assist(
                models=manager.host_models,
                kind="chat.thread_title",
                text=clip_title_source(source),
                locale=locale,
            )
            title = _compact(generated)
            if not title:
                raise ValueError("empty session title")
            record["title"] = title
    except asyncio.CancelledError:
        raise
    except Exception:
        logger.warning("local session title generation failed key=%s", session.session_key)
        record["retry_after"] = int(time.time()) + _RETRY_SECONDS
    try:
        await asyncio.to_thread(
            services.settings_repo.set, key, json.dumps(record, ensure_ascii=False)
        )
    except Exception:
        logger.warning("local session title cache write failed key=%s", session.session_key)


async def compact_overview_titles(
    services: SharedServices,
    manager: AgentManager,
    user: User,
    index: SessionIndex,
    overview: LocalSessionsOverview,
) -> LocalSessionsOverview:
    """Return cached titles immediately and name visible imported sessions in background.

    Only the title field changes. Existing overview streaming publishes finished
    titles. Requests never wait for a model and no CLI/subscription turn is used.
    """
    records = await asyncio.to_thread(services.settings_repo.with_prefix, f"{_PREFIX}{user.id}:")
    originals = {s.session_key: s for g in overview.workspaces for s in g.sessions if _eligible(s)}
    replacements = {
        sid: _apply(session, _record(records.get(_key(user, session))))
        for sid, session in originals.items()
    }
    # Strict bool also keeps unloaded/test-double managers from starting model calls.
    if manager.has_regular_chat_model() is True:
        for session in sorted(originals.values(), key=lambda s: s.updated_at or 0, reverse=True):
            key = _key(user, session)
            task_key = (id(services.db), key)
            record = _record(records.get(key))
            # A changed source title may be a native rename; never overwrite it.
            if record and record.get("source") != session.title:
                continue
            retry_after = record.get("retry_after", 0)
            if record.get("title") or (isinstance(retry_after, int) and retry_after > time.time()):
                continue
            if task_key in _tasks or len(_tasks) >= _MAX_INFLIGHT:
                continue
            task = asyncio.create_task(_generate(services, manager, user, index, session, key))
            _tasks[task_key] = task
            task.add_done_callback(partial(_finished, task_key))
    return overview.model_copy(
        update={
            "recent": [replacements.get(s.session_key, s) for s in overview.recent],
            "workspaces": [
                group.model_copy(
                    update={
                        "sessions": [replacements.get(s.session_key, s) for s in group.sessions]
                    }
                )
                for group in overview.workspaces
            ],
        }
    )
