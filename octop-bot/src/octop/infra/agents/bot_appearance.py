"""Stable Octop Bot characters, with role presets and owner-selected appearances."""

from __future__ import annotations

import re
from collections import Counter
from typing import TYPE_CHECKING, Literal

from pydantic import BaseModel, field_validator

from octop.infra.errors import ErrorCode, OctopError

if TYPE_CHECKING:
    from octop.infra.db.repos.agents import AgentRow
    from octop.infra.db.repos.settings import SettingsRepo

Shape = Literal[
    "octop",
    "whale",
    "star",
    "moon",
    "wave",
    "squircle",
    "zed",
    "hex",
    "gumdrop",
    "peanut",
    "saucer",
    "bunny",
    "kitty",
    "beacon",
    "plus",
    "magnet",
    "acorn",
    "pebbles",
    "cushion",
    "ring",
    "gem",
]
_DEFAULT_SHAPES: tuple[Shape, ...] = (
    "star",
    "moon",
    "gumdrop",
    "peanut",
    "bunny",
    "kitty",
    "acorn",
)
_DEFAULT_COLORS = ("red", "orange", "yellow", "green", "cyan", "blue", "violet", "magenta")
_COLORS = {
    "black",
    "brown",
    "gray",
    "aurora",
    "deepseek",
    "charcoal",
    "graphite",
    "rose",
    "sky",
    "tangerine",
    "cobalt",
    *_DEFAULT_COLORS,
}


class Character(BaseModel):
    shape: Shape
    color: str

    @field_validator("color")
    @classmethod
    def valid_color(cls, value: str) -> str:
        if value not in _COLORS and not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
            raise ValueError("Choose a palette color or a six-digit hex color.")
        return value.lower()


class Appearance(Character):
    source: Literal["character", "photo"]


class _Preference(BaseModel):
    original: Character
    selected: Character | None = None
    source: Literal["auto", "character", "photo"] = "auto"


_CHIEF_LOOK = Character(shape="octop", color="rose")
_ROLE_LOOKS = (
    (("选题", "策划", "制片", "planner", "strategist"), Character(shape="star", color="yellow")),
    (
        ("文案", "写作", "撰稿", "编辑", "writer", "editor", "copywriter"),
        Character(shape="moon", color="violet"),
    ),
    (("视觉", "美术", "设计", "design", "illustrat"), Character(shape="gem", color="magenta")),
    (("数据", "分析", "运营", "analytics", "analyst"), Character(shape="hex", color="cyan")),
)
_SHAPE_PORTRAIT_IDS: dict[str, str] = {
    "gumdrop": "default",
    "star": "scene-marketing",
    "moon": "scene-content-creation",
    "gem": "scene-design",
    "hex": "scene-data",
    "peanut": "general-assistant",
    "bunny": "expert-docs",
    "kitty": "scene-tech",
    "acorn": "karpathy-knowledge-base",
    "wave": "scene-media",
    "squircle": "office-automation",
    "zed": "expert-engineering",
    "saucer": "multi-agent-orchestrator",
    "beacon": "ai-safety-guardian",
    "plus": "scene-healthcare",
    "magnet": "business-operations",
    "pebbles": "expert-flowchart",
    "cushion": "scene-education",
    "ring": "ai-coding-coach",
}


def portrait_url_for_shape(shape: str) -> str:
    """Map a legacy or selected character shape to a modern Oteam portrait URL."""
    from octop.infra.agents.experts.catalog import builtin_expert_avatar_url

    return builtin_expert_avatar_url(_SHAPE_PORTRAIT_IDS.get(shape, "default"))


def fallback_expert_portrait(row: AgentRow, shape: str) -> str:
    """Deterministic modern portrait for historical experts without a stored ``icon_url``."""
    from octop.infra.agents.experts.catalog import builtin_expert_avatar_url

    title = row.name.casefold()
    if "会议记录" in title or "meeting scribe" in title:
        return builtin_expert_avatar_url("expert-docs")
    if "研究员" in title or "researcher" in title:
        return builtin_expert_avatar_url("karpathy-knowledge-base")
    return portrait_url_for_shape(shape)


def default_assistant_portrait(name: str, owner: int, existing: list[AgentRow]) -> str:
    """Pick the bundled portrait once, at creation, before a future rename."""
    from octop.infra.agents.experts.catalog import builtin_expert_avatar_url

    title = name.casefold()
    if "会议记录" in title or "meeting scribe" in title:
        return builtin_expert_avatar_url("expert-docs")
    if "研究员" in title or "researcher" in title:
        return builtin_expert_avatar_url("karpathy-knowledge-base")
    portraits = {
        "star": "scene-marketing",
        "moon": "scene-content-creation",
        "gem": "scene-design",
        "hex": "scene-data",
    }
    for terms, role in _ROLE_LOOKS:
        if any(term in title for term in terms):
            return builtin_expert_avatar_url(portraits[role.shape])
    # Reuse the roster already read for creation. Other owners' choices
    # must neither influence nor leak into this user's suggested portraits.
    used = Counter(row.icon_url for row in existing if row.user_id == owner)
    pool = (
        "default",
        "scene-default",
        "expert-flowchart",
        "office-automation",
        "multi-agent-orchestrator",
        "scene-tech",
        "business-operations",
        "ai-coding-coach",
    )
    return min((builtin_expert_avatar_url(key) for key in pool), key=lambda url: used[url])


