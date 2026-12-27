"""Global execution engine & local external-agent product endpoints."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from octop.api.deps import (
    current_user,
    get_server,
    require_admin,
    require_any_permission,
)
from octop.infra.agents.settings.execution_engine import (
    SUPPORTED_EXTERNAL_AGENTS,
    external_agent_label,
    external_agent_policy_allowed,
    get_execution_engine,
    is_multi_user_external_agents_allowed,
    is_multi_user_server,
    is_supported_external_agent,
    load_external_agent_catalog,
    probe_external_agent,
    quick_external_agent_snapshot,
    regular_model_available,
    save_external_agent_catalog,
    set_external_execution_engine,
    set_model_execution_engine,
    set_multi_user_external_agents_allowed,
)
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.permissions import user_has_permission
from octop.infra.utils.locale import resolve_request_locale

router = APIRouter()


class SetExecutionEngineBody(BaseModel):
    kind: Literal["model", "external_agent"]
    runner: str = Field(default="", description="External agent id: codex, antigravity or pi.")
    provider_name: str = Field(default="", description="Optional standard model provider.")
    model: str | None = Field(
        default=None,
        description="Optional standard or external model id. Empty string resets to tool default.",
    )
    thought_level: str | None = Field(
        default=None,
        description="Optional external agent thought level (e.g. low, medium, high, xhigh).",
    )
    verify_account: bool = Field(
        default=True,
        description="When true, run live account probe before activating an external agent.",
    )


class ExternalAgentPolicyBody(BaseModel):
    allow_multi_user: bool


def _can_manage_external_agents(user: Any) -> bool:
    return bool(
        getattr(user, "is_admin", False)
        or user_has_permission(user, "providers")
        or user_has_permission(user, "ollama_models")
    )


def _engine_payload(server: Any, *, user: Any, locale: str) -> dict[str, Any]:
    services = server.services
    engine = get_execution_engine(services.settings_repo)
    multi_user = is_multi_user_server(services.user_repo)
    multi_user_allowed = is_multi_user_external_agents_allowed(services.settings_repo)
    policy_allowed = external_agent_policy_allowed(services.settings_repo, services.user_repo)
    has_regular = regular_model_available(services.provider_repo)
    agents: list[dict[str, Any]] = []
    for runner in SUPPORTED_EXTERNAL_AGENTS:
        snap = dict(quick_external_agent_snapshot(runner, locale=locale))
        persisted = load_external_agent_catalog(services.settings_repo, runner)
        if not snap.get("available_models") and persisted["available_models"]:
            snap["available_models"] = persisted["available_models"]
        if not snap.get("model_options"):
            if persisted["model_options"]:
                snap["model_options"] = persisted["model_options"]
            elif snap.get("available_models"):
                snap["model_options"] = [
                    {"id": str(m), "name": str(m)} for m in snap["available_models"]
                ]
        if not snap.get("thought_level_options") and persisted["thought_level_options"]:
            snap["thought_level_options"] = persisted["thought_level_options"]
        if not snap.get("default_model") and persisted["default_model"]:
            snap["default_model"] = persisted["default_model"]
        if not snap.get("default_thought_level") and persisted["default_thought_level"]:
            snap["default_thought_level"] = persisted["default_thought_level"]
        agents.append(snap)
    active_agent = (
        next((item for item in agents if item["runner"] == engine.runner), None)
        if engine.is_external
        else None
    )
    active_ready = (
        bool(
            policy_allowed
            and active_agent is not None
            and active_agent.get("status") in {"ready", "installed"}
        )
        if engine.is_external
        else has_regular
    )
    return {
        "engine": engine.to_dict(),
        "label": (
            external_agent_label(engine.runner)
            if engine.is_external
            else (
                f"{engine.provider_name}/{engine.model}"
                if engine.provider_name and engine.model
                else ""
            )
        ),
        "ready": active_ready,
        "regular_model_available": has_regular,
        "background_assist_mode": "regular_model" if has_regular else "degraded",
        "multi_user_server": multi_user,
        "multi_user_allowed": multi_user_allowed,
        "policy_allowed": policy_allowed,
        "can_manage": _can_manage_external_agents(user),
        "is_admin": bool(getattr(user, "is_admin", False)),
        "external_agents": agents,
    }


@router.get("/execution-engine", summary="Get active global execution engine and external agents")
async def get_global_execution_engine(
    request: Request,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    """Return active global execution engine, readiness, background-assist mode, and catalog."""
    locale = resolve_request_locale(request)
    return _engine_payload(server, user=user, locale=locale)


@router.post(
    "/execution-engine/external-agents/{runner}/probe",
    summary="Probe a local external agent (binary, protocol, and sign-in status)",
)
async def probe_global_external_agent(
    runner: str,
    request: Request,
    _: Any = Depends(require_any_permission("providers", "ollama_models")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    """Run 4-level readiness check for a local external agent without changing the active engine."""
    if not is_supported_external_agent(runner):
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, f"unsupported external agent: {runner!r}")
    locale = resolve_request_locale(request)
    settings_repo = getattr(getattr(server, "services", None), "settings_repo", None)
    result = await probe_external_agent(runner, check_account=True, locale=locale)
    save_external_agent_catalog(settings_repo, runner, result.to_dict())
    return result.to_dict()


@router.put("/execution-engine", summary="Switch the global execution engine")
async def put_global_execution_engine(
    body: SetExecutionEngineBody,
    request: Request,
    user: Any = Depends(require_any_permission("providers", "ollama_models")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    """Atomically apply an external agent or switch back to standard chat models."""
    locale = resolve_request_locale(request)
    services = server.services
    previous_engine = get_execution_engine(services.settings_repo)
    needs_agent_reload = True
    if body.kind == "external_agent":
        runner = body.runner.strip()
        if not is_supported_external_agent(runner):
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, f"unsupported external agent: {runner!r}")
        if is_multi_user_server(services.user_repo):
            if not getattr(user, "is_admin", False):
                raise OctopError(
                    ErrorCode.EXTERNAL_AGENT_POLICY_BLOCKED,
                    "Only administrators can activate local external agents on a multi-user server.",
                )
            if not is_multi_user_external_agents_allowed(services.settings_repo):
                raise OctopError(
                    ErrorCode.EXTERNAL_AGENT_POLICY_BLOCKED,
                    "Multi-user server external agent takeover is disabled until explicitly allowed.",
                )
        same_runner_tune = (
            previous_engine.is_external
            and previous_engine.runner == runner
            and not body.verify_account
        )
        if not same_runner_tune:
            probe = await probe_external_agent(
                runner,
                check_account=body.verify_account,
                locale=locale,
            )
            save_external_agent_catalog(services.settings_repo, runner, probe.to_dict())
            if probe.status == "auth_required":
                raise OctopError(
                    ErrorCode.EXTERNAL_AGENT_AUTH_REQUIRED,
                    probe.summary,
                    details={"probe": probe.to_dict()},
                )
            if not probe.is_ready:
                raise OctopError(
                    ErrorCode.EXTERNAL_AGENT_UNAVAILABLE,
                    probe.summary,
                    details={"probe": probe.to_dict()},
                )
        else:
            # Updating model/thought_level on the already active external runner applies
            # dynamically on the next turn without tearing down active ACP sessions.
            needs_agent_reload = False
        updated = set_external_execution_engine(
            services.settings_repo,
            runner,
            model=body.model,
            thought_level=body.thought_level,
            activated_by=getattr(user, "id", None),
        )
    else:
        updated = set_model_execution_engine(
            services.settings_repo,
            provider_name=body.provider_name,
            model=body.model or "",
            activated_by=getattr(user, "id", None),
        )

    if (
        needs_agent_reload
        and updated.revision != previous_engine.revision
        and server.app_runtime is not None
    ):
        handler = getattr(server.app_runtime.agent_registry, "on_execution_engine_changed", None)
        if callable(handler):
            await handler()
        else:
            await server.app_runtime.agent_registry.on_provider_changed(active_model_changed=True)

    return _engine_payload(server, user=user, locale=locale)


@router.put(
    "/execution-engine/policy",
    summary="Toggle multi-user server permission for global external agents (admin only)",
)
async def put_external_agent_policy(
    body: ExternalAgentPolicyBody,
    request: Request,
    user: Any = Depends(require_admin()),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    """Explicitly allow or block global external agents on a multi-user server."""
    locale = resolve_request_locale(request)
    set_multi_user_external_agents_allowed(server.services.settings_repo, body.allow_multi_user)
    if server.app_runtime is not None:
        handler = getattr(server.app_runtime.agent_registry, "on_execution_engine_changed", None)
        if callable(handler):
            await handler()
    return _engine_payload(server, user=user, locale=locale)
