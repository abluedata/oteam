"""Keep exactly one dispatcher per active control plane, including first-run setup."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from octop.infra.remote_access.adapter import ControlAdapter


def bind(app: FastAPI) -> None:
    server = app.state.octop_server
    db = getattr(server.services, "db", None)
    gateway = getattr(getattr(server, "app_runtime", None), "gateway", None)
    config = getattr(server.services, "config", None)
    app.state.remote_runs = (
        ControlAdapter(db, gateway, timezone=getattr(config, "default_timezone", "UTC"))
        if db is not None
        else None
    )


async def start(app: FastAPI) -> None:
    runs = app.state.remote_runs
    if isinstance(runs, ControlAdapter):
        await runs.org.startup()


async def stop(app: FastAPI) -> None:
    runs = app.state.remote_runs
    if isinstance(runs, ControlAdapter):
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
