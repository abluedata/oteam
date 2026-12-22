"""Unified one-shot text assist (polish / generate) for dashboard UI."""

from __future__ import annotations

from typing import Any, cast

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from octop.api.common.agent import assert_agent_access
from octop.api.deps import current_user, get_server
from octop.infra.text_assist import AssistKind, require_host_models, run_text_assist
from octop.infra.utils.locale import resolve_request_locale

router = APIRouter()


class TextAssistBody(BaseModel):
    kind: AssistKind = Field(description="Assist scenario; selects the backend prompt.")
    text: str = Field(
        default="",
        description="Draft text. Required for chat kinds and optional for form kinds.",
    )
    context: dict[str, Any] = Field(
        default_factory=dict,
        description="Form kinds require `name`. chat.completion accepts recent dialogue in `recent`.",
    )
    locale: str | None = Field(
        default=None,
        description="Output locale (`zh` / `en`). Defaults to the request locale.",
    )
    default_model: str | None = Field(
        default=None,
        description="Model ref override. Omit or `auto` for automatic routing.",
    )
    allow_external: bool = Field(
        default=False,
        description="Allow an explicit chat prompt polish via the active isolated text runner.",
    )
    agent_id: str | None = Field(
        default=None,
        description="Optional agent scope for access checks (e.g. chat polish).",
    )


class TextAssistResponse(BaseModel):
    text: str


@router.post(
    "/text/assist",
    summary="Polish or generate short copy",
    response_model=TextAssistResponse,
)
async def text_assist(
    body: TextAssistBody,
    request: Request,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> TextAssistResponse:
    """One-shot LLM rewrite/generate for form fields and chat composer polish.

    Prompts live in backend i18n (`text_assist.kinds.*`). An explicit
    ``default_model`` is forwarded to harness; omit it or pass ``auto`` and
    harness selects the model. Does not touch thread history.
    ``chat.completion`` returns only an appendable suffix, or empty text if
    unavailable. It never starts an external agent.
    """
    agent_id = (body.agent_id or "").strip()
    if agent_id:
        assert_agent_access(server, agent_id, user)

    locale = (body.locale or "").strip() or resolve_request_locale(request)
    from octop.infra.agents.settings.execution_engine import (
        active_external_runner,
        regular_model_available,
    )
    from octop.infra.errors import ErrorCode, OctopError

    runner = active_external_runner(server.services.settings_repo, server.services.user_repo)
    if (runner or body.kind == "chat.completion") and not regular_model_available(
        server.services.provider_repo
    ):
        if body.kind == "chat.completion":
            return TextAssistResponse(text="")
        if body.allow_external and body.kind == "chat.prompt":
            from octop.infra.agents.settings.execution_engine_catalog import ExternalAgentId
            from octop.infra.text_assist import polish_external_prompt

            return TextAssistResponse(
                text=await polish_external_prompt(
                    server.services.db, cast(ExternalAgentId, runner), body.text, locale
                )
            )
        raise OctopError.localized(ErrorCode.TEXT_ASSIST_UNAVAILABLE_EXTERNAL_ONLY, locale=locale)

    text = await run_text_assist(
        models=require_host_models(server),
        kind=body.kind,
        text=body.text,
        context=body.context,
        locale=locale,
        default_model=body.default_model,
    )
    return TextAssistResponse(text=text)
