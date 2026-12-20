"""Self-update API for Oteam releases."""

from __future__ import annotations

import asyncio
import logging
import os
import sys
import time
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Body, Depends, HTTPException, Query, Request
from packaging.version import InvalidVersion, Version
from pydantic import BaseModel, Field

from octop.api.deps import current_user, get_server, require_any_permission, require_permission
from octop.api.routers.update_store import (
    UpgradeTaskStatus,
    cache_status,
    create_task,
    get_cached_status,
    get_task,
    update_task,
)
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.server import OctopServer
from octop.infra.setup.self_update import (
    PROJECT_RELEASES_URL,
    ProjectRelease,
    fetch_project_releases,
    get_editable_path,
    get_local_version,
    green_packages_dir,
    is_newer,
    run_upgrade,
    validate_upgrade_target,
)
from octop.infra.setup.service import (
    ServiceRuntime,
    build_runtime,
    detect_service_mode,
    is_service_installed,
    restart_service,
)
from octop.infra.utils.desktop_shell import desktop_shell_enabled
from octop.infra.utils.locale import DEFAULT_LOCALE, resolve_locale, resolve_request_locale

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/update", tags=["update"])

_STABLE_ONLY_KEY = "update.stable_only"
_CACHE_INTERNAL = frozenset({"latest_any", "latest_stable", "notes"})

_SHELL_UPDATE_FORBIDDEN = "updates are managed by the desktop shell"
_bg_update_task: asyncio.Task[dict[str, Any]] | None = None


class UpdateSettingsBody(BaseModel):
    stable_only: bool = Field(..., description="When true, automatic checks ignore pre-releases")


class UpgradeBody(BaseModel):
    version: str | None = Field(
        default=None,
        description="Pin a newer release. Same/older versions are rejected before installation. "
        "Defaults to the channel latest (stable when stable_only).",
    )


def _read_stable_only(server: Any | None) -> bool:
    """Missing key defaults to true (only remind about stables)."""
    if server is None:
        return True
    raw = server.services.settings_repo.get(_STABLE_ONLY_KEY)
    if raw is None or not str(raw).strip():
        return True
    return str(raw).strip().lower() in {"1", "true", "yes", "on"}


def _public_status(payload: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in payload.items() if key not in _CACHE_INTERNAL}


def _present_status(
    cached: dict[str, Any],
    *,
    stable_only: bool,
    include_prerelease: bool,
) -> dict[str, Any]:
    current = str(cached.get("current_version") or get_local_version())
    latest_any = cached.get("latest_any")
    latest_stable = cached.get("latest_stable")
    latest = latest_any if include_prerelease else latest_stable
    has_update = bool(latest and is_newer(latest, current))
    notes = cached.get("notes", {})
    return {
        "current_version": current,
        "latest_version": latest,
        "latest_any": latest_any,
        "latest_stable": latest_stable,
        "notes": notes,
        "has_update": has_update,
        "is_editable": get_editable_path() is not None,
        "service_mode": detect_service_mode(),
        "desktop": _is_desktop_process(),
        "error": cached.get("error"),
        "error_code": cached.get("error_code") if cached.get("error") else None,
        "source": cached.get("source"),
        "last_check_time": cached.get("last_check_time")
        or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "release_notes": notes.get(latest) if has_update else None,
        "stable_only": stable_only,
        "latest_is_prerelease": bool(latest and latest != latest_stable),
    }


def _auto_status(cached: dict[str, Any], *, stable_only: bool) -> dict[str, Any]:
    return _public_status(
        _present_status(cached, stable_only=stable_only, include_prerelease=not stable_only)
    )


def _build_status(
    *,
    stable_only: bool = True,
    include_prerelease: bool = False,
) -> dict[str, Any]:
    releases = fetch_project_releases()
    candidates = releases or []
    latest_stable = next(
        (release.version for release in candidates if not release.prerelease), None
    )
    payload = _present_status(
        {
            "current_version": get_local_version(),
            "latest_any": candidates[0].version if candidates else None,
            "latest_stable": latest_stable,
            "notes": {release.version: release.notes for release in candidates},
            "error": "Could not reach Oteam Releases" if releases is None else None,
            "error_code": "release_source_unreachable" if releases is None else None,
            "source": PROJECT_RELEASES_URL if releases is not None else None,
        },
        stable_only=stable_only,
        include_prerelease=include_prerelease,
    )
    cache_status(payload)
    return _public_status(payload)


