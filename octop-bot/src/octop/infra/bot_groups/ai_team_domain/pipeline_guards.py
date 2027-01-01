"""Pipeline stage constants, lease/model guards, quality inspectors, and output parsers."""

from __future__ import annotations

import json
import re
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any, Protocol

from octop.infra.db.pool import DatabasePool

from .common import AiTeamInputError, _now, _task_row
from .external_runner import ExternalStageResult, StageKind, run_external_agent_stage
from .llm import LLMCallResult, call_llm_chat_async

DRAFT_STAGES: set[str] = {"planning", "executing", "checking"}
EXEC_STAGES: set[str] = {"exec_countdown", "executing_actions", "exec_stopped"}
EXTERNAL_POLICY_BLOCKED_SENTINEL = "__policy_blocked__"
EXTERNAL_POLICY_BLOCKED_MESSAGE = (
    "当前多人服务器环境未开放全局外部智能体接管，请联系管理员在模型配置中确认开启。"
)

_HUMAN_REQUEST_BLOCK = re.compile(r"<human_requests>(.*?)</human_requests>", re.S)
_TABLE_SEP_RE = re.compile(r"^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$")
_FENCE_RE = re.compile(r"^\s*```")


class LlmChatRunner(Protocol):
    """Callable contract for built-in LLM chat execution across pipeline stages and Q&A."""

    async def __call__(
        self,
        db: DatabasePool,
        messages: list[dict[str, str]],
        *,
        runtime: Any | None = None,
        caller_user: Any | None = None,
        caller_user_id: int | None = None,
        group_id: str = "",
        agent_id: str = "",
        preferred_model: str | None = None,
        pinned_provider: str | None = None,
        bypass_gateway: bool = False,
        max_tokens: int = 1600,
        temperature: float = 0.4,
        on_delta: Callable[[str], None] | None = None,
        cancel_event: threading.Event | None = None,
        register_cancel_hook: Callable[[Callable[[], None]], Callable[[], None]] | None = None,
    ) -> LLMCallResult: ...


class ExternalStageRunner(Protocol):
    """Callable contract for ACP external-agent stage execution."""

    async def __call__(
        self,
        *,
        runner: str,
        stage: StageKind,
        cwd: Path,
        prompt: str,
        model: str = "",
        thought_level: str = "",
        strict_options: bool = False,
        on_delta: Callable[[str], None] | None = None,
        on_event: Callable[[str, dict[str, Any]], None] | None = None,
        cancel_event: threading.Event | None = None,
        register_cancel_hook: Callable[[Callable[[], None]], Callable[[], None]] | None = None,
    ) -> ExternalStageResult: ...


def _default_llm_runner() -> LlmChatRunner:
    return call_llm_chat_async


def _default_external_stage_runner() -> ExternalStageRunner:
    return run_external_agent_stage


_llm_runner_getter: Callable[[], LlmChatRunner] = _default_llm_runner
_external_stage_getter: Callable[[], ExternalStageRunner] = _default_external_stage_runner


def configure_pipeline_engine_getters(
    *,
    llm_getter: Callable[[], LlmChatRunner],
    external_stage_getter: Callable[[], ExternalStageRunner],
) -> None:
    """Bind live engine resolvers from the top-level ``pipeline`` facade."""
    global _llm_runner_getter, _external_stage_getter
    _llm_runner_getter = llm_getter
    _external_stage_getter = external_stage_getter


def current_llm_chat_runner() -> LlmChatRunner:
    """Return the active LLM chat runner (honoring runtime monkeypatches on ``pipeline``)."""
    return _llm_runner_getter()


def current_external_stage_runner() -> ExternalStageRunner:
    """Return the active external stage runner (honoring runtime monkeypatches on ``pipeline``)."""
    return _external_stage_getter()


class ModelExecutionError(Exception):
    """Raised when an LLM or external agent returns an empty or failed stage result."""

    def __init__(self, message: str, *, error_code: str = "") -> None:
        super().__init__(message)
        self.error_code = error_code


class ExpiredPipelineLeaseError(Exception):
    """Raised when a running pipeline turn loses its DB lease or is paused."""


