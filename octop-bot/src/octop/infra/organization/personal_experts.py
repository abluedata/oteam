"""Owner-scoped expert identities for private assignments."""

from __future__ import annotations

import re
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
from octop.infra.gateway.threads import ThreadRegistry
from octop.infra.run_control import ControlError

from .personal_routing import External, external_allowed

if TYPE_CHECKING:
    from .goals import Goal

_PRESETS = frozenset(r["agent_id"] for r in DEFAULT_PIPELINE_ROLES)


def private_chief_thread(db: DatabasePool, owner: int, thread_id: str) -> ThreadRow:
    thread = ThreadRepo(db).get(thread_id)
    if (
        thread is None
        or thread.user_id != owner
        or thread.contributed
        or thread.channel_type != ThreadRegistry.CHANNEL_DASHBOARD
        or thread.agent_id != SettingsRepo(db).get(chief_key(owner))
    ):
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    return thread


class ExpertRef(BaseModel):
    """Stable slot in a private plan. Never persist role instructions in the plan."""

    model_config = ConfigDict(frozen=True)
    agent_id: str
    name: str
    runner: External | None = Field(default=None, exclude_if=lambda v: v is None)
    description: str = Field(default="", exclude=True)


_ASSIGNEE = re.compile(
    r"(?P<verb>安排|指派|指定|派给|交给|委托|分配给|只用|仅用|仅限|找|让|请|由|派|^|[@＠])"
    r"\s*(?:给我|帮我)?\s*(?P<one>[一1](?:位|名|个))?\s*[@＠]?\s*"
    r"|(?:\bassign(?:\s+to)?|\bdelegate\s+to)\s+(?:(?:one|a)\s+)?@?",
    re.I,
)
_NEXT_ASSIGNEE = re.compile(r"\s*(?:、|和|与|以及|及|跟|&|\band\b)\s*[@＠]?\s*", re.I)


def requested_experts(text: str, roster: list[ExpertRef]) -> list[ExpertRef]:
    """Bind explicit addressees in the owner's request, never names in a planner reply."""
    selected: dict[str, ExpertRef] = {}
    one_requested = False
    for match in _ASSIGNEE.finditer(text):
        if re.search(r"(?:不|不要|不再|不用|别|无需|不必)\s*$", text[: match.start()]):
            continue
        tail = text[match.end() :]
        if match["one"] and tail.startswith("专家"):
            one_requested = True
            # Allow both "安排一位专家" and "指定一位专家：工程专家".
            tail = re.sub(r"^专家\s*[：:]\s*[@＠「“【]?", "", tail)
        while tail:
            quoted = (
                re.match(r'[「“【"‘]([^」”】"’]+)[」”】"’]', tail)
                if tail.startswith(("「", "“", "【", '"', "‘"))
                else None
            )
            if quoted:
                tail = tail[1:]
            matches = [
                ref
                for ref in roster
                if ref.name and (ref.name == quoted[1] if quoted else tail.startswith(ref.name))
            ]
            if not matches and (quoted or re.search(r"[@＠]\s*$", match[0])):
                raise ControlError("expert_unavailable")
            if not matches:
                if (
                    re.match(r"[^，,。；;、\s]{1,20}(?:专家|助手)", tail)
                    and not re.match(r"(?:对应(?:已配置的|的)?|合适的|可用的|已配置的)助手", tail)
                ) and (
                    match["one"]
                    or re.search(r"[@＠「“【]|指定", match[0])
                    or selected
                    or (
                        match["verb"]
                        in {"安排", "指派", "交给", "让", "由", "派给", "委托", "分配给"}
                        and not re.match(r"[几多二两三四五2-5][位名个]", tail)
                    )
                ):
                    raise ControlError("expert_unavailable")
                break
            longest = max(len(ref.name) for ref in matches)
            choices = [ref for ref in matches if len(ref.name) == longest]
            if len(choices) != 1:
                raise ControlError("expert_unavailable")
            ref = choices[0]
            selected[ref.agent_id] = ref
            tail = tail[longest:].lstrip('」”】"’')
            separator = _NEXT_ASSIGNEE.match(tail)
            if not separator:
                break
            tail = tail[separator.end() :]
    if one_requested and not selected:
        if not roster:
            raise ControlError("expert_unavailable")
        return [select_expert(text, roster)[0]]
    return list(selected.values())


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


def _eligible(row: AgentRow, owner: int, chief: str) -> bool:
    return (
        row.user_id == owner
        and bool(row.enabled)
        and not row.agent_id.startswith("bridge:")
        and row.agent_id != chief
        and row.agent_id not in _PRESETS
        and can_join_bot_group(row)
    )


def personal_experts(
    db: DatabasePool, owner: int, *, bound: bool = False, default_runner: External | None = None
) -> list[ExpertRef]:
    chief = SettingsRepo(db).get(chief_key(owner))
    if not chief:
        return []
    allowed = text_runners(db, owner) if bound and external_allowed(db) else set()
    result: list[ExpertRef] = []
    for row in AgentRepo(db).list_by_user(owner, include_disabled=False):
        if not _eligible(row, owner, chief):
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
            )
        )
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
        if not row or not chief or not _eligible(row, owner, chief):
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


def select_expert(text: str, roster: list[ExpertRef]) -> tuple[ExpertRef, str]:
    """Score declared responsibilities before role names, preserve order on ties."""
    topics = (
        (
            r"比较|对比|比对|冲突|差异|compare|diff",
            r"版本|对比|比较|比对|差异|冲突|需求分析|compare|diff",
        ),
        (r"需求|产品|进度页", r"需求|产品"),
        (r"复核|核查|测试|审阅|review", r"质量|测试|复核|核查|审阅|review"),
        (r"实现|代码|开发|编程", r"研发|开发|代码|编程"),
    )
    active = [pattern for trigger, pattern in topics if re.search(trigger, text, re.I)]

    def score(ref: ExpertRef) -> tuple[int, bool]:
        points = sum(
            2 * bool(re.search(pattern, ref.description, re.I))
            + bool(re.search(pattern, ref.name, re.I))
            for pattern in active
        )
        return points, not ref.runner

    best = max(roster, key=score)
    return best, "capability_match" if score(best)[0] else "roster_default"
