"""Bind a private revision to the turn the user saw, never to a later prompt."""

from __future__ import annotations

from typing import TYPE_CHECKING

from octop.infra.gateway.steer import SteerAdmitOk
from octop.infra.gateway.steer.types import preview_text

if TYPE_CHECKING:
    from .expert_sessions import ExpertSessions
    from .parallel_messages import ParallelRequest


async def guide_draft(
    sessions: ExpertSessions, owner: int, request: ParallelRequest, expected: str
) -> bool:
    gateway = sessions.gateway
    tid = request.source_id
    state = gateway.steer.get_state(tid)
    if (
        not expected
        or not state
        or state.user_id != owner
        or state.turn_id != expected
        or state.continuation_meta.get("octop_bot_browser") is not True
        or not gateway.ws_hub.is_turn_active(tid)
    ):
        return False
    # Server-generated intent, original text. Never inject model-generated
    # instructions or change the running turn's permissions or model.
    result = gateway.steer.admit(
        tid,
        text=request.text,
        client_pending_id=request.message_id,
        expected_turn_id=expected,
        delivery="steer",
        revise=True,
    )
    if not isinstance(result, SteerAdmitOk):
        return False
    if result.emit_queued:
        await gateway.ws_hub.push_to_thread(
            tid,
            {
                "type": "steer.queued",
                "seq": result.seq,
                "client_pending_id": result.client_pending_id,
                "pending_id": result.pending_id,
                "turn_id": result.turn_id,
                "queue_length": result.queue_length,
                "preview": preview_text(request.text),
            },
        )
    return True