def check_pipeline_lease(conn: Any, group_id: str, lease: tuple[str, str]) -> None:
    """Ensure *lease* is still the active unfinished turn for *group_id*."""
    active = conn.execute(
        "SELECT 1 FROM bot_group_turns WHERE group_id = ? AND request_id = ? AND lease_token = ? "
        "AND finished = 0 AND lease_until > ?",
        (group_id, *lease, _now()),
    ).fetchone()
    if active is None:
        raise ExpiredPipelineLeaseError


def assert_standard_pipeline(conn: Any, group_id: str) -> None:
    if conn.execute("SELECT 1 FROM task_sop_runs WHERE group_id=?", (group_id,)).fetchone():
        raise AiTeamInputError("该任务由 SOP 驱动，请在运行画布中操作对应节点")


def apply_pipeline_stage(conn: Any, group_id: str, stage: str) -> None:
    """Update ``bot_groups.pipeline_stage`` and clear any stale ``error_message``."""
    conn.execute(
        "UPDATE bot_groups SET pipeline_stage = ?, error_message = '' WHERE group_id = ?",
        (stage, group_id),
    )


def resolve_external_engine(db: DatabasePool) -> tuple[str | None, str, str]:
    """Return ``(runner_or_sentinel, model, thought_level)`` when external execution is enabled."""
    try:
        from octop.infra.agents.settings.execution_engine import (
            external_agent_policy_allowed,
            get_execution_engine,
        )
        from octop.infra.db.repos.settings import SettingsRepo
        from octop.infra.db.repos.users import UserRepo

        settings_repo = SettingsRepo(db)
        user_repo = UserRepo(db)
        engine = get_execution_engine(settings_repo)
        if engine.is_external:
            if not external_agent_policy_allowed(settings_repo, user_repo):
                return EXTERNAL_POLICY_BLOCKED_SENTINEL, "", ""
            return engine.runner, engine.model, engine.thought_level
    except Exception:
        return None, "", ""
    return None, "", ""


def extract_topic_keywords(text: str) -> set[str]:
    """Extract ASCII tokens and CJK bigrams for lightweight requirement/experience matching."""
    words = re.findall(r"[a-z0-9]{3,}|[\u4e00-\u9fff]+", text.lower())
    return {
        word[i : i + 2] if re.match(r"[\u4e00-\u9fff]", word) else word
        for word in words
        for i in range(max(1, len(word) - 1) if re.match(r"[\u4e00-\u9fff]", word) else 1)
    } - {"需要", "必须", "方案", "项目", "负责", "任务", "团队", "相关", "确认"}


def matches_topic_keywords(words: set[str], *fields: str) -> bool:
    """Return True if *words* overlaps with extracted topic keywords in *fields*."""
    return bool(words & extract_topic_keywords(" ".join(fields)))


def resolve_role_agents(roles: list[dict[str, Any]]) -> tuple[str, str, str]:
    """Extract ``(planner_agent_id, executor_agent_id, checker_agent_id)`` from *roles*."""
    planner = roles[0]["agent_id"]
    executor = next(
        (role["agent_id"] for role in roles if role["role_slot"] == "executor"), planner
    )
    checker = roles[-1]["agent_id"]
    return str(planner), str(executor), str(checker)


def has_header_only_md_table(text: str) -> bool:
    """Return True when *text* contains a Markdown table header + separator without data rows."""
    lines = text.splitlines()
    for index in range(len(lines) - 1):
        if "|" in lines[index] and _TABLE_SEP_RE.fullmatch(lines[index + 1]):
            next_line = lines[index + 2].strip() if index + 2 < len(lines) else ""
            if not next_line or "|" not in next_line:
                return True
    return False


def inspect_team_deliverable(draft: str, plan: str = "") -> list[str]:
    """Programmatic zero-LLM quality check reusing bot_tasks/bot_groups deliverable checks."""
    from octop.infra.bot_groups.checks import headings
    from octop.infra.bot_tasks.deliverables import PLACEHOLDERS, inspect_file

    raw = draft.encode("utf-8")
    inspection = inspect_file("deliverable.md", raw)
    issues: list[str] = []
    if not draft.strip():
        return ["交付物正文为空，请补充完整内容"]
    placeholder = PLACEHOLDERS.search(draft)
    if placeholder:
        issues.append(f"正文仍保留未填写的占位内容（{placeholder.group(0)}）")
    elif not inspection.ok:
        issues.append("交付物内容校验未通过，请补充完整正文")
    plan_headings = headings("md", plan.encode("utf-8")) or [] if plan.strip() else []
    draft_headings = headings("md", raw) or []
    if len(plan_headings) >= 2 and not draft_headings:
        issues.append("缺少与规划大纲对应的章节标题结构")
    if has_header_only_md_table(draft):
        issues.append("包含只有表头、缺少数据行的空表格")
    fence_count = sum(1 for line in draft.splitlines() if _FENCE_RE.match(line))
    if fence_count % 2 == 1:
        issues.append("存在未闭合的代码块，可能导致文档排版错乱")
    return issues


