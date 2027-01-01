"""Team SOP templates and task-scoped execution, evidence and sign-off."""

from __future__ import annotations

import asyncio
from typing import Annotated, Any

from fastapi import APIRouter, Depends

from octop.api.deps import get_server, require_permission
from octop.api.routers.ai_team.deps import ANY_AI_TEAM_PERM
from octop.api.routers.ai_team.sop_schemas import (
    SopAiEditSuggestion,
    SopArtifact,
    SopCaptureInput,
    SopCreateInput,
    SopDecisionInput,
    SopDeleteResult,
    SopEnabledInput,
    SopExecuteInput,
    SopExpertInput,
    SopOverrideInput,
    SopReworkInput,
    SopSignoffInput,
    SopSuggestInput,
    SopTemplate,
    SopTemplateList,
    SopUpdateInput,
    SopValidateInput,
    SopValidationResult,
    TaskSopRun,
)
from octop.infra.bot_groups import ai_team_domain as domain
from octop.infra.bot_groups.ai_team_domain.sop_dispatch import dispatch_sop_async
from octop.infra.bot_groups.ai_team_domain.sop_store import sop_conflict
from octop.infra.db.pool import DatabasePool
from octop.infra.server import OctopServer
from octop.infra.users.identity import User

router = APIRouter(tags=["ai-team-sop"])


def _database(server: OctopServer = Depends(get_server)) -> DatabasePool:
    assert server.services is not None
    return server.services.db


Database = Annotated[DatabasePool, Depends(_database)]
Server = Annotated[OctopServer, Depends(get_server)]
TemplateUser = Annotated[User, Depends(ANY_AI_TEAM_PERM)]
TaskUser = Annotated[User, Depends(require_permission("octop_bot"))]


@router.get(
    "/sops",
    summary="List SOP templates for the current team",
    operation_id="ai_team_sop_list_templates",
    response_model=SopTemplateList,
    response_model_exclude_unset=True,
)
def list_templates(
    user: TemplateUser, db: Database, team_id: str | None = None, include_disabled: bool = True
) -> dict[str, Any]:
    items = domain.list_sop_templates(
        db, user.id, team_id=team_id, include_disabled=include_disabled
    )
    return {"items": items}


@router.post(
    "/sops",
    summary="Create an SOP draft and optionally publish it",
    operation_id="ai_team_sop_create_template",
    response_model=SopTemplate,
    response_model_exclude_unset=True,
)
def create_template(body: SopCreateInput, user: TemplateUser, db: Database) -> dict[str, Any]:
    return domain.create_sop_template(db, user.id, **body.model_dump())


@router.post(
    "/sops/validate",
    summary="Validate an SOP graph and its nested templates",
    operation_id="ai_team_sop_validate",
    response_model=SopValidationResult,
    response_model_exclude_unset=True,
)
def validate(body: SopValidateInput, user: TemplateUser, db: Database) -> dict[str, Any]:
    return domain.validate_sop_template(db, user.id, **body.model_dump())


@router.post(
    "/sops/from-task",
    summary="Save a signed-off task as an SOP draft",
    operation_id="ai_team_sop_capture",
    response_model=SopTemplate,
    response_model_exclude_unset=True,
)
def capture(body: SopCaptureInput, user: TaskUser, db: Database) -> dict[str, Any]:
    return domain.capture_sop_from_task(db, user.id, **body.model_dump())


@router.get(
    "/sops/{sop_id}",
    summary="Get an SOP draft and its published versions",
    operation_id="ai_team_sop_get_template",
    response_model=SopTemplate,
    response_model_exclude_unset=True,
)
def get_template(
    sop_id: str, user: TemplateUser, db: Database, team_id: str | None = None
) -> dict[str, Any]:
    return domain.get_sop_template(db, user.id, sop_id, team_id=team_id)


@router.put(
    "/sops/{sop_id}",
    summary="Update an SOP draft at the expected revision",
    operation_id="ai_team_sop_update_draft",
    response_model=SopTemplate,
    response_model_exclude_unset=True,
)
def update_draft(
    sop_id: str, body: SopUpdateInput, user: TemplateUser, db: Database
) -> dict[str, Any]:
    return domain.update_sop_draft(db, user.id, sop_id, **body.model_dump())


