"""Check the actual global model before accepting a private workspace job."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, cast

from octop.infra.agents.providers import probe
from octop.infra.agents.settings.execution_engine import get_execution_engine
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.run_control import ControlError
from octop.infra.run_control.contracts import ExecutionBinding

from .execution import Cancellation
from .personal_acp import run_external
from .personal_routing import External, WorkspaceEngine, external_allowed

if TYPE_CHECKING:
    from octop.infra.agents.manager import AgentManager
    from octop.infra.db.repos.providers import ProviderRow


async def check_external_engine(db: DatabasePool, runner: External) -> WorkspaceEngine:
    """Verify only the chosen runner, in an empty workspace without task content."""
    if not await asyncio.to_thread(external_allowed, db):
        raise ControlError("external_forbidden")
    engine = await asyncio.to_thread(get_execution_engine, SettingsRepo(db))
    if not engine.is_external or engine.runner != runner:
        raise ControlError("workspace_engine_changed")
    selection = WorkspaceEngine(runner=runner, revision=engine.revision, model=engine.model)
    observed: list[ExecutionBinding] = []
    signal = Cancellation(observed.append)
    signal.workspace_engine = selection
    try:
        async with asyncio.timeout(35):
            reply = await run_external(
                db,
                runner,
                "Reply with OK only. Do not use any tools.",
                False,
                "",
                signal,
            )
    except TimeoutError:
        raise ControlError("external_timeout") from None
    if not observed or reply.strip().rstrip(".。").casefold() != "ok":
        raise ControlError("model_unavailable")
    return selection.model_copy(update={"model": observed[0].model})


async def check_workspace_engine(
    db: DatabasePool, owner: int, registry: AgentManager
) -> WorkspaceEngine:
    engine = await asyncio.to_thread(get_execution_engine, SettingsRepo(db))
    if engine.is_external:
        return await check_external_engine(db, cast(External, engine.runner))

    def resolve() -> tuple[ProviderRow, str, str]:
        ref = (
            f"{engine.provider_name}/{engine.model}"
            if engine.provider_name and engine.model
            else registry.resolve_fallback_model_ref()
        )
        if (
            not ref
            or not registry.is_auto_route_model_available(ref)
            or not registry.model_ref_allowed_for_user(owner, ref)
        ):
            raise ControlError("model_unavailable")
        name, _, model = ref.partition("/")
        row = next((p for p in registry.providers.iter_usable_rows() if p.name == name), None)
        if not row:
            raise ControlError("model_unavailable")
        return row, model, ref

    row, model, ref = await asyncio.to_thread(resolve)
    result = await probe.probe_provider_row(row, model_id=model)
    if not result.get("ok"):
        raise ControlError("model_unavailable")
    return WorkspaceEngine(revision=engine.revision, model=ref)
