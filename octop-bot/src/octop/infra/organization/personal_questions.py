"""The single expert may yield a structured question instead of a deliverable."""

import json
import time

from octop.infra.run_control import Snapshot
from octop.infra.run_control.contracts import ExpertQuestion

from .goals import Goal
from .routing import Node


def expert_question(
    goal: Goal, snap: Snapshot, step_id: str, node: Node, body: str
) -> ExpertQuestion | None:
    if (
        not goal.plan.personal_chat
        or goal.plan.strategy != "single"
        or len(goal.plan.experts) != 1
        or goal.plan.active_workspace_grants
        or node.agent != goal.plan.experts[0].agent_id
        or not body.lstrip().startswith("{")
    ):
        return None
    try:
        data = json.loads(body)
    except ValueError:
        return None
    if not isinstance(data, dict) or set(data) != {"question"}:
        return None
    question = data["question"]
    if not isinstance(question, str) or not 0 < len(question.strip()) <= 2000:
        return None
    return ExpertQuestion(
        text=question,
        step_id=step_id,
        agent_id=node.agent,
        owner=goal.owner_id,
        generation=snap.generation,
        requirements_version=snap.requirements_version,
        expires_at=int(time.time()) + 86400,
    )