@router.post(
    "/sops/{sop_id}/publish",
    summary="Publish an immutable SOP version",
    operation_id="ai_team_sop_publish",
    response_model=SopTemplate,
    response_model_exclude_unset=True,
)
def publish(
    sop_id: str,
    user: TemplateUser,
    db: Database,
    team_id: str | None = None,
    expected_draft_revision: int | None = None,
) -> dict[str, Any]:
    return domain.publish_sop_template(
        db, user.id, sop_id, team_id=team_id, expected_draft_revision=expected_draft_revision
    )


@router.patch(
    "/sops/{sop_id}",
    summary="Enable or disable an SOP template",
    operation_id="ai_team_sop_set_enabled",
    response_model=SopTemplate,
    response_model_exclude_unset=True,
)
def set_enabled(
    sop_id: str, body: SopEnabledInput, user: TemplateUser, db: Database
) -> dict[str, Any]:
    return domain.set_sop_template_enabled(db, user.id, sop_id, **body.model_dump())


@router.delete(
    "/sops/{sop_id}",
    summary="Delete an SOP template while retaining existing task runs",
    operation_id="ai_team_sop_delete_template",
    response_model=SopDeleteResult,
)
def delete_template(
    sop_id: str, user: TemplateUser, db: Database, team_id: str | None = None
) -> dict[str, Any]:
    return domain.delete_sop_template(db, user.id, sop_id, team_id=team_id)


@router.post(
    "/sops/{sop_id}/suggest",
    summary="Preview incremental edits to an SOP draft",
    operation_id="ai_team_sop_suggest",
    response_model=SopAiEditSuggestion,
    response_model_exclude_unset=True,
)
def suggest(sop_id: str, body: SopSuggestInput, user: TemplateUser, db: Database) -> dict[str, Any]:
    return domain.suggest_sop_canvas_edit(db, user.id, sop_id, **body.model_dump())


@router.get(
    "/tasks/{group_id}/sop",
    summary="Get the task's SOP run, if one is attached",
    operation_id="ai_team_sop_get_run",
    response_model=TaskSopRun | None,
    response_model_exclude_unset=True,
)
def get_run(
    group_id: str, user: TaskUser, db: Database, team_id: str | None = None
) -> dict[str, Any] | None:
    return domain.get_task_sop_run(db, user.id, group_id, team_id=team_id)


@router.post(
    "/tasks/{group_id}/sop/nodes/{node_id}/execute",
    summary="Execute a ready SOP node and record its receipt",
    operation_id="ai_team_sop_execute",
    response_model=TaskSopRun,
    response_model_exclude_unset=True,
)
async def execute(
    group_id: str, node_id: str, body: SopExecuteInput, user: TaskUser, db: Database, server: Server
) -> dict[str, Any]:
    runtime = getattr(server, "app_runtime", None)
    snapshot = await domain.execute_sop_node(
        db, user.id, group_id, node_id, runtime=runtime, caller_user=user, **body.model_dump()
    )
    return await dispatch_sop_async(db, user.id, snapshot, runtime=runtime, caller_user=user)


@router.post(
    "/tasks/{group_id}/sop/nodes/{node_id}/rework",
    summary="Follow a rework edge and optionally recheck the result",
    operation_id="ai_team_sop_rework",
    response_model=TaskSopRun,
    response_model_exclude_unset=True,
)
async def rework(
    group_id: str, node_id: str, body: SopReworkInput, user: TaskUser, db: Database, server: Server
) -> dict[str, Any]:
    runtime = getattr(server, "app_runtime", None)
    snapshot = await domain.trigger_sop_rework(
        db, user.id, group_id, node_id, runtime=runtime, caller_user=user, **body.model_dump()
    )
    if not body.auto_recheck:
        return snapshot
    return await dispatch_sop_async(db, user.id, snapshot, runtime=runtime, caller_user=user)


