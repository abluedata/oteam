"""User-confirmed app questions use the caller's own expert in a fresh thread."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

from octop_gateway.models import ChannelSubject, InboundMessage, TextContent

from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.threads import ThreadRegistry
from octop.infra.gateway.ws import WS_CHANNEL_ID
from octop.infra.users.identity import User
from octop.infra.workspace_apps.runtime import AppCapabilities
from octop.infra.workspace_apps.runtime_models import AppAnswer, AppAsk, AppExpert
from octop.infra.workspace_apps.service import WorkspaceApps

if TYPE_CHECKING:
    from octop.infra.server import AppRuntime


def experts(apps: WorkspaceApps, user: User, app_id: str, version: int) -> list[AppExpert]:
    if not AppCapabilities(apps).grant(user, app_id, version).agent:
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    return [
        AppExpert(id=row.agent_id, name=row.name)
        for row in apps.services.agent_repo.list_by_user(user.id, include_disabled=False)
        if row.kind == "expert" and row.last_state == "running"
    ]


async def ask(
    apps: WorkspaceApps, runtime: AppRuntime | None, user: User, app_id: str, body: AppAsk
) -> AppAnswer:
    loop = asyncio.get_running_loop()
    allowed = await loop.run_in_executor(None, experts, apps, user, app_id, body.version)
    if not any(item.id == body.agent_id for item in allowed):
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    if not runtime:
        raise OctopError.localized(ErrorCode.AGENT_NOT_RUNNING)
    gateway = runtime.gateway
    channel = ThreadRegistry.CHANNEL_DASHBOARD
    key = ThreadRegistry.make_key(
        agent_id=body.agent_id,
        channel_type=channel,
        channel_subject_id=str(user.id),
        channel_chat_type=app_id,
    )
    thread_id = await loop.run_in_executor(
        None,
        lambda: gateway.thread_registry.create_thread(
            agent_id=body.agent_id,
            user_id=user.id,
            channel_type=channel,
            session_key=key,
        ),
    )
    inbound = InboundMessage(
        channel_id=WS_CHANNEL_ID,
        channel_type=channel,
        tenant_id=body.agent_id,
        channel_subject=ChannelSubject(subject_id=str(user.id)),
        channel_session_id=key,
        content=[TextContent(text=body.prompt)],
        metadata={"thread_id": thread_id, "session_key": key, "user_is_admin": user.is_admin},
    )
    parts = []
    size = 0
    try:
        async with asyncio.timeout(120):
            async for chunk in gateway.processor.iter_turn_chunks(inbound):
                if chunk.get("type") in ("error", "hitl_required"):
                    raise OctopError.localized(ErrorCode.WORKSPACE_APP_AGENT)
                if chunk.get("type") in ("token", "delta"):
                    text = str(chunk.get("content") or chunk.get("text") or "")
                    size += len(text)
                    if size > 65536:
                        raise OctopError.localized(ErrorCode.WORKSPACE_APP_LIMIT)
                    parts.append(text)
    except TimeoutError as exc:
        raise OctopError.localized(ErrorCode.WORKSPACE_APP_AGENT) from exc
    if (
        not "".join(parts).strip()
        or not (
            await loop.run_in_executor(
                None, AppCapabilities(apps).grant, user, app_id, body.version
            )
        ).agent
    ):
        raise OctopError.localized(ErrorCode.WORKSPACE_APP_AGENT)
    return AppAnswer(text="".join(parts))
