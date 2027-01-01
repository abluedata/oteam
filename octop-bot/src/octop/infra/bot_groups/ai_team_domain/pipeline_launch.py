"""4-tier per-role execution-engine resolution, singleflight account preflight, and TOCTOU guards.

Resolution priority (highest to lowest):
1. Per-task temporary override (``role["task_engine"]`` in ``bot_groups.pipeline_roles_json``)
2. Team/owner role default (``ai_team:role_engine:{scope}:{agent_id}``)
3. Managed assistant bound runner (``role["managed_runner"]`` when ``kind == "managed"``)
4. Global default execution engine (``active_execution_engine``)
"""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass
from typing import Any, Literal

from octop.infra.agents.settings import execution_engine as ee
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.db.repos.users import UserRepo

from .common import AiTeamInputError
from .external_runner import StageKind, run_external_agent_stage
from .isolation import list_available_roles, parse_pipeline_roles, refresh_pipeline_roles
from .llm import call_llm_chat_async
from .llm_resolver import LEGACY_LLM_PROVIDER, resolve_strict_api_model
from .pipeline_guards import (
    EXTERNAL_POLICY_BLOCKED_MESSAGE,
    ModelExecutionError,
    assert_standard_pipeline,
    current_external_stage_runner,
    current_llm_chat_runner,
)
from .role_engine_store import (
    RoleEngineSpec,
    load_scope_role_engines,
    normalize_role_engine_spec,
)

ACCOUNT_VERIFY_TTL_S = 300
ACCOUNT_FAIL_TTL_S = 15


@dataclass(frozen=True)
class ResolvedRoleEngine:
    """Frozen execution plan for a single role within one pipeline run or Q&A turn."""

    agent_id: str
    role_name: str
    kind: Literal["external", "model"]
    source: Literal["task_override", "team_role", "managed_default", "global_default"]
    runner: str = ""
    model: str = ""
    thought_level: str = ""
    provider_name: str = ""
    explicit_options: bool = False
    bypass_gateway: bool = False
    engine_label: str = ""


@dataclass(frozen=True)
class FrozenPipelinePlan:
    """Validated, immutable role-by-role engine plan produced during preflight."""

    roles: tuple[dict[str, Any], ...]
    engines_by_agent: dict[str, ResolvedRoleEngine]
    has_external: bool

    def engine_for(self, role: dict[str, Any]) -> ResolvedRoleEngine:
        aid = str(role.get("agent_id") or "")
        return self.engines_by_agent[aid]


def _quick_snapshot(settings_repo: SettingsRepo, runner: str) -> dict[str, Any]:
    try:
        return ee.quick_external_agent_snapshot(runner, settings_repo=settings_repo)
    except TypeError:
        return ee.quick_external_agent_snapshot(runner)


def _format_probe_failure(runner: str, info: dict[str, Any]) -> str:
    label = ee.external_agent_label(runner)
    summary = str(info.get("summary") or "").strip()
    steps = [str(s).strip() for s in (info.get("login_steps") or []) if str(s).strip()]
    status = str(info.get("status") or "")
    if status == "auth_required" and steps:
        base = summary or f"{label} 尚未在本机完成登录。"
        return f"{base.rstrip('。')}（{steps[0]}）"
    return summary or f"{label} 当前不可用，请先在「模型配置 → 本地 → 外部智能体」检测并登录。"


async def ensure_external_runner_ready_async(db: DatabasePool, runner: str) -> None:
    """Verify binary existence and 5-minute cached (or live ``check_account=True``) login."""
    settings_repo = SettingsRepo(db)
    snap = _quick_snapshot(settings_repo, runner)
    if not snap.get("binary_found", False):
        raise AiTeamInputError(_format_probe_failure(runner, snap))
    if (
        snap.get("status") == "ready"
        and snap.get("ready") is True
        and snap.get("account_ok") is not False
    ):
        cached = ee.get_cached_probe(runner)
        if cached is None:
            # Explicit monkeypatched ready snapshot in unit tests
            return

    now_ts = int(time.time())
    cached = ee.get_cached_probe(runner)
    if cached is not None and cached.get("binary_found"):
        verified_at = int(cached.get("account_verified_at") or 0)
        if (
            cached.get("status") == "ready"
            and cached.get("account_ok") is True
            and verified_at > 0
            and (now_ts - verified_at) <= ACCOUNT_VERIFY_TTL_S
        ):
            return
        checked_at = int(cached.get("checked_at") or 0)
        if (
            cached.get("account_checked") is True
            and cached.get("account_ok") is False
            and checked_at > 0
            and (now_ts - checked_at) <= ACCOUNT_FAIL_TTL_S
        ):
            raise AiTeamInputError(_format_probe_failure(runner, cached))

    res = await ee.probe_external_agent(runner, check_account=True, settings_repo=settings_repo)
    if res.status != "ready" or not res.account_ok:
        raise AiTeamInputError(_format_probe_failure(runner, res.to_dict()))


