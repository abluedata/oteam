"""Owner-scoped expert identities for private assignments."""

from __future__ import annotations

from collections.abc import Callable
from typing import TYPE_CHECKING

from pydantic import BaseModel, ConfigDict, Field

from octop.infra.agents.bot_workspace import can_join_bot_group, chief_key
from octop.infra.agents.settings.acp import ACPSettingsStore
from octop.infra.agents.settings.execution_engine import get_execution_engine
from octop.infra.agents.settings.execution_engine_catalog import SUPPORTED_EXTERNAL_AGENTS
from octop.infra.agents.settings.profile import parse_config_json
from octop.infra.bot_groups.ai_team_domain.common import DEFAULT_PIPELINE_ROLES
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.agents import AgentRepo, AgentRow
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.db.repos.threads import ThreadRepo, ThreadRow
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.personal_threads import personal_binding
from octop.infra.gateway.threads import ThreadRegistry
from octop.infra.run_control import ControlError

from .personal_routing import External, TaskOptions, external_allowed

if TYPE_CHECKING:
    from .goals import Goal

_PRESETS = frozenset(r["agent_id"] for r in DEFAULT_PIPELINE_ROLES)


def private_task_thread(
    db: DatabasePool, owner: int, thread_id: str, *, chief_only: bool = False
) -> ThreadRow:
    """Only an owned direct chat can originate work, never an expert's task session."""
    thread = ThreadRepo(db).get(thread_id)
    if (
        thread is None
        or thread.user_id != owner
        or thread.contributed
        or thread.channel_type != ThreadRegistry.CHANNEL_DASHBOARD
    ):
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    settings = SettingsRepo(db)
    chief = settings.get(chief_key(owner))
    if thread.agent_id == chief:
        return thread
    if chief_only or not chief or not is_expert_chat(db, owner, thread):
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    return thread


def is_expert_chat(db: DatabasePool, owner: int, thread: ThreadRow) -> bool:
    """Check both the fixed direct slot and its live binding without creating a session."""
    agent = thread.agent_id
    key = ThreadRegistry.dashboard_key(agent_id=agent, user_id=owner)
    if thread.session_key != key:
        return False
    binding = personal_binding(db, agent, owner, key)
    return bool(binding and binding["enabled"] and binding["thread_id"] == thread.thread_id)


class ExpertRef(BaseModel):
    """Stable slot in a private plan. Never persist role instructions in the plan."""

    model_config = ConfigDict(frozen=True)
    agent_id: str
    name: str
    runner: External | None = Field(default=None, exclude_if=lambda v: v is None)
    description: str = Field(default="", exclude=True)
    # Only for otherwise unlisted experts working for their owner in this exact DM.
    own_thread: str = Field(default="", exclude_if=lambda v: not v)


def expert_by_id_or_name(key: str, roster: list[ExpertRef]) -> ExpertRef:
    """Prefer a stable ID. Legacy names must resolve exactly once in the eligible roster."""
    matches = [ref for ref in roster if ref.agent_id == key]
    if not matches:
        matches = [ref for ref in roster if ref.name == key]
    if not key.strip() or len(matches) != 1:
        raise ControlError("expert_unavailable")
    return matches[0]


def resolve_experts(options: TaskOptions, roster: list[ExpertRef]) -> list[ExpertRef]:
    """Resolve the submitted target independently of the user's wording or materials."""
    if options.assistant:
        # Reject conflicting new requests here. Old stored plans may contain both fields.
        if options.collaboration == "team" or options.external or options.assistant_ids:
            raise ControlError("expert_unavailable")
        return [expert_by_id_or_name(options.assistant, roster)]
    if options.assistant_ids:
        by_id = {ref.agent_id: ref for ref in roster}
        if any(key not in by_id for key in options.assistant_ids):
            raise ControlError("expert_unavailable")
        return [by_id[key] for key in options.assistant_ids]
    if options.external:
        return []
    if options.collaboration == "team":
        if len(roster) == 1:
            raise ControlError("expert_unavailable")
        return roster
    # Older manual requests without a target prefer a local expert, in roster order.
    return [next((ref for ref in roster if not ref.runner), roster[0])] if roster else []


def chief_runner(db: DatabasePool) -> External | None:
    engine = get_execution_engine(SettingsRepo(db))
    return next(
        (r for r in SUPPORTED_EXTERNAL_AGENTS if engine.is_external and engine.runner == r), None
    )


def text_runners(db: DatabasePool, owner: int) -> set[External]:
    """Only use the built-in text adapters with the owner's normal host account."""
    store = ACPSettingsStore(settings_repo=SettingsRepo(db), agents_repo=AgentRepo(db))
    enabled = store.enabled_builtin_runners(owner)
    return {runner for runner in SUPPORTED_EXTERNAL_AGENTS if runner in enabled}


