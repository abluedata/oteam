"""Validate explicit private tool arguments without classifying the user's words."""

from __future__ import annotations

from typing import Any, Literal

from octop.i18n import tr
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.run_control import ControlError

from .goals import module_allowed
from .personal_actions import action_key, reject_target, unstarted_reference
from .personal_addressees import check_recipients
from .personal_experts import expert_by_id_or_name, personal_experts, private_task_thread
from .personal_routing import MAX_PRIVATE_TEXT, TaskOptions


def validate_turn(db: DatabasePool, owner: int, tid: str, turn: dict[str, Any]) -> None:
    mid, text = turn.get("message_id"), turn.get("text")
    if (
        not tid
        or not isinstance(mid, str)
        or not 0 < len(mid.strip()) <= 256
        or not isinstance(text, str)
        or not text.strip()
        or len(text) > MAX_PRIVATE_TEXT
    ):
        raise ControlError("requires_private_text_turn")
    chief = private_task_thread(db, owner, tid)
    if not module_allowed(db, owner) or any(
        turn.get(k, v) != v
        for k, v in (("owner_id", owner), ("thread_id", tid), ("chief_id", chief.agent_id))
    ):
        raise ControlError("forbidden")
    if turn.get("can_dispatch", True) is not True:
        raise ControlError("dispatch_disabled")
    if SettingsRepo(db).get(action_key(owner, tid, mid)) == "expert_unavailable":
        raise ControlError("expert_unavailable")


def selected_options(
    db: DatabasePool,
    owner: int,
    tid: str,
    turn: dict[str, Any],
    assistant: str,
    assistant_ids: list[str] | None,
    collaboration: Literal["single", "team"],
    workspace: bool,
) -> TaskOptions:
    ids = assistant_ids or []
    if collaboration == "team":
        if assistant or not 2 <= len(ids) <= 5 or len(set(ids)) != len(ids):
            raise ControlError("requires_distinct_experts")
    elif ids or not assistant:
        raise ControlError("assistant_required")
    roster = personal_experts(db, owner, bound=not workspace, source_thread=tid)
    try:
        if assistant:
            if turn.get("version") == 2:
                if assistant not in turn["assistant_ids"]:
                    matches = [
                        key
                        for key, name in turn.get("assistant_names", {}).items()
                        if name == assistant
                    ]
                    if (
                        len(matches) != 1
                        or expert_by_id_or_name(assistant, roster).agent_id != matches[0]
                    ):
                        raise ControlError("expert_unavailable")
                    assistant = matches[0]
            else:
                assistant = expert_by_id_or_name(assistant, roster).agent_id
        selected = set(ids or [assistant])
        if not selected <= {r.agent_id for r in roster} or (
            turn.get("version") == 2 and not selected <= set(turn["assistant_ids"])
        ):
            raise ControlError("expert_unavailable")
    except ControlError:
        reject_target(db, owner, tid, turn["message_id"])
        raise
    return TaskOptions(assistant=assistant, assistant_ids=ids, collaboration=collaboration)


def distinct_jobs(
    text: str, assignments: list[str] | None, *, paired: bool = False
) -> tuple[str, ...]:
    """Only split an explicitly delimited list if it preserves every substantive character."""
    if assignments is None:
        return (text,)
    parts = tuple(s.strip() for s in assignments)
    if not 2 <= len(parts) <= 5 or len(set(parts)) != len(parts):
        raise ControlError("requires_distinct_requests")
    if any(not part or part not in text for part in parts):
        raise ControlError("requires_verbatim_requests")
    original = tuple(line for line in text.splitlines() if line.strip())
    if tuple(line.strip() for line in original) == parts:
        return original
    if not paired:
        raise ControlError("requires_intact_text")
    # In a prose list only the separators can be discarded. The surrounding
    # instructions (budget, access limits, etc.) belong to every recipient.
    separators = " \t\r\n,，;；。.!！?？、"
    start = text.index(parts[0])
    end = start
    for part in parts:
        pos = text.find(part, end)
        if pos < 0 or text[end:pos].strip(separators) or text.count(part) != 1:
            raise ControlError("requires_intact_text")
        end = pos + len(part)
    # The final item may include its period. Keep shared limits separate
    # from the previous item's text (especially a trailing number).
    suffix = text[end:]
    return tuple(
        text[:start]
        + part
        + ("\n" if suffix and suffix[0] not in separators and part[-1] not in separators else "")
        + suffix
        for part in parts
    )