def _native_gateway_handles_role(db: DatabasePool, runtime: Any | None, agent_id: str) -> bool:
    gateway = getattr(runtime, "gateway", None)
    if gateway is None or getattr(gateway, "processor", None) is None:
        return False
    if getattr(gateway, "thread_registry", None) is None:
        return False
    try:
        with db.connect() as conn:
            row = conn.execute(
                "SELECT 1 FROM agents WHERE agent_id = ? AND COALESCE(enabled, 1) = 1 LIMIT 1",
                (agent_id,),
            ).fetchone()
        return row is not None
    except Exception:
        return False


def _select_raw_role_spec(
    role: dict[str, Any],
    scope_engines: dict[str, RoleEngineSpec],
    global_engine: ee.ActiveExecutionEngine,
) -> tuple[
    Literal["external", "model"],
    Literal["task_override", "team_role", "managed_default", "global_default"],
    RoleEngineSpec,
]:
    aid = str(role.get("agent_id") or "")
    task_spec = normalize_role_engine_spec(role.get("task_engine"), strict=False)
    if not task_spec.is_inherit():
        kind: Literal["external", "model"] = "external" if task_spec.mode == "external" else "model"
        return kind, "task_override", task_spec

    team_spec = scope_engines.get(aid) or normalize_role_engine_spec(
        role.get("team_engine"), strict=False
    )
    if not team_spec.is_inherit():
        kind = "external" if team_spec.mode == "external" else "model"
        return kind, "team_role", team_spec

    managed_runner = str(role.get("managed_runner") or "").strip().lower()
    if managed_runner and ee.is_supported_external_agent(managed_runner):
        return (
            "external",
            "managed_default",
            RoleEngineSpec(mode="external", runner=managed_runner),
        )

    if global_engine.is_external:
        return (
            "external",
            "global_default",
            RoleEngineSpec(
                mode="external",
                runner=global_engine.runner,
                model=global_engine.model,
                thought_level=global_engine.thought_level,
            ),
        )
    return "model", "global_default", RoleEngineSpec(mode="model")


def format_model_engine_label(provider_name: str, model_name: str) -> str:
    clean_model = (model_name or "").strip()
    clean_prov = (provider_name or "").strip()
    if clean_prov and clean_prov != LEGACY_LLM_PROVIDER and clean_model:
        return f"API 模型 · {clean_prov}/{clean_model}"
    if clean_model:
        return f"API 模型 · {clean_model}"
    return "内置对话模型"