@router.post(
    "/tasks/{group_id}/sop/nodes/{node_id}/rerun",
    summary="Rerun an SOP node and invalidate downstream results",
    operation_id="ai_team_sop_rerun",
    response_model=TaskSopRun,
    response_model_exclude_unset=True,
)
async def rerun(
    group_id: str, node_id: str, body: SopExecuteInput, user: TaskUser, db: Database, server: Server
) -> dict[str, Any]:
    runtime = getattr(server, "app_runtime", None)
    snapshot = await domain.rerun_sop_from_node(
        db, user.id, group_id, node_id, runtime=runtime, caller_user=user, **body.model_dump()
    )
    return await dispatch_sop_async(db, user.id, snapshot, runtime=runtime, caller_user=user)


@router.post(
    "/tasks/{group_id}/sop/nodes/{node_id}/decision",
    summary="Submit a decision at a human review node",
    operation_id="ai_team_sop_decision",
    response_model=TaskSopRun,
    response_model_exclude_unset=True,
)
async def decision(
    group_id: str,
    node_id: str,
    body: SopDecisionInput,
    user: TaskUser,
    db: Database,
    server: Server,
) -> dict[str, Any]:
    runtime = getattr(server, "app_runtime", None)
    snapshot = await asyncio.to_thread(
        domain.submit_sop_human_decision, db, user.id, group_id, node_id, **body.model_dump()
    )
    return await dispatch_sop_async(db, user.id, snapshot, runtime=runtime, caller_user=user)


@router.post(
    "/tasks/{group_id}/sop/nodes/{node_id}/override",
    summary="Record a task owner's exception for a failed node",
    operation_id="ai_team_sop_override",
    response_model=TaskSopRun,
    response_model_exclude_unset=True,
)
async def override(
    group_id: str,
    node_id: str,
    body: SopOverrideInput,
    user: TaskUser,
    db: Database,
    server: Server,
) -> dict[str, Any]:
    runtime = getattr(server, "app_runtime", None)
    snapshot = await asyncio.to_thread(
        domain.override_sop_node, db, user.id, group_id, node_id, **body.model_dump()
    )
    return await dispatch_sop_async(db, user.id, snapshot, runtime=runtime, caller_user=user)


@router.post(
    "/tasks/{group_id}/sop/nodes/{node_id}/expert",
    summary="Assign an expert to an agent node for this run",
    operation_id="ai_team_sop_assign_expert",
    response_model=TaskSopRun,
    response_model_exclude_unset=True,
)
def assign_expert(
    group_id: str, node_id: str, body: SopExpertInput, user: TaskUser, db: Database
) -> dict[str, Any]:
    return domain.assign_sop_node_expert(db, user.id, group_id, node_id, **body.model_dump())


@router.post(
    "/tasks/{group_id}/sop/signoff",
    summary="Sign off an SOP run as the task approver",
    operation_id="ai_team_sop_signoff",
    response_model=TaskSopRun,
    response_model_exclude_unset=True,
)
async def signoff(
    group_id: str,
    user: TaskUser,
    db: Database,
    params: Annotated[SopSignoffInput, Depends()],
    body: SopSignoffInput | None = None,
) -> dict[str, Any]:
    options = params.model_dump(exclude_defaults=True)
    if body:
        for field, value in body.model_dump(exclude_unset=True).items():
            if field in options and options[field] != value:
                raise sop_conflict("签收参数不一致，请刷新后重试")
            options[field] = value
    snapshot = await asyncio.to_thread(
        domain.signoff_task_sop_run, db, user.id, group_id, **options
    )
    return await dispatch_sop_async(db, user.id, snapshot, runtime=None, caller_user=user)


@router.get(
    "/tasks/{group_id}/sop/artifacts/{artifact_id}",
    summary="Read a preview artifact from the task's SOP run",
    operation_id="ai_team_sop_get_artifact",
    response_model=SopArtifact,
    response_model_exclude_unset=True,
)
def get_artifact(
    group_id: str, artifact_id: str, user: TaskUser, db: Database, team_id: str | None = None
) -> dict[str, Any]:
    return domain.get_sop_artifact(db, user.id, group_id, artifact_id, team_id=team_id)
