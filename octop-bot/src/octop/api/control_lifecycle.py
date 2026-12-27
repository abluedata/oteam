"""Keep exactly one dispatcher per active control plane, including first-run setup."""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from octop.infra.organization.expert_sessions import ExpertSessions
from octop.infra.organization.message_links import MessageLinks
from octop.infra.remote_access import cloud
from octop.infra.remote_access.adapter import ControlAdapter
from octop.infra.remote_access.devices import DeviceAccess


def bind(app: FastAPI) -> None:
    server = app.state.octop_server
    db = getattr(server.services, "db", None)
    gateway = getattr(getattr(server, "app_runtime", None), "gateway", None)
    registry = getattr(getattr(server, "app_runtime", None), "agent_registry", None)
    config = getattr(server.services, "config", None)
    app.state.remote_runs = (
        ControlAdapter(
            db,
            gateway,
            timezone=getattr(config, "default_timezone", "UTC"),
            sessions=ExpertSessions(gateway, registry) if gateway and registry else None,
        )
        if db is not None
        else None
    )
    app.state.phone_host = (
        cloud.DesktopLink(server.paths.root, DeviceAccess(db), app.state.remote_runs)
        if db is not None and hasattr(server, "paths")
        else None
    )
    if registry is not None and app.state.remote_runs is not None:
        registry.personal_tasks = MessageLinks(app.state.remote_runs)


async def start(app: FastAPI) -> None:
    runs = app.state.remote_runs
    if isinstance(runs, ControlAdapter):
        await runs.org.startup()
        if app.state.phone_host:
            try:
                await app.state.phone_host.enable(restore=True)
            except (OSError, ValueError, KeyError):
                logging.getLogger(__name__).warning("Phone host could not be restored")


async def stop(app: FastAPI) -> None:
    phone = getattr(app.state, "phone_host", None)
    if phone is not None:
        await phone.stop()
    runs = app.state.remote_runs
    if isinstance(runs, ControlAdapter):
        if runs.org.sessions:
            await runs.org.sessions.parallel_chat.shutdown()
        await runs.org.shutdown()


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    app.state.control_live = True
    try:
        await start(app)
        yield
    finally:
        app.state.control_live = False
        await stop(app)