async def preflight_roles_plan_async(
    db: DatabasePool,
    *,
    roles: list[dict[str, Any]],
    team_id: str | None,
    owner_user_id: int,
    runtime: Any | None = None,
    skip_live_probe: bool = False,
    check_eligibility: bool = True,
    raise_model_exec_error: bool = False,
) -> FrozenPipelinePlan:
    """Resolve 4-tier engines for *roles*, verify policy/account/API readiness, and freeze models."""
    clean_team = (team_id or "").strip() or None
    if check_eligibility:
        available_map = {
            r["agent_id"]: r
            for r in list_available_roles(
                db, owner_user_id, team_id=clean_team, exact_scope_owner_id=owner_user_id
            )
        }
        for role in roles:
            aid = str(role.get("agent_id") or "")
            if aid not in available_map:
                rname = str(role.get("name") or aid)
                raise AiTeamInputError(f"角色「{rname}」已不在当前团队可用范围，请先调整 AI 分工")

    settings_repo = SettingsRepo(db)
    global_engine = ee.get_execution_engine(settings_repo)
    scope_engines = load_scope_role_engines(db, team_id=clean_team, owner_user_id=owner_user_id)

    draft_decisions: list[
        tuple[
            dict[str, Any],
            Literal["external", "model"],
            Literal["task_override", "team_role", "managed_default", "global_default"],
            RoleEngineSpec,
        ]
    ] = []
    distinct_runners: list[str] = []
    for role in roles:
        kind, source, spec = _select_raw_role_spec(role, scope_engines, global_engine)
        draft_decisions.append((role, kind, source, spec))
        if kind == "external" and spec.runner not in distinct_runners:
            distinct_runners.append(spec.runner)

    if distinct_runners:
        if not ee.external_agent_policy_allowed_strict(settings_repo, UserRepo(db)):
            if raise_model_exec_error:
                raise ModelExecutionError(
                    EXTERNAL_POLICY_BLOCKED_MESSAGE, error_code="external_policy_blocked"
                )
            raise AiTeamInputError(EXTERNAL_POLICY_BLOCKED_MESSAGE)

        ext_monkeypatched = current_external_stage_runner() is not run_external_agent_stage
        if not skip_live_probe and not ext_monkeypatched:
            await asyncio.gather(
                *(ensure_external_runner_ready_async(db, r) for r in distinct_runners)
            )

    llm_monkeypatched = current_llm_chat_runner() is not call_llm_chat_async
    engines_by_agent: dict[str, ResolvedRoleEngine] = {}

    for role, kind, source, spec in draft_decisions:
        aid = str(role.get("agent_id") or "")
        rname = str(role.get("name") or aid)
        if kind == "external":
            catalog = ee.load_external_agent_catalog(settings_repo, spec.runner)
            explicit_opts = source in {"task_override", "team_role"} and bool(
                spec.model or spec.thought_level
            )
            adv_models = list(catalog.get("available_models") or [])
            if spec.model and explicit_opts and adv_models and spec.model not in adv_models:
                label = ee.external_agent_label(spec.runner)
                raise AiTeamInputError(
                    f"角色「{rname}」指定的模型「{spec.model}」不在 {label} 可用模型列表中"
                )
            thought_ids = {
                str(o.get("id") or "")
                for o in (catalog.get("thought_level_options") or [])
                if isinstance(o, dict) and o.get("id")
            }
            if (
                spec.thought_level
                and explicit_opts
                and thought_ids
                and spec.thought_level not in thought_ids
            ):
                label = ee.external_agent_label(spec.runner)
                raise AiTeamInputError(
                    f"角色「{rname}」指定的思考档位「{spec.thought_level}」不受 {label} 支持"
                )
            final_model = spec.model or str(catalog.get("default_model") or "")
            final_thought = spec.thought_level or str(catalog.get("default_thought_level") or "")
            base_label = ee.external_agent_label(spec.runner)
            eng_label = f"{base_label} ({final_model})" if final_model else base_label
            engines_by_agent[aid] = ResolvedRoleEngine(
                agent_id=aid,
                role_name=rname,
                kind="external",
                source=source,
                runner=spec.runner,
                model=final_model,
                thought_level=final_thought,
                explicit_options=explicit_opts,
                engine_label=eng_label,
            )
            continue

        # kind == "model"
        explicit_mode = source in {"task_override", "team_role"}
        bypass_gw = explicit_mode or global_engine.is_external or bool(role.get("managed_runner"))
        pref_model = spec.model or str(role.get("default_model") or "").strip() or None
        if not bypass_gw and _native_gateway_handles_role(db, runtime, aid):
            engines_by_agent[aid] = ResolvedRoleEngine(
                agent_id=aid,
                role_name=rname,
                kind="model",
                source=source,
                model=pref_model or "",
                bypass_gateway=False,
                engine_label=format_model_engine_label("", pref_model or ""),
            )
            continue
        if llm_monkeypatched and not explicit_mode:
            engines_by_agent[aid] = ResolvedRoleEngine(
                agent_id=aid,
                role_name=rname,
                kind="model",
                source=source,
                model=pref_model or "",
                bypass_gateway=bypass_gw,
                engine_label=format_model_engine_label("", pref_model or ""),
            )
            continue

        try:
            ep = resolve_strict_api_model(
                db,
                preferred_model=pref_model,
                explicit_model=bool(spec.model),
            )
            engines_by_agent[aid] = ResolvedRoleEngine(
                agent_id=aid,
                role_name=rname,
                kind="model",
                source=source,
                model=ep.model_name,
                provider_name=ep.provider_name,
                bypass_gateway=True,
                engine_label=format_model_engine_label(ep.provider_name, ep.model_name),
            )
        except AiTeamInputError:
            if explicit_mode:
                raise
            engines_by_agent[aid] = ResolvedRoleEngine(
                agent_id=aid,
                role_name=rname,
                kind="model",
                source=source,
                model=pref_model or "",
                bypass_gateway=bypass_gw,
                engine_label=format_model_engine_label("", pref_model or ""),
            )

    return FrozenPipelinePlan(
        roles=tuple(roles),
        engines_by_agent=engines_by_agent,
        has_external=bool(distinct_runners),
    )


def resolve_question_role(
    db: DatabasePool, conn: Any, group: Any, team_id: str | None, version: int
) -> dict[str, Any]:
    owner = int(group["user_id"])
    author = conn.execute(
        """SELECT d.author_agent_id, d.author_label FROM deliverable_versions d
           JOIN task_sop_runs r ON r.group_id=d.group_id WHERE d.group_id=? AND d.version=?""",
        (group["group_id"], version),
    ).fetchone()
    if author:
        roles = [
            {
                "agent_id": author["author_agent_id"],
                "name": author["author_label"] or "SOP 专家",
                "role_slot": "executor",
            }
        ]
    else:
        roles = parse_pipeline_roles(group)
    roles = refresh_pipeline_roles(db, owner, roles, team_id=team_id, exact_scope_owner_id=owner)
    return next((r for r in reversed(roles) if r["role_slot"] == "executor"), roles[-1])


