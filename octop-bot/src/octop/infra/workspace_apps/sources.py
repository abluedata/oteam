"""Bounded pulls from an administrator's fixed endpoint, also used by CronManager."""

from __future__ import annotations

import asyncio
import json
import time
from contextlib import suppress
from typing import TYPE_CHECKING

import httpx
from cryptography.fernet import InvalidToken

from octop.infra.crypto.fernet import decrypt_str
from octop.infra.db.repos.app_runtime import RuntimeScope
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.utils.ssrf_guard import safe_request
from octop.infra.utils.ulid import new_ulid
from octop.infra.workspace_apps.runtime import APP_SECRET_PURPOSE, AppCapabilities
from octop.infra.workspace_apps.runtime_models import MAX_ROWS, RecordData, record_json
from octop.infra.workspace_apps.service import WorkspaceApps

if TYPE_CHECKING:
    from octop.infra.cron.manager import CronManager
    from octop.infra.server import OctopServer


def now_ts() -> int:
    return int(time.time())


def _source(services: SharedServices, scope: RuntimeScope) -> tuple[str, str]:
    row = services.app_runtime_repo.access(scope.app_id)
    if not row or row["revision"] != scope.policy_revision:
        raise OctopError.localized(ErrorCode.WORKSPACE_APP_CHANGED)
    token = (
        decrypt_str(services.secret_repo, APP_SECRET_PURPOSE, row["credential"].encode("ascii"))
        if row["credential"]
        else ""
    )
    return row["endpoint"], token


def _records(content: bytes, token: str) -> list[tuple[str, str]]:
    items = json.loads(content)
    if not isinstance(items, list) or len(items) > MAX_ROWS:
        raise ValueError("invalid response")
    records = []
    for item in items:
        data = RecordData(data=item).data
        raw = record_json(data)
        if token and json.dumps(token)[1:-1] in raw:
            raise ValueError("unsafe response")
        records.append((new_ulid().lower(), raw))
    return records


async def _sync(services: SharedServices, scope: RuntimeScope, *, scheduled: bool) -> None:
    loop = asyncio.get_running_loop()
    repo = services.app_runtime_repo
    started = now_ts()
    if not await loop.run_in_executor(
        None, lambda: repo.claim_sync(scope, started, scheduled=scheduled)
    ):
        raise OctopError.localized(ErrorCode.WORKSPACE_APP_CHANGED)
    try:
        endpoint, token = await loop.run_in_executor(None, _source, services, scope)
        headers = {"Accept": "application/json"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        async with asyncio.timeout(15):
            response = await safe_request(
                "GET", endpoint, headers=headers, timeout=10, max_bytes=1024 * 1024
            )
        if not response.is_success:
            raise ValueError("source failed")
        rows = await loop.run_in_executor(None, _records, response.content, token)
    except (
        ValueError,
        InvalidToken,
        httpx.HTTPError,
        TimeoutError,
        RecursionError,
        OSError,
    ) as exc:
        await loop.run_in_executor(None, repo.finish_sync, scope, started, None)
        raise OctopError.localized(ErrorCode.WORKSPACE_APP_SOURCE) from exc
    if not await loop.run_in_executor(None, repo.finish_sync, scope, started, rows):
        raise OctopError.localized(ErrorCode.WORKSPACE_APP_CHANGED)


async def sync_manual(apps: WorkspaceApps, user: User, app_id: str, version: int) -> None:
    if not user.is_admin or not version:
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    grant = await asyncio.get_running_loop().run_in_executor(
        None, AppCapabilities(apps).grant, user, app_id, version
    )
    await _sync(apps.services, grant.scope, scheduled=False)


async def sync_due(services: SharedServices) -> None:
    due = await asyncio.get_running_loop().run_in_executor(
        None, services.app_runtime_repo.due, now_ts()
    )
    limit = asyncio.Semaphore(4)

    async def pull(scope: RuntimeScope) -> None:
        async with limit:
            with suppress(OctopError):
                await _sync(services, scope, scheduled=True)

    await asyncio.gather(*(pull(scope) for scope in due))


def install_app_sync(cron: CronManager, server: OctopServer) -> None:
    async def tick() -> None:
        if server.services:
            await sync_due(server.services)

    cron.schedule_system_job("workspace-app-sync", trigger="cron:* * * * *", func=tick)