@router.get("/status")
async def update_status(
    _: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    """Return the last result, checking Oteam Releases when the cache expires."""
    global _bg_update_task
    if desktop_shell_enabled():
        return _desktop_shell_status()
    stable_only = _read_stable_only(server)
    cached = get_cached_status()
    if cached is not None:
        return await asyncio.to_thread(_auto_status, cached, stable_only=stable_only)
    if not os.environ.get("PYTEST_CURRENT_TEST"):
        if _bg_update_task is None or _bg_update_task.done():
            _bg_update_task = asyncio.create_task(
                asyncio.to_thread(
                    _build_status,
                    stable_only=stable_only,
                    include_prerelease=not stable_only,
                )
            )
        return _auto_status({"current_version": get_local_version()}, stable_only=stable_only)
    return await asyncio.to_thread(
        _build_status,
        stable_only=stable_only,
        include_prerelease=not stable_only,
    )


@router.post("/check")
async def check_for_updates(
    _: Any = Depends(require_permission("update")),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    _reject_shell_updates()
    return await asyncio.to_thread(
        _build_status,
        stable_only=_read_stable_only(server),
        include_prerelease=True,
    )


@router.patch("/settings")
async def update_settings(
    body: UpdateSettingsBody,
    server: Any = Depends(get_server),
    _: Any = Depends(require_permission("update")),
) -> dict[str, Any]:
    """Persist whether automatic checks should ignore pre-release versions."""
    _reject_shell_updates()
    server.services.settings_repo.set(_STABLE_ONLY_KEY, "true" if body.stable_only else "false")
    cached = get_cached_status()
    if cached is None:
        return await asyncio.to_thread(
            _build_status,
            stable_only=body.stable_only,
            include_prerelease=not body.stable_only,
        )
    remapped = await asyncio.to_thread(
        _present_status,
        cached,
        stable_only=body.stable_only,
        include_prerelease=not body.stable_only,
    )
    cache_status(remapped)
    return _public_status(remapped)


async def _upgrade_worker(
    task_id: str,
    release: ProjectRelease,
    *,
    locale: str = DEFAULT_LOCALE,
) -> None:
    await update_task(task_id, stage="downloading", percent=20)
    upgrade_task = asyncio.create_task(
        asyncio.to_thread(
            run_upgrade,
            release,
            locale=locale,
        )
    )
    percent = 20
    try:
        while True:
            try:
                result = await asyncio.wait_for(
                    asyncio.shield(upgrade_task),
                    timeout=5,
                )
                break
            except TimeoutError:
                percent = min(percent + 5, 85)
                await update_task(task_id, stage="installing", percent=percent)
    except Exception as exc:
        logger.exception("upgrade task %s failed unexpectedly", task_id)
        await update_task(
            task_id,
            status=UpgradeTaskStatus.ERROR,
            stage="error",
            percent=None,
            success=False,
            error=str(exc) or type(exc).__name__,
        )
        return
    if not result.success:
        await update_task(
            task_id,
            status=UpgradeTaskStatus.ERROR,
            stage="error",
            percent=None,
            success=False,
            error=result.error or "upgrade failed",
        )
        return
    await update_task(
        task_id,
        status=UpgradeTaskStatus.COMPLETE,
        stage="complete",
        percent=100,
        new_version=result.installed_version or release.version,
        success=True,
        error=None,
    )


@router.post("/upgrade", summary="Upgrade Oteam")
async def trigger_upgrade(
    request: Request,
    body: UpgradeBody = Body(default_factory=UpgradeBody),
    server: Any = Depends(get_server),
    _: Any = Depends(require_permission("update")),
) -> dict[str, Any]:
    _reject_shell_updates()
    if get_editable_path() is not None:
        raise OctopError(
            ErrorCode.FORBIDDEN,
            "editable installs must be upgraded manually (git pull / uv sync)",
        )
    stable_only = _read_stable_only(server)
    current = await asyncio.to_thread(get_local_version)
    requested = (body.version or "").strip()
    if requested:
        try:
            requested = str(Version(requested))
        except InvalidVersion as exc:
            raise HTTPException(400, "Invalid Oteam release version") from exc
        validate_upgrade_target(requested, current)
    releases = await asyncio.to_thread(fetch_project_releases)
    if releases is None:
        raise HTTPException(503, "Could not reach Oteam Releases")
    if requested:
        target = next((release for release in releases if release.version == requested), None)
    else:
        target = next(
            (release for release in releases if not stable_only or not release.prerelease), None
        )
    if target is None:
        raise HTTPException(404, "No matching Oteam release package")
    validate_upgrade_target(target.version, current)
    task = await create_task()
    asyncio.create_task(
        _upgrade_worker(
            task.task_id,
            target,
            locale=resolve_locale(
                user_locale=getattr(_, "locale", None),
                explicit=resolve_request_locale(request),
            ),
        )
    )
    return {"task_id": task.task_id, "status": "started"}


@router.get("/progress")
async def upgrade_progress(
    task_id: str = Query(...),
    _: Any = Depends(require_permission("update")),
) -> dict[str, Any]:
    task = await get_task(task_id)
    if task is None:
        raise OctopError(ErrorCode.NOT_FOUND, "upgrade task not found")
    return {
        "task_id": task.task_id,
        "status": task.status.value,
        "stage": task.stage,
        "percent": task.percent,
        "new_version": task.new_version,
        "success": task.success,
        "error": task.error,
    }


def _is_desktop_process() -> bool:
    if green_packages_dir() is not None:
        return True
    raw = (os.environ.get("OCTOP_DESKTOP") or "").strip().lower()
    return raw in {"1", "true", "yes", "on"}


def _reject_shell_updates() -> None:
    """Reject self-update requests when the Electron shell owns this process."""
    if desktop_shell_enabled():
        raise OctopError(ErrorCode.FORBIDDEN, _SHELL_UPDATE_FORBIDDEN)


def _desktop_shell_status() -> dict[str, Any]:
    """Status payload for a process whose updates are managed by the desktop shell."""
    return {
        "current_version": get_local_version(),
        "latest_version": None,
        "latest_any": None,
        "latest_stable": None,
        "has_update": False,
        "is_editable": get_editable_path() is not None,
        "service_mode": detect_service_mode(),
        "desktop": True,
        "updates_managed_by_shell": True,
        "error": None,
        "error_code": None,
        "source": None,
        "last_check_time": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "release_notes": None,
        "stable_only": True,
        "latest_is_prerelease": False,
    }


def _restart_desktop_process(server: OctopServer) -> None:
    time.sleep(0.4)

    # Flush SQLite WAL before replacing the process image, otherwise uncheckpointed
    # writes (common in WAL mode) are lost when the connection FD is closed by execv.
    if server.services is not None and getattr(server.services.db, "dialect", None) == "sqlite":
        try:
            with server.services.db.connect() as conn:
                conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            server.services.db.close()
        except Exception:
            logger.exception("failed to checkpoint/close database before desktop restart")

    argv = list(getattr(sys, "orig_argv", None) or [sys.executable, *sys.argv])
    os.execv(argv[0], argv)


def _restart_service_task(runtime: ServiceRuntime) -> None:
    try:
        restart_service(runtime)
    except Exception:
        logger.exception("background service restart failed")


@router.post("/restart")
async def restart_service_endpoint(
    background_tasks: BackgroundTasks,
    server: OctopServer = Depends(get_server),
    _: Any = Depends(require_any_permission("update", "app_config")),
) -> dict[str, Any]:
    if desktop_shell_enabled():
        raise OctopError(ErrorCode.FORBIDDEN, _SHELL_UPDATE_FORBIDDEN)
    if _is_desktop_process():
        background_tasks.add_task(_restart_desktop_process, server)
        return {"status": "restarting", "service_mode": "desktop"}
    mode = detect_service_mode()
    if mode is None:
        raise OctopError(
            ErrorCode.FORBIDDEN,
            "service restart is only available when OCTOP_SERVICE_MODE is set",
        )
    try:
        runtime = build_runtime(mode=mode)
        if not is_service_installed(
            runtime.mode,
            scope=runtime.scope,
            run_as_user=runtime.run_as_user,
        ):
            raise RuntimeError(
                f"octop system service is not installed (expected unit for mode={runtime.mode})"
            )
    except RuntimeError as exc:
        raise OctopError(ErrorCode.INTERNAL_ERROR, str(exc)) from exc
    except Exception as exc:
        raise OctopError(ErrorCode.INTERNAL_ERROR, str(exc)) from exc
    background_tasks.add_task(_restart_service_task, runtime)
    return {"status": "restarting", "service_mode": mode}
