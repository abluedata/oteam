"""Deliverable versioning, collaboration Q&A, citations, conflicts, and human requests."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends

from octop.api.deps import get_server, require_any_permission, require_permission
from octop.api.routers.ai_team.deps import require_perm_key
from octop.api.routers.ai_team.schemas import (
    ApproverInput,
    AttachCitationInput,
    CollaboratorInput,
    ConflictDecisionInput,
    DeliverableApproveInput,
    DeliverableCreateInput,
    DeliverableRejectInput,
    HumanReplyInput,
    HumanRequestInput,
    TaskMessageInput,
    TaskQuestionInput,
)
from octop.infra.bot_groups.ai_team_domain import (
    approve_deliverable_version_async,
    ask_task_question_async,
    attach_citation_to_group,
    create_deliverable_version,
    create_human_request,
    get_citation_provenance,
    manage_task_collaborator,
    post_task_message_async,
    reject_deliverable_version_async,
    reply_human_request_async,
    resolve_task_conflict_async,
    set_task_approver,
)
from octop.infra.users.identity import User

router = APIRouter(tags=["ai-team-deliverables-qa"])


@router.get(
    "/citations/{msg_pk}/context",
    summary="Read citation provenance context for the 520px drawer",
    operation_id="ai_team_citation_context",
)
def citation_context(
    msg_pk: int,
    user: User = Depends(require_any_permission("octop_bot", "octop_bot_exp")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return get_citation_provenance(
        server.services.db,
        caller_user_id=user.id,
        msg_pk=msg_pk,
    )


@router.post(
    "/groups/{group_id}/messages",
    summary="Post a human message into a task collaboration stream",
    operation_id="ai_team_send_task_message",
)
async def send_task_message(
    group_id: str,
    body: TaskMessageInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await post_task_message_async(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        text=body.text,
        mode=body.mode,
        version=body.version,
        attachment_name=body.attachment_name,
        attachment_content=body.attachment_content,
        runtime=getattr(server, "app_runtime", None),
        caller_user=user,
    )


@router.post(
    "/groups/{group_id}/ask",
    summary="Ask a read-only question about a task's report without rewriting it",
    operation_id="ai_team_ask_task_question",
)
async def ask_task_question(
    group_id: str,
    body: TaskQuestionInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await ask_task_question_async(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        text=body.text,
        version=body.version,
        attachment_name=body.attachment_name,
        attachment_content=body.attachment_content,
        runtime=getattr(server, "app_runtime", None),
        caller_user=user,
    )


@router.post(
    "/groups/{group_id}/citations",
    summary="Attach a same-team public message as a task citation",
    operation_id="ai_team_attach_citation",
)
def attach_citation(
    group_id: str,
    body: AttachCitationInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return attach_citation_to_group(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        msg_pk=body.msg_pk,
    )


@router.post(
    "/groups/{group_id}/deliverables",
    summary="Create a new deliverable version (invalidates old approvals)",
    operation_id="ai_team_create_deliverable",
)
def create_deliverable(
    group_id: str,
    body: DeliverableCreateInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return create_deliverable_version(
        server.services.db,
        group_id=group_id,
        title=body.title,
        content_md=body.content_md,
        page_summary=body.page_summary,
        input_doc_name=body.input_doc_name,
        caller_user_id=user.id,
    )


@router.post(
    "/groups/{group_id}/deliverables/{version}/approve",
    summary="Human-only approval of a specific deliverable version",
    operation_id="ai_team_approve_deliverable",
)
async def approve_deliverable(
    group_id: str,
    version: int,
    body: DeliverableApproveInput | None = None,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await approve_deliverable_version_async(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        version=version,
        confirmed_high_risk=bool(body and body.confirmed_high_risk),
    )


@router.post(
    "/groups/{group_id}/deliverables/{version}/reject",
    summary="Submit deliverable feedback and schedule revision",
    operation_id="ai_team_reject_deliverable",
)
async def reject_deliverable(
    group_id: str,
    version: int,
    body: DeliverableRejectInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await reject_deliverable_version_async(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        version=version,
        comment=body.comment,
        runtime=getattr(server, "app_runtime", None),
        caller_user=user,
    )


@router.post(
    "/tasks/{group_id}/collaborators",
    summary="Add, remove, or confirm a task collaborator",
    operation_id="ai_team_task_collaborator",
)
def task_collaborator(
    group_id: str,
    body: CollaboratorInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return manage_task_collaborator(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        action=body.action,
        user_id=body.user_id,
        focus=body.focus,
    )


@router.post(
    "/tasks/{group_id}/set-approver",
    summary="Transfer final human approval responsibility for a task",
    operation_id="ai_team_task_approver",
)
def task_approver(
    group_id: str,
    body: ApproverInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return set_task_approver(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        approver_user_id=body.approver_user_id,
    )


@router.post(
    "/tasks/{group_id}/conflict/resolve",
    summary="Resolve a multi-member opinion conflict and schedule revision",
    operation_id="ai_team_task_conflict_decision",
)
async def task_conflict_decision(
    group_id: str,
    body: ConflictDecisionInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return await resolve_task_conflict_async(
        server.services.db,
        caller_user_id=user.id,
        group_id=group_id,
        chosen_option=body.chosen_option,
        runtime=getattr(server, "app_runtime", None),
        caller_user=user,
    )


@router.post(
    "/human-requests",
    summary="Create a targeted human decision request for a team colleague",
    operation_id="ai_team_post_human_request",
)
def post_human_request(
    body: HumanRequestInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return create_human_request(
        server.services.db,
        caller_user_id=user.id,
        group_id=body.group_id,
        target_user_id=body.target_user_id,
        question=body.question,
        context=body.context,
        options=body.options,
    )


@router.post(
    "/human-requests/{request_id}/reply",
    summary="Reply to a pending colleague decision request",
    operation_id="ai_team_reply_human_request",
)
async def reply_human_request(
    request_id: str,
    body: HumanReplyInput,
    user: User = Depends(require_permission("octop_bot")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    if body.save_as_rule:
        require_perm_key(user, "octop_bot_exp")
    return await reply_human_request_async(
        server.services.db,
        caller_user_id=user.id,
        request_id=request_id,
        answer=body.answer,
        save_as_rule=body.save_as_rule,
        runtime=getattr(server, "app_runtime", None),
        caller_user=user,
    )


__all__ = [
    "approve_deliverable",
    "ask_task_question",
    "attach_citation",
    "citation_context",
    "create_deliverable",
    "post_human_request",
    "reject_deliverable",
    "reply_human_request",
    "router",
    "send_task_message",
    "task_approver",
    "task_collaborator",
    "task_conflict_decision",
]
