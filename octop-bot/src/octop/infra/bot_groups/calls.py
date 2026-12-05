"""Which group turn a member is running, so its group tools act on that turn only.

The room scheduler registers a context for the member's room thread before it streams
the member's turn and removes it afterwards. Group tools look it up by the thread id the
harness passes in ``configurable``; the model cannot name another group or turn.
"""

from __future__ import annotations

import hashlib
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field

# A hand-off may be at most this many levels below a turn the owner or the program started.
MAX_DEPTH = 2
# Unsettled hand-offs across one group's running turns.
MAX_OPEN_CALLS = 8
SETTLED = frozenset({"done", "failed", "stopped"})


@dataclass(frozen=True)
class RoomTurnContext:
    group_id: str
    request_id: str
    token: str
    owner_id: int
    agent_id: str
    admin_id: str
    turn_key: str
    depth: int
    # The hand-off this turn works on (its own or the one its collected batch belongs to).
    serving_call_id: str | None
    names: dict[str, str] = field(default_factory=dict)
    may_delegate: bool = True
    # The Goal task this member reviews in this turn (group_review may record a verdict).
    goal_review_task: str | None = None

    @property
    def batch_id(self) -> str:
        """Hand-offs made in one member turn form one batch, collected together."""
        return batch_id(self.request_id, self.turn_key)


def batch_id(request_id: str, turn_key: str) -> str:
    return hashlib.sha256(f"{request_id}\n{turn_key}".encode()).hexdigest()[:16]


_ACTIVE: dict[str, RoomTurnContext] = {}


@contextmanager
def active_turn(thread_id: str, context: RoomTurnContext) -> Iterator[None]:
    _ACTIVE[thread_id] = context
    try:
        yield
    finally:
        if _ACTIVE.get(thread_id) is context:
            del _ACTIVE[thread_id]


def current_turn(thread_id: str) -> RoomTurnContext | None:
    return _ACTIVE.get(thread_id) if thread_id else None


def running_threads(group_id: str) -> list[tuple[str, str]]:
    """``(agent_id, thread_id)`` of members streaming a turn in ``group_id`` now."""
    return [(ctx.agent_id, thread) for thread, ctx in _ACTIVE.items() if ctx.group_id == group_id]


def waits_on(calls: list[dict[str, object]], waiter: str, target: str) -> bool:
    """Whether ``waiter`` waits, directly or through others, on ``target``'s open work.

    A member waits on another while a hand-off from the first to the second is unsettled.
    """
    edges: dict[str, set[str]] = {}
    for call in calls:
        if call["status"] not in SETTLED and call["from_agent"]:
            edges.setdefault(str(call["from_agent"]), set()).add(str(call["to_agent"]))
    seen: set[str] = set()
    pending = [waiter]
    while pending:
        node = pending.pop()
        if node == target:
            return True
        if node in seen:
            continue
        seen.add(node)
        pending.extend(edges.get(node, ()))
    return False
