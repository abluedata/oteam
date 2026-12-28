"""Bound the recipients a direct expert may see on this turn.

An address only makes the destination eligible. The model still decides what
the user wants. A name in stored history, a material or a reply grants nothing.
"""

from __future__ import annotations

import re
from collections.abc import Iterable

from octop.infra.agents.bot_workspace import can_join_bot_group, chief_key
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.agents import AgentRepo, AgentRow
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.run_control import ControlError

from .manual_dispatch import declines_dispatch
from .personal_experts import ExpertRef, personal_experts, private_task_thread

# Only literal, unquoted addressees in the user's current words can authorize
# transfer. A model-selected ID alone, a description, and partial names cannot.
_QUOTED = re.compile(
    r"(?ms)^[ \t]*>[^\n]*|```.*?(?:```|\Z)|`[^`\n]*(?:`|$)|"
    r"“[^”]*(?:”|\Z)|「[^」]*(?:」|\Z)|『[^』]*(?:』|\Z)|"
    r"(?<!\w)'[^'\n]*(?:'|$)|"
    r'"[^"\n]*(?:"|$)|‘[^’]*(?:’|\Z)'
)
_ADDRESS = re.compile(
    r"(?:请|让|交给|转给|转交|派给|委派|委托|安排|找|由|给|麻烦|"
    r"\b(?:ask|involve|assign to|delegate to|hand off to))\s*$",
    re.I,
)
_VETO = re.compile(
    r"不要|不用|不必|不许|不让|不得|不准|不需|无需|禁止|勿|(?<![分特识区鉴])别(?!的)|"
    r"\b(?:do not|don['’]t|never|not)\b",
    re.I,
)
_AFTER_NAME = re.compile(r"^[\s，,：:]*(?:请)?(?:先|暂时|现在)?\s*")
_CLAUSE = re.compile(r"[，,。.!！?？;；：:\n]")
_NAME_TAIL = re.compile(r"[a-zA-Z0-9_-]|\.(?=\w)|的|助理|助手|团队|小组")
_CONJUNCTIONS = {"和", "与", "及", "、", "&", "and"}


def _addressed(before: str, after: str, *, token_only: bool, in_list: bool) -> bool:
    """Check who is being addressed. No task verb or intent is inferred here."""
    if _NAME_TAIL.match(after):
        return False
    prefix = _CLAUSE.split(before)[-1]
    if _VETO.search(prefix) or _VETO.match(_AFTER_NAME.sub("", after)):
        return False
    if prefix.endswith(("@", "＠")):
        return (
            in_list
            or len(prefix) == 1
            or prefix[-2].isspace()
            or bool(_ADDRESS.search(prefix[:-1]))
        )
    if token_only:
        return False
    return (
        in_list
        or bool(_ADDRESS.search(prefix))
        or (not prefix.strip() and after.startswith(("，", ",", "：", ":")))
    )


def addressed_experts(source: AgentRow, roster: list[ExpertRef], text: str) -> list[ExpertRef]:
    """Always prefer the chat partner. Never choose a peer on the user's behalf."""
    own = [e for e in roster if e.agent_id == source.agent_id]
    if not can_join_bot_group(source) or declines_dispatch(text):
        return own
    user_text = _QUOTED.sub(" ", text)
    # The dashboard picker replaces spaces with hyphens. Preserve ambiguity
    # when the resulting token also names another expert.
    forms: dict[str, list[ExpertRef]] = {}
    for expert in roster:
        for name in {expert.name.strip(), "-".join(expert.name.split())}:
            if name:
                forms.setdefault(name, []).append(expert)
    if not forms:
        return own
    # Match the longest literal first. Only adjacent names may inherit the
    # same address, e.g. “请让甲和乙一起核对” vs “请让甲核对乙的材料”.
    names = "|".join(re.escape(name) for name in sorted(forms, key=len, reverse=True))
    eligible: set[str] = set()
    previous = None
    for hit in re.finditer(names, user_text):
        name = hit.group()
        refs = forms[name]
        if len(refs) != 1:
            continue
        [ref] = refs
        joiner = (
            user_text[previous : hit.start()].rstrip("@＠").strip().casefold()
            if previous is not None
            else ""
        )
        if _addressed(
            user_text[: hit.start()],
            user_text[hit.end() :],
            token_only=name != ref.name.strip(),
            in_list=joiner in _CONJUNCTIONS,
        ):
            eligible.add(ref.agent_id)
            previous = hit.end()
    return own + [e for e in roster if e.agent_id != source.agent_id and e.agent_id in eligible]


def check_recipients(
    db: DatabasePool,
    owner: int,
    tid: str,
    assignments: Iterable[tuple[str, str]],
    *,
    named_by_owner: str = "",
    original_request: str = "",
) -> None:
    """Validate each job before starting a batch and again inside its write transaction."""
    source = private_task_thread(db, owner, tid).agent_id
    if source == SettingsRepo(db).get(chief_key(owner)):
        return
    row = AgentRepo(db).get(source)
    if not row or not row.enabled or row.user_id != owner:
        raise ControlError("forbidden")
    roster = personal_experts(db, owner, bound=True, source_thread=tid)
    for text, recipient in assignments:
        approved = named_by_owner == recipient and can_join_bot_group(row)
        candidates = roster if approved else addressed_experts(row, roster, text)
        if original_request and not approved:
            # Changing the instructions on a signed card preserves an explicit
            # nomination, unless the edit addresses another expert or retracts it.
            peers = {r.agent_id for r in candidates if r.agent_id != source}
            if peers and recipient not in peers:
                raise ControlError("expert_unavailable")
            if not peers and recipient != source:
                previous = addressed_experts(row, roster, original_request)
                if not any(r.agent_id == recipient and r.name in text for r in previous):
                    candidates = previous
        if declines_dispatch(text) or not any(r.agent_id == recipient for r in candidates):
            raise ControlError("expert_unavailable")