def _eligible(row: AgentRow, owner: int, chief: str, *, own_slot: bool = False) -> bool:
    return (
        row.user_id == owner
        and bool(row.enabled)
        and row.last_state == "running"
        and not row.agent_id.startswith("bridge:")
        and row.agent_id != chief
        and row.kind in {"expert", "managed"}
        and (own_slot or (row.agent_id not in _PRESETS and can_join_bot_group(row)))
    )


def live_expert(lookup: Callable[[str], object], agent_id: str) -> bool:
    """Confirm the current runtime has a handle. A persisted running flag can be stale."""
    try:
        return lookup(agent_id) is not None
    except OctopError as exc:
        if exc.code not in {
            ErrorCode.AGENT_NOT_FOUND,
            ErrorCode.AGENT_NOT_RUNNING,
            ErrorCode.AGENT_FAILED,
        }:
            raise
        return False


def personal_experts(
    db: DatabasePool,
    owner: int,
    *,
    bound: bool = False,
    default_runner: External | None = None,
    source_thread: str = "",
) -> list[ExpertRef]:
    chief = SettingsRepo(db).get(chief_key(owner))
    if not chief:
        return []
    allowed = text_runners(db, owner) if bound and external_allowed(db) else set()
    result: list[ExpertRef] = []
    # A private or shared contact may run a separate text job for its own
    # owner. It never becomes available to another chat, team or workspace.
    origin = (
        private_task_thread(db, owner, source_thread).agent_id if bound and source_thread else ""
    )
    for row in AgentRepo(db).list_by_user(owner, include_disabled=False):
        own_slot = not _eligible(row, owner, chief)
        if own_slot and (row.agent_id != origin or not _eligible(row, owner, chief, own_slot=True)):
            continue
        configured = parse_config_json(row.config_json).get("managed_runner")
        runner: External | None
        if row.kind == "managed":
            if not isinstance(configured, str) or configured not in allowed:
                continue
            runner = configured
        elif configured:
            continue
        else:
            runner = default_runner
        result.append(
            ExpertRef(
                agent_id=row.agent_id,
                name=row.name,
                runner=runner,
                description=row.description or "",
                own_thread=source_thread if own_slot else "",
            )
        )
        if own_slot:
            return [result[-1]]
    return result


def _assigned_rows(db: DatabasePool, owner: int, refs: list[ExpertRef]) -> list[AgentRow]:
    repo = AgentRepo(db)
    chief = SettingsRepo(db).get(chief_key(owner))
    external = any(ref.runner for ref in refs)
    if external and not external_allowed(db):
        raise ControlError("external_forbidden")
    available = {row.agent_id: row for row in repo.list_by_user(owner)} if len(refs) > 1 else {}
    allowed: set[External] | None = None
    default = chief_runner(db) if external else None
    result: list[AgentRow] = []
    for ref in refs:
        row = available.get(ref.agent_id) if len(refs) > 1 else repo.get(ref.agent_id)
        if row and row.user_id == owner and row.enabled and row.last_state != "running":
            raise ControlError("expert_not_running")
        if ref.own_thread and (
            len(refs) != 1
            or private_task_thread(db, owner, ref.own_thread).agent_id != ref.agent_id
        ):
            raise ControlError("expert_unavailable")
        if not row or not chief or not _eligible(row, owner, chief, own_slot=bool(ref.own_thread)):
            raise ControlError("expert_unavailable")
        configured = parse_config_json(row.config_json).get("managed_runner")
        if row.kind == "managed":
            if allowed is None:
                allowed = text_runners(db, owner)
            if not ref.runner or configured != ref.runner or ref.runner not in allowed:
                raise ControlError("expert_unavailable")
        elif configured or (ref.runner and ref.runner != default):
            raise ControlError("expert_unavailable")
        result.append(row)
    return result


def assigned_expert(db: DatabasePool, owner: int, ref: ExpertRef) -> AgentRow:
    return _assigned_rows(db, owner, [ref])[0]


def verify_bound_runner(db: DatabasePool, goal: Goal, agent: str, runner: str) -> None:
    """Recheck the destination after adapter startup, immediately before sending text."""
    ref = next((r for r in goal.plan.experts if r.agent_id == agent), None)
    if ref and ref.runner:
        assigned_expert(db, goal.owner_id, ref)
        if runner != ref.runner:
            raise ControlError("expert_unavailable")
    elif not ref and goal.plan.chief_runner:
        if runner != goal.plan.chief_runner or chief_runner(db) != runner:
            raise ControlError("external_forbidden")


def planner_roster(
    db: DatabasePool, owner: int, refs: list[ExpertRef]
) -> list[dict[str, int | str]]:
    """The planner may select a slot, never an arbitrary agent ID or tool."""
    return [
        {"expert": i, "name": row.name, "description": (row.description or "")[:240]}
        for i, row in enumerate(_assigned_rows(db, owner, refs), 1)
    ]