class UnresolvedAssignments(ControlError):
    """Only the one-based positions are needed for a targeted clarification."""

    def __init__(self, code: str, positions: list[int]):
        super().__init__(code)
        self.positions = positions


def _prior_assignments(
    db: DatabasePool,
    owner: int,
    tid: str,
    mid: str,
    materials: str,
    assignments: list[str],
) -> tuple[str, ...]:
    """Split one validated, not-yet-dispatched user reference. Keep its source metadata."""
    text = unstarted_reference(db, owner, tid, mid, materials)
    metadata = materials.removesuffix(text)
    pieces = distinct_jobs(text, assignments, paired=True)
    return tuple(metadata + piece for piece in pieces)


def independent_options(
    db: DatabasePool,
    owner: int,
    tid: str,
    turn: dict[str, Any],
    assistant: str,
    assistant_ids: list[str] | None,
    assignments: list[str],
    materials: str,
    locale: str,
) -> tuple[tuple[str, ...], list[TaskOptions], tuple[str, ...]]:
    """Validate all bindings before any job is started. Names never grant dispatch."""
    if assistant_ids is not None and (assistant or len(assistant_ids) != len(assignments)):
        raise ControlError("assignment_target_mismatch")
    excerpts: tuple[str, ...] = ()
    try:
        parts = distinct_jobs(turn["text"], assignments, paired=bool(assistant_ids))
    except ControlError as exc:
        if not materials or not assistant_ids or exc.code != "requires_verbatim_requests":
            raise
        excerpts = _prior_assignments(db, owner, tid, turn["message_id"], materials, assignments)
        # The current turn is the instruction. Prior words are reference data
        # and must not become a fresh command or a change of authorization.
        parts = tuple(
            tr("octop_bot.referenced_job", locale, index=i, request=turn["text"])
            for i in range(1, len(excerpts) + 1)
        )
        if any(len(part) > MAX_PRIVATE_TEXT for part in parts):
            raise ControlError("context_budget") from exc
    keys = assistant_ids or [assistant] * len(parts)
    runs = []
    missing: list[int] = []
    reason = "assistant_required"
    for position, key in enumerate(keys, start=1):
        try:
            runs.append(selected_options(db, owner, tid, turn, key, None, "single", False))
        except ControlError as exc:
            if exc.code not in {"assistant_required", "expert_unavailable"}:
                raise
            if exc.code == "expert_unavailable":
                reason = exc.code
            missing.append(position)
    if missing:
        raise UnresolvedAssignments(reason, missing)
    if not excerpts:
        check_recipients(db, owner, tid, zip(parts, (r.assistant for r in runs), strict=True))
    # A conflicting name may be a mention, not an addressee. Never silently
    # redirect a named job or broadcast another person's instructions.
    roster = personal_experts(db, owner, bound=True, source_thread=tid)
    mentions = [
        {ref.agent_id for ref in roster if ref.name and ref.name in part} for part in assignments
    ]
    if excerpts or len(set.union(*mentions)) > 1:
        revised = {
            ref.agent_id for ref in roster if excerpts and ref.name and ref.name in turn["text"]
        }
        # A replacement for an unknown recipient does not also supersede
        # a different, unambiguously named expert in another job.
        replacements = {
            choice.assistant
            for names, choice in zip(mentions, runs, strict=True)
            if not names and excerpts
        }
        mismatch = [
            i
            for i, (names, choice) in enumerate(zip(mentions, runs, strict=True), start=1)
            if (len(names) == 1 or excerpts)
            and choice.assistant not in names
            and (choice.assistant not in revised or (names and choice.assistant in replacements))
        ]
        if mismatch:
            raise UnresolvedAssignments("assignment_target_mismatch", mismatch)
    return parts, runs, excerpts
