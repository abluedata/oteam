"""Preflight project roles before committing a run. Global settings alone grant no access."""

from __future__ import annotations

import asyncio

from octop.infra.bot_groups.ai_team_domain.common import AiTeamInputError
from octop.infra.bot_groups.ai_team_domain.isolation import (
    resolve_active_team_id,
    resolve_pipeline_roles,
)
from octop.infra.bot_groups.ai_team_domain.pipeline_launch import preflight_roles_plan_async
from octop.infra.db.pool import DatabasePool
from octop.infra.run_control import ControlError

from .goals import NewGoal, module_allowed
from .routing import ProjectEngine, route
from .workspace_engine import check_external_engine


async def prepare_project_engine(
    db: DatabasePool, owner: int, request: NewGoal
) -> ProjectEngine | None:
    def replay() -> bool:
        if not module_allowed(db, owner):
            raise ControlError("forbidden")
        with db.connect() as conn:
            return (
                conn.execute(
                    "SELECT 1 FROM organization_goals WHERE owner_id=? AND command_id=?",
                    (owner, request.command_id),
                ).fetchone()
                is not None
            )

    # Intake still checks the caller, request digest and transaction receipt.
    if await asyncio.to_thread(replay):
        return None
    team = await asyncio.to_thread(resolve_active_team_id, db, owner, request.team_id)
    try:
        plan = route(
            request.intent,
            owner=owner,
            team=team,
            decider=request.decider_id,
            context_bytes=len((request.materials + request.criteria).encode()),
        )
    except ValueError as exc:
        raise ControlError("invalid") from exc
    roles = await asyncio.to_thread(resolve_pipeline_roles, db, owner, plan.agents, team_id=team)
    try:
        frozen = await preflight_roles_plan_async(
            db,
            roles=roles,
            team_id=team,
            owner_user_id=owner,
            skip_live_probe=True,
        )
    except AiTeamInputError as exc:
        raise ControlError(
            "external_forbidden" if request.intent.project_runner else "model_unavailable"
        ) from exc
    selected = request.intent.project_runner
    external = []
    for engine in frozen.engines_by_agent.values():
        if engine.kind == "external":
            if not selected or selected != engine.runner or engine.explicit_options:
                raise ControlError("uncontrolled_engine")
            external.append(engine.agent_id)
        elif not engine.provider_name or not engine.model:
            raise ControlError("model_unavailable")
    if not external:
        if selected:
            raise ControlError("workspace_engine_changed")
        return None
    if not selected:
        raise ControlError("uncontrolled_engine")
    checked = await check_external_engine(db, selected)
    return ProjectEngine(**checked.model_dump(), agents=tuple(external))
