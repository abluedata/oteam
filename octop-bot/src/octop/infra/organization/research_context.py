"""Bind a public lookup to a personal request. Only the target leaves OTeam."""

from __future__ import annotations

import asyncio
import json

from octop.infra.db.pool import DatabasePool
from octop.infra.run_control import ControlError

from . import public_research
from .goals import Goal, Goals
from .personal_experts import assigned_expert, private_chief_thread

# OTeam's documented public upstream is a known destination even when the
# user refers to it by the product name alone. Never derive an arbitrary
# destination from a model-generated question, a document or an expert reply.
_UPSTREAM = "TencentCloud/Octop"
_DELIMITERS = " \n\r\t<>[](){}。，、；：！？“”‘’（）【】`'\""


def _literal(target: str, text: str) -> bool:
    start = 0
    while (pos := text.find(target, start)) >= 0:
        start = pos + len(target)
        if (not pos or text[pos - 1] in _DELIMITERS or not text[pos - 1].isascii()) and (
            start == len(text) or text[start] in _DELIMITERS or text[start:] in (".", ",")
        ):
            return True
    return False


def authorize_sources(targets: list[str], text: str, materials: str) -> list[str]:
    if len(targets) > 3 or len(set(targets)) != len(targets):
        raise ControlError("invalid_public_source")
    sources = []
    for target in targets:
        if not public_research.validate_research_target(target):
            raise ControlError("invalid_public_source")
        if target.casefold() == _UPSTREAM.casefold():
            target = _UPSTREAM
        else:
            candidates = [target]
            if not target.startswith("https://"):
                candidates.append("https://github.com/" + target)
            if not any(_literal(c, source) for c in candidates for source in (text, materials)):
                raise ControlError("invalid_public_source")
        if target in sources:
            raise ControlError("invalid_public_source")
        sources.append(target)
    return sources


def _targets(db: DatabasePool, goal: Goal) -> list[str]:
    goals = Goals(db)
    if not goals.allows(goal.owner_id, goal.group_id, "execute"):
        raise ControlError("forbidden")
    saved = goals.read(goal.owner_id, goal.group_id)
    plan = saved.plan
    if (
        saved.owner_id != goal.owner_id
        or saved.revoked
        or not plan.personal_chat
        or plan.strategy != "single"
        or len(plan.experts) != 1
        or plan.experts != goal.plan.experts
        or not plan.execution
        or plan.execution != goal.plan.execution
        or plan.execution.assistant != plan.experts[0].agent_id
    ):
        raise ControlError("forbidden")
    with db.connect() as conn:
        link = conn.execute(
            """SELECT source_id,agent_id,created_by,source_kind,source_message_id
               FROM organization_message_links WHERE group_id=? ORDER BY id LIMIT 1""",
            (goal.group_id,),
        ).fetchone()
    if (
        not link
        or link["source_kind"] != "chat_thread"
        or link["created_by"] != goal.owner_id
        or not link["source_message_id"]
        or private_chief_thread(db, goal.owner_id, link["source_id"]).agent_id != link["agent_id"]
    ):
        raise ControlError("forbidden")
    assigned_expert(db, goal.owner_id, plan.experts[0])
    return plan.execution.public_sources


async def public_evidence(db: DatabasePool, goal: Goal) -> str:
    """Collect evidence separately from user material, without ambient credentials."""

    async def read(target: str) -> dict[str, str]:
        if target.startswith("https://"):
            data = await public_research.public_research(url=target)
        else:
            data = await public_research.public_research(repository=target)
        return {"target": target, **data}

    public_sources = await asyncio.to_thread(_targets, db, goal)
    results = await asyncio.gather(*(read(target) for target in public_sources))
    return json.dumps(results, ensure_ascii=False)
