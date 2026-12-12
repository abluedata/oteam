"""Optional, read-only teaching session. Nothing is appended to the shared task."""

from __future__ import annotations

import asyncio
import json
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from octop.infra.run_control import ControlError

from .execution import Cancellation
from .goals import Goal
from .prototype import ContractBundle, bundle_for
from .routing import Node
from .runtime import Organization


class StudyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    mode: Literal["ask", "explain", "followup"]
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    question: str = Field(default="", max_length=4000)
    answer: str = Field(default="", max_length=4000)

    @model_validator(mode="after")
    def context_present(self) -> Self:
        if self.mode != "ask" and not self.question:
            raise ValueError("question required")
        return self


class StudyReply(BaseModel):
    sha256: str
    text: str


def _accepted(org: Organization, uid: int, gid: str, digest: str) -> tuple[Goal, ContractBundle]:
    goal = org.goals.read(uid, gid)
    if goal.owner_id != uid or goal.revoked or not goal.plan.intent.build_contract:
        raise ControlError("forbidden")
    snap = org.control.current(org.principal(uid), "team_task", gid)
    if not snap or snap.status != "completed":
        raise ControlError("blocked")
    bundle = bundle_for(snap)
    if bundle.sha256 != digest:
        raise ControlError("stale")
    return goal, bundle


async def study(org: Organization, uid: int, gid: str, body: StudyRequest) -> StudyReply:
    goal, bundle = await asyncio.to_thread(_accepted, org, uid, gid, body.sha256)
    node = Node(
        node_id="study", kind="Agent", agent=goal.plan.agents[0], action="study_" + body.mode
    )
    prompt = json.dumps(
        {"files": bundle.files, "question": body.question, "answer": body.answer},
        ensure_ascii=False,
    )
    cancel = Cancellation()
    try:
        async with asyncio.timeout(90):
            text = await org.executor(goal, node, prompt, lambda _: None, cancel)
    except (TimeoutError, asyncio.CancelledError) as exc:
        cancel.set()
        await asyncio.to_thread(cancel.abort)
        if isinstance(exc, asyncio.CancelledError):
            raise
        raise ControlError("model_timeout") from exc
    # Do not disclose a delayed answer after withdrawal of workspace access.
    await asyncio.to_thread(_accepted, org, uid, gid, body.sha256)
    return StudyReply(text=text, sha256=bundle.sha256)
