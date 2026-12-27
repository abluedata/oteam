"""Multi-agent session chaining and incremental context handoff across local coding engines."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import cast, get_args

from pydantic import BaseModel, Field

from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.llm_text import strip_internal_tags
from octop.infra.workspaces.local_sessions_acp import antigravity_history
from octop.infra.workspaces.local_sessions_history import (
    read_claude_messages,
    read_codex_messages,
    read_pi_messages,
)
from octop.infra.workspaces.local_sessions_images import strip_inline_images
from octop.infra.workspaces.local_sessions_types import (
    HANDOFF_CLOSE,
    HANDOFF_OPEN,
    PROVIDER_LABELS,
    ExternalSessionProvider,
    LocalSessionMessage,
    LocalSessionProvider,
    LocalSessionSummary,
)

CHAIN_SETTINGS_PREFIX = "local_session_chain:"
EXTERNAL_PROVIDERS: frozenset[str] = frozenset(get_args(ExternalSessionProvider))
_FILE_READERS = {
    "codex": read_codex_messages,
    "claude_code": read_claude_messages,
    "pi": read_pi_messages,
}
_MAX_HANDOFF_CHARS = 24_000
_MAX_TURN_REPLY_CHARS = 6_000


def is_external_provider(provider: str) -> bool:
    return provider in EXTERNAL_PROVIDERS


def as_external_provider(provider: str) -> ExternalSessionProvider:
    if is_external_provider(provider):
        return cast(ExternalSessionProvider, provider)
    raise ValueError(f"Unsupported external provider: {provider}")


class ChainSegment(BaseModel):
    provider: ExternalSessionProvider
    session_key: str
    turns: int


class SessionChain(BaseModel):
    root_key: str
    active_provider: ExternalSessionProvider
    members: dict[ExternalSessionProvider, str] = Field(default_factory=dict)
    models: dict[ExternalSessionProvider, str] = Field(default_factory=dict)
    efforts: dict[ExternalSessionProvider, str] = Field(default_factory=dict)
    segments: list[ChainSegment] = Field(default_factory=list)

    def member_keys(self) -> set[str]:
        keys = {self.root_key}
        for provider, native_id in self.members.items():
            if native_id:
                keys.add(f"{provider}:{native_id}")
        return keys

    def providers(self) -> set[LocalSessionProvider]:
        result: set[LocalSessionProvider] = {self.active_provider, *self.members.keys()}
        root_provider = self.root_key.partition(":")[0]
        if is_external_provider(root_provider):
            result.add(as_external_provider(root_provider))
        return result


def chain_setting_key(root_key: str) -> str:
    return f"{CHAIN_SETTINGS_PREFIX}{root_key}"


def load_chains(services: SharedServices) -> dict[str, SessionChain]:
    rows = services.settings_repo.with_prefix(CHAIN_SETTINGS_PREFIX)
    result: dict[str, SessionChain] = {}
    for raw in rows.values():
        try:
            chain = SessionChain.model_validate_json(raw)
        except ValueError:
            continue
        if chain.root_key:
            result[chain.root_key] = chain
    return result


def find_chain(chains: dict[str, SessionChain], session_key: str) -> SessionChain | None:
    direct = chains.get(session_key)
    if direct is not None:
        return direct
    for chain in chains.values():
        if session_key in chain.member_keys():
            return chain
    return None


def load_chain_for_key(services: SharedServices, session_key: str) -> SessionChain | None:
    raw = services.settings_repo.get(chain_setting_key(session_key))
    if raw:
        try:
            chain = SessionChain.model_validate_json(raw)
            if chain.root_key == session_key:
                return chain
        except ValueError:
            pass
    return find_chain(load_chains(services), session_key)


def save_chain(services: SharedServices, chain: SessionChain) -> None:
    services.settings_repo.set(chain_setting_key(chain.root_key), chain.model_dump_json())


def split_into_turns(messages: list[LocalSessionMessage]) -> list[list[LocalSessionMessage]]:
    """Group a single provider transcript into user-anchored turns."""
    turns: list[list[LocalSessionMessage]] = []
    for msg in messages:
        if msg.role == "user" or not turns:
            turns.append([msg])
        else:
            turns[-1].append(msg)
    return turns


def ordered_chain_turns(
    chain: SessionChain,
    member_messages: dict[ExternalSessionProvider, list[LocalSessionMessage]],
) -> list[tuple[ExternalSessionProvider, list[LocalSessionMessage]]]:
    """Reconstruct chronological turns across sealed segments and active tail."""
    turns_by_provider = {
        provider: split_into_turns(msgs) for provider, msgs in member_messages.items()
    }
    cursors: dict[ExternalSessionProvider, int] = dict.fromkeys(turns_by_provider, 0)
    ordered: list[tuple[ExternalSessionProvider, list[LocalSessionMessage]]] = []

    for seg in chain.segments:
        avail = turns_by_provider.get(seg.provider, [])
        start = cursors.get(seg.provider, 0)
        end = min(len(avail), start + max(0, seg.turns))
        for turn in avail[start:end]:
            ordered.append((seg.provider, turn))
        cursors[seg.provider] = end

    active_avail = turns_by_provider.get(chain.active_provider, [])
    active_start = cursors.get(chain.active_provider, 0)
    for turn in active_avail[active_start:]:
        ordered.append((chain.active_provider, turn))
    cursors[chain.active_provider] = len(active_avail)

    for provider, avail in turns_by_provider.items():
        start = cursors.get(provider, 0)
        for turn in avail[start:]:
            ordered.append((provider, turn))

    return ordered


def assemble_chain_messages(
    chain: SessionChain,
    member_messages: dict[ExternalSessionProvider, list[LocalSessionMessage]],
) -> list[LocalSessionMessage]:
    """Flatten chronological multi-agent turns with unique message IDs and provider tags."""
    root_provider = chain.root_key.partition(":")[0]
    result: list[LocalSessionMessage] = []
    seen_ids: set[str] = set()
    for provider, turn in ordered_chain_turns(chain, member_messages):
        for msg in turn:
            base_id = (
                msg.message_id if provider == root_provider else f"{provider}:{msg.message_id}"
            )
            mid = base_id
            suffix = len(result)
            while mid in seen_ids:
                mid = f"{base_id}:{suffix}"
                suffix += 1
            seen_ids.add(mid)
            result.append(msg.model_copy(update={"provider": provider, "message_id": mid}))
    return result


def _sanitize_handoff_piece(text: str) -> str:
    return strip_inline_images(strip_internal_tags(text))


def _clip_reply(text: str) -> str:
    if len(text) <= _MAX_TURN_REPLY_CHARS:
        return text
    head = _MAX_TURN_REPLY_CHARS // 3
    tail = _MAX_TURN_REPLY_CHARS - head
    return f"{text[:head].rstrip()}\n...[truncated]...\n{text[-tail:].lstrip()}"


def _format_turn_block(
    index: int, provider: ExternalSessionProvider, turn: list[LocalSessionMessage]
) -> str:
    label = PROVIDER_LABELS[provider]
    user_parts: list[str] = []
    reply_parts: list[str] = []
    files: list[str] = []
    tools: list[str] = []
    for msg in turn:
        if msg.role == "user":
            if text := _sanitize_handoff_piece(msg.content):
                user_parts.append(text)
        elif msg.role == "assistant":
            if text := _sanitize_handoff_piece(msg.content):
                reply_parts.append(text)
            if msg.tool_summary:
                for item in msg.tool_summary.split(","):
                    name = item.strip()
                    if name and name not in tools:
                        tools.append(name)
            for act in msg.activities:
                if act.kind == "tool":
                    name = act.tool_name or act.title or "tool"
                    if name not in tools:
                        tools.append(name)
                for fpath in act.files:
                    if fpath and fpath not in files:
                        files.append(fpath)
    lines = [f"--- Turn {index} ({label}) ---"]
    if user_parts:
        lines.append("User: " + "\n".join(user_parts))
    if files:
        lines.append("Touched files: " + ", ".join(files[:16]))
    elif tools:
        lines.append("Tools used: " + ", ".join(tools[:12]))
    if reply_parts:
        lines.append(f"Assistant ({label}): " + _clip_reply("\n\n".join(reply_parts)))
    elif user_parts and not files and not tools:
        lines.append(f"Assistant ({label}): [Turn interrupted before completion]")
    return "\n".join(lines).replace(HANDOFF_CLOSE, "[ /oteam session handoff context ]")


def format_handoff_prompt(
    unseen_turns: list[tuple[ExternalSessionProvider, list[LocalSessionMessage]]],
    user_prompt: str,
    *,
    is_resume: bool,
) -> str:
    if not unseen_turns:
        return user_prompt
    intro = (
        "Context update: Since your last turn in this workspace session, the user switched "
        "to other coding agents in the same directory. Review the intermediate turns below "
        "and re-read any modified files from disk before editing."
        if is_resume
        else "Context handoff: You are continuing an existing workspace session after the user "
        "switched coding agents in the same directory. Prior conversation turns are provided "
        "below; any file edits they made are already in the working tree."
    )
    rendered = [
        _format_turn_block(idx + 1, provider, turn)
        for idx, (provider, turn) in enumerate(unseen_turns)
    ]
    selected_reversed: list[str] = []
    used = 0
    omitted = 0
    for block in reversed(rendered):
        cost = len(block) + 2
        if selected_reversed and used + cost > _MAX_HANDOFF_CHARS:
            omitted += 1
            continue
        selected_reversed.append(block[:_MAX_HANDOFF_CHARS])
        used += cost
    blocks = list(reversed(selected_reversed))
    if omitted:
        blocks.insert(0, f"[{omitted} earlier turn(s) omitted for context budget]")
    body = "\n\n".join([intro, *blocks])
    return f"{HANDOFF_OPEN}\n{body}\n{HANDOFF_CLOSE}\n{user_prompt}"


def prepare_chain_switch(
    existing: SessionChain | None,
    *,
    root_key: str,
    root_provider: ExternalSessionProvider,
    root_native_id: str,
    target_provider: ExternalSessionProvider,
    member_messages: dict[ExternalSessionProvider, list[LocalSessionMessage]],
    available_files: set[str],
    model: str | None,
    effort: str | None,
) -> tuple[
    SessionChain, str | None, list[tuple[ExternalSessionProvider, list[LocalSessionMessage]]]
]:
    """Advance chain state for a new turn on target_provider and return unseen turns."""
    chain = (
        existing.model_copy(deep=True)
        if existing is not None
        else SessionChain(
            root_key=root_key,
            active_provider=root_provider,
            members={root_provider: root_native_id},
        )
    )
    prev_provider = chain.active_provider
    unified = ordered_chain_turns(chain, member_messages)
    prev_turns = sum(provider == prev_provider for provider, _ in unified)
    sealed_prev = sum(seg.turns for seg in chain.segments if seg.provider == prev_provider)
    unsealed_prev = max(0, prev_turns - sealed_prev)

    if target_provider != prev_provider:
        if unsealed_prev > 0:
            prev_native = chain.members.get(prev_provider, "")
            prev_key = f"{prev_provider}:{prev_native}" if prev_native else root_key
            if chain.segments and chain.segments[-1].provider == prev_provider:
                chain.segments[-1].turns += unsealed_prev
            else:
                chain.segments.append(
                    ChainSegment(
                        provider=prev_provider,
                        session_key=prev_key,
                        turns=unsealed_prev,
                    )
                )
        chain.active_provider = target_provider

    resume_native_id = chain.members.get(target_provider) or None
    if (
        resume_native_id
        and target_provider in _FILE_READERS
        and f"{target_provider}:{resume_native_id}" not in available_files
    ):
        # Native CLI transcript was removed on disk; start a fresh sub-session with full history.
        resume_native_id = None
        chain.members.pop(target_provider, None)
        chain.segments = [seg for seg in chain.segments if seg.provider != target_provider]

    # Anchor to the last recorded turn, not an absolute offset. Missing member
    # logs shift the transcript, and a failed launch may have recorded no turn.
    synced_from = 0
    if resume_native_id:
        for i in range(len(unified) - 1, -1, -1):
            if unified[i][0] == target_provider:
                synced_from = i + 1
                break
    unseen = unified[synced_from:]

    if model:
        chain.models[target_provider] = model
    if effort:
        chain.efforts[target_provider] = effort

    return chain, resume_native_id, unseen


def merge_chain_summary(
    chain: SessionChain,
    root_sum: LocalSessionSummary,
    found: list[LocalSessionSummary],
    active_sum: LocalSessionSummary | None,
) -> LocalSessionSummary:
    active_provider = chain.active_provider
    active_native = chain.members.get(active_provider, "")
    latest_sum = max(found, key=lambda s: s.updated_at or 0)
    any_running = any(s.is_turn_active for s in found)
    return root_sum.model_copy(
        update={
            "session_key": chain.root_key,
            "provider": active_provider,
            "provider_label": PROVIDER_LABELS[active_provider],
            "native_id": active_native or root_sum.native_id,
            "model": (
                active_sum.model
                if active_sum and active_sum.model
                else chain.models.get(active_provider, "")
            ),
            "effort": (
                active_sum.effort
                if active_sum and active_sum.effort
                else chain.efforts.get(active_provider, "")
            ),
            "preview": (
                active_sum.preview if active_sum and active_sum.preview else latest_sum.preview
            ),
            "updated_at": max((s.updated_at or 0 for s in found), default=0) or None,
            "is_turn_active": any_running,
            "status": "running" if any_running else "idle",
            "branch": active_sum.branch if active_sum and active_sum.branch else root_sum.branch,
        }
    )


async def load_provider_messages(
    files: dict[str, Path],
    raw_sessions: dict[str, LocalSessionSummary],
    provider: ExternalSessionProvider,
    native_id: str,
    cwd: str,
    updated_at: int | None,
    *,
    strict: bool = True,
) -> list[LocalSessionMessage]:
    if not native_id or native_id.startswith("pending-"):
        return []
    sub_key = f"{provider}:{native_id}"
    if provider in _FILE_READERS:
        file_path = files.get(sub_key)
        if file_path is None:
            return []
        reader = _FILE_READERS[provider]
        try:
            return await asyncio.to_thread(reader, file_path)
        except OSError as exc:
            if strict:
                raise OctopError.localized(ErrorCode.NOT_FOUND) from exc
            return []
    raw_meta = raw_sessions.get(sub_key)
    ag_updated = raw_meta.updated_at if raw_meta is not None else updated_at
    try:
        return await antigravity_history(cwd, native_id, ag_updated)
    except OctopError:
        if strict:
            raise
        return []


async def collect_chain_member_messages(
    files: dict[str, Path],
    raw_sessions: dict[str, LocalSessionSummary],
    chain: SessionChain,
    cwd: str,
    updated_at: int | None,
) -> dict[ExternalSessionProvider, list[LocalSessionMessage]]:
    entries = [(provider, native_id) for provider, native_id in chain.members.items() if native_id]
    loaded = await asyncio.gather(
        *(
            load_provider_messages(
                files,
                raw_sessions,
                provider,
                native_id,
                cwd,
                updated_at,
                strict=provider == chain.active_provider,
            )
            for provider, native_id in entries
        )
    )
    return dict(zip((p for p, _ in entries), loaded, strict=False))