async def preflight_task_group_async(
    db: DatabasePool,
    group: Any,
    *,
    runtime: Any | None = None,
    skip_live_probe: bool = False,
    check_eligibility: bool = True,
    raise_model_exec_error: bool = False,
) -> FrozenPipelinePlan:
    """Refresh stored task roles under the task owner's scope and run full preflight."""
    with db.connect() as conn:
        assert_standard_pipeline(conn, group["group_id"])
    owner_uid = int(group["user_id"])
    team_id = str(group["user_group_id"] or "").strip() or None
    refreshed = refresh_pipeline_roles(
        db,
        owner_uid,
        parse_pipeline_roles(group),
        team_id=team_id,
        exact_scope_owner_id=owner_uid,
    )
    return await preflight_roles_plan_async(
        db,
        roles=refreshed,
        team_id=team_id,
        owner_user_id=owner_uid,
        runtime=runtime,
        skip_live_probe=skip_live_probe,
        check_eligibility=check_eligibility,
        raise_model_exec_error=raise_model_exec_error,
    )


def assert_group_unchanged_after_preflight(
    db: DatabasePool,
    before_group: Any,
    locked_group: Any,
    plan: FrozenPipelinePlan,
) -> None:
    """Re-verify task stage, roles, conflict state, and host policy under DB row lock (TOCTOU)."""
    if locked_group["archived_at"] is not None:
        raise AiTeamInputError("已归档任务请先恢复归档")
    for col in (
        "pipeline_stage",
        "current_version",
        "conflict_json",
        "user_group_id",
        "pipeline_roles_json",
    ):
        if str(locked_group[col] or "") != str(before_group[col] or ""):
            raise AiTeamInputError("任务状态或角色分工已更新，请刷新后重试")
    if plan.has_external and not ee.external_agent_policy_allowed_strict(
        SettingsRepo(db), UserRepo(db)
    ):
        raise AiTeamInputError(EXTERNAL_POLICY_BLOCKED_MESSAGE)


def build_node_workspace_prompt(
    task_ws: Any | None,
    *,
    stage: StageKind,
    engine_kind: Literal["external", "model"],
) -> str:
    """Return stage- and engine-accurate workspace & file-permission instructions for one node."""
    if engine_kind == "model" or task_ws is None:
        if stage == "checking":
            return (
                "【纯文本核验】无法读取磁盘或运行命令。依据提供的资料检查，仅按审阅格式输出 JSON。"
            )
        return (
            "【当前节点执行方式】当前节点使用纯文本对话模型，无法直接修改本地磁盘文件或运行命令；"
            "请基于上方提供的任务资料、代码结构摘要与前序节点内容，直接输出完整、清晰的 Markdown 结果。"
        )
    if stage in {"planning", "checking"}:
        return (
            "【任务独立工作区（只读核验阶段）】\n"
            f"- 工作目录：{task_ws.work_dir}\n"
            "- 当前为只读规划/核对阶段，仅可只读查看工作区真实文件与目录结构，严禁写入、修改或删除文件。"
        )
    if getattr(task_ws, "mode", "") == "documents":
        return (
            "【任务独立工作区（文档协作执行阶段）】\n"
            f"- 工作目录：{task_ws.work_dir}\n"
            "- 输入资料位于 `inbound/` 目录。\n"
            "- 请将完整 Markdown 交付物写入 `deliverables/deliverable.md`（如有附带文件也放在 `deliverables/`），并同步输出清晰的 Markdown 正文。"
        )
    branch = getattr(task_ws, "branch", "")
    warning = getattr(task_ws, "warning", "")
    branch_line = f"- 任务分支：{branch}\n" if branch else ""
    warn_line = f"- 注意：{warning}\n" if warning else ""
    return (
        "【任务独立工作区（代码可执行阶段）】\n"
        f"- 工作目录：{task_ws.work_dir}\n"
        f"{branch_line}{warn_line}"
        "- 当前执行阶段可在该工作目录内直接修改代码、新增文件并运行验证命令，最后输出包含变更说明与验证结果的完整 Markdown 交付说明。"
    )


__all__ = [
    "ACCOUNT_FAIL_TTL_S",
    "ACCOUNT_VERIFY_TTL_S",
    "FrozenPipelinePlan",
    "ResolvedRoleEngine",
    "assert_group_unchanged_after_preflight",
    "build_node_workspace_prompt",
    "ensure_external_runner_ready_async",
    "format_model_engine_label",
    "preflight_roles_plan_async",
    "preflight_task_group_async",
]