def extract_json_object(text: str) -> dict[str, Any]:
    """Decode the first JSON object literal embedded inside *text*, or ``{}``."""
    decoder = json.JSONDecoder()
    for match in re.finditer(r"\{", text):
        try:
            parsed, _ = decoder.raw_decode(text[match.start() :])
        except ValueError:
            continue
        if isinstance(parsed, dict):
            return parsed
    return {}


def parse_check_result(text: str) -> tuple[str, str, str]:
    """Parse checker JSON output into ``(summary, fixed_gap, attention)``."""
    result = extract_json_object(text)
    gap = str(result.get("fixed_gap") or "").strip()
    needs_fix = result.get("verdict") == "needs_fix" or (
        not result.get("verdict") and ("needs_fix" in text or "遗漏" in text)
    )
    if needs_fix and gap:
        return (
            str(result.get("summary") or f"检查发现遗漏：{gap}")[:200],
            gap,
            str(result.get("attention") or "请参与人重点核对各自负责部分是否符合预期"),
        )
    return (
        str(result.get("summary") or ("已完成验收检查" if result else text))[:200],
        "",
        str(result.get("attention") or "请参与人重点核对各自负责部分是否符合预期"),
    )


def extract_planner_requests(
    db: DatabasePool,
    gid: str,
    group: Any,
    planner_text: str,
    team_users: list[dict[str, Any]],
    lease: tuple[str, str],
) -> str:
    """Persist ``<human_requests>`` blocks from *planner_text* and return stripped outline text."""
    from .collaboration import _insert_human_request

    allowed = {int(user["id"]) for user in team_users}
    for match in _HUMAN_REQUEST_BLOCK.finditer(planner_text):
        try:
            data = json.loads(match.group(1))
        except ValueError:
            continue
        if not isinstance(data, list):
            continue
        with db.transaction() as conn:
            _task_row(conn, db, gid, lock=True)
            check_pipeline_lease(conn, gid, lease)
            for item in data:
                if not isinstance(item, dict):
                    continue
                target = item.get("target_user_id")
                question = item.get("question")
                if (
                    type(target) is not int
                    or target not in allowed
                    or not isinstance(question, str)
                    or not question.strip()
                ):
                    continue
                if conn.execute(
                    "SELECT 1 FROM task_human_requests WHERE group_id = ? AND target_user_id = ? AND question = ?",
                    (gid, target, question.strip()),
                ).fetchone():
                    continue
                options = item.get("options")
                _insert_human_request(
                    conn,
                    gid,
                    int(group["creator_user_id"] or group["user_id"]),
                    target,
                    question.strip()[:4000],
                    str(item.get("context") or "")[:4000],
                    [str(option)[:400] for option in options[:12]]
                    if isinstance(options, list)
                    else [],
                )
    return _HUMAN_REQUEST_BLOCK.sub("", planner_text).strip()


__all__ = [
    "DRAFT_STAGES",
    "EXEC_STAGES",
    "EXTERNAL_POLICY_BLOCKED_MESSAGE",
    "EXTERNAL_POLICY_BLOCKED_SENTINEL",
    "ExpiredPipelineLeaseError",
    "ExternalStageRunner",
    "LlmChatRunner",
    "ModelExecutionError",
    "apply_pipeline_stage",
    "check_pipeline_lease",
    "configure_pipeline_engine_getters",
    "current_external_stage_runner",
    "current_llm_chat_runner",
    "extract_json_object",
    "extract_planner_requests",
    "extract_topic_keywords",
    "has_header_only_md_table",
    "inspect_team_deliverable",
    "matches_topic_keywords",
    "parse_check_result",
    "resolve_external_engine",
    "resolve_role_agents",
]