def _default_character(row: AgentRow, chief_id: str) -> Character:
    if row.agent_id == chief_id:
        return _CHIEF_LOOK
    name = row.name.casefold()
    for names, role in _ROLE_LOOKS:
        if any(term in name for term in names):
            return role
    # DS Bot characters.js (Apache-2.0). Match its unsigned 32-bit arithmetic.
    seed = 2166136261
    for char in row.agent_id:  # Octop public agent IDs are ASCII.
        seed = ((seed ^ ord(char)) * 16777619) & 0xFFFFFFFF
    value = ((seed ^ (seed >> 16)) * 73244475) & 0xFFFFFFFF
    value = ((value ^ (value >> 13)) * 3266489909) & 0xFFFFFFFF
    shape = _DEFAULT_SHAPES[(value ^ (value >> 16)) % len(_DEFAULT_SHAPES)]
    t = (seed + 1831565813) & 0xFFFFFFFF
    n = ((t ^ (t >> 15)) * (1 | t)) & 0xFFFFFFFF
    n = ((n + (n ^ (n >> 7)) * (61 | n)) ^ n) & 0xFFFFFFFF
    color = _DEFAULT_COLORS[((n ^ (n >> 14)) * len(_DEFAULT_COLORS)) >> 32]
    return Character(shape=shape, color=color)


def appearance_prefix(owner: int) -> str:
    return f"octop_bot:appearance:{owner}:"


def _preference(
    settings: SettingsRepo, row: AgentRow, chief_id: str, cached: dict[str, str] | None = None
) -> tuple[str, _Preference]:
    if row.user_id is None:
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    key = appearance_prefix(row.user_id) + row.agent_id
    raw = cached.get(key) if cached is not None else settings.get(key)
    if raw is None:
        original = _default_character(row, chief_id)
        if (
            original.shape != "octop"
            and row.color
            and (row.color in _COLORS or re.fullmatch(r"#[0-9a-fA-F]{6}", row.color))
        ):
            original = Character(shape=original.shape, color=row.color)
        raw = settings.get_or_insert(key, _Preference(original=original).model_dump_json())
    pref = _Preference.model_validate_json(raw)
    # Existing workspaces stored the former Chief default. Explicit choices live in selected.
    if row.agent_id == chief_id and pref.original.shape == "whale":
        pref.original = _CHIEF_LOOK
    return key, pref


def bot_appearance(
    settings: SettingsRepo, row: AgentRow, chief_id: str, cached: dict[str, str] | None = None
) -> Appearance:
    _, pref = _preference(settings, row, chief_id, cached)
    look = pref.selected or pref.original
    photo = bool(row.icon_url and pref.source != "character")
    return Appearance(shape=look.shape, color=look.color, source="photo" if photo else "character")


def bot_card_appearance(
    settings: SettingsRepo, row: AgentRow, chief_id: str, cached: dict[str, str] | None = None
) -> tuple[Appearance, str | None]:
    """Resolve both ``avatar`` metadata and a modern ``icon_url`` for workspace bot cards."""
    from octop.infra.agents.experts.avatar import display_agent_icon_url

    _, pref = _preference(settings, row, chief_id, cached)
    look = pref.selected or pref.original
    stored_url = display_agent_icon_url(
        agent_id=row.agent_id, stored=row.icon_url, updated_at=row.updated_at
    )
    photo = bool(stored_url and pref.source != "character")
    avatar = Appearance(
        shape=look.shape, color=look.color, source="photo" if photo else "character"
    )
    if photo:
        return avatar, stored_url
    if look.shape == "octop":
        return avatar, None
    if row.agent_id == chief_id:
        return avatar, portrait_url_for_shape(look.shape)
    if pref.selected is not None:
        return avatar, portrait_url_for_shape(look.shape)
    if stored_url:
        return avatar, stored_url
    return avatar, fallback_expert_portrait(row, look.shape)


def set_character(
    settings: SettingsRepo, row: AgentRow, chief_id: str, selected: Character | None
) -> Appearance:
    key, pref = _preference(settings, row, chief_id)
    pref.source = "character"
    pref.selected = selected
    settings.set(key, pref.model_dump_json())
    look = selected or pref.original
    return Appearance(shape=look.shape, color=look.color, source="character")


def mark_bot_photo(settings: SettingsRepo, row: AgentRow) -> None:
    if row.user_id is None:
        return
    key = appearance_prefix(row.user_id) + row.agent_id
    raw = settings.get(key)
    if raw:
        pref = _Preference.model_validate_json(raw)
        pref.source = "photo"
        settings.set(key, pref.model_dump_json())
