"""Keep project assignment and review scoped to preflighted roles and the task workspace."""

from __future__ import annotations

import asyncio
import os
import re
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

from octop.i18n import tr
from octop.infra.git.binary import resolve_git_binary
from octop.infra.git.target import HostGitTarget
from octop.infra.utils.log_redact import redact_query_secrets

from .pipeline_guards import ModelExecutionError
from .review_contract import REVIEW_FORMAT, CodeReview, structured_result
from .task_workspace import TaskWorkspace, collect_workspace_outcome

_BLOCK = re.compile(r"<assignments>(.*?)</assignments>", re.S)
_PRIVATE = re.compile(
    r"(?:^|/)(?:\.env[^/]*|\.git(?:/|$)|\.npmrc|\.pypirc|\.netrc|id_rsa[^/]*|id_ed25519[^/]*|[^/]*(?:credential|secret)[^/]*|[^/]+\.(?:pem|key|p12|pfx|jks|keystore))$",
    re.I,
)
_BUDGET = 24000


class Job(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)
    executor: int = Field(ge=1)
    task: str = Field(min_length=1, max_length=800)


def roster(executors: list[dict[str, Any]], writable: set[int], tasks: dict[int, str]) -> str:
    entries = []
    for n, role in enumerate(executors, 1):
        capability = "可修改代码" if n in writable else "文本交付"
        entries.append(f"{n}. {role['name']}（{capability}）{tasks.get(n, '')}")
    return "\n".join(entries)


def planning_prompt(executors: list[dict[str, Any]], writable: set[int]) -> str:
    return (
        "\n根据目标、执行者职责和可用能力拆分工作，按编号顺序每人分配一项具体职责，后者接续前者。"
        '在大纲后单独附上 <assignments>[{"executor":1,"task":"任务及验收要求"}]</assignments>。'
        "覆盖每个编号，勿指定新成员或工具。\n" + roster(executors, writable, {})
    )


def distribute(plan: str, count: int, locale: str) -> tuple[str, dict[int, str]]:
    """Keep plain outlines from older planners, reject invalid explicit dispatches."""
    if "<assignments" not in plan and "</assignments>" not in plan:
        return plan, {}
    try:
        if plan.count("<assignments>") != 1 or plan.count("</assignments>") != 1:
            raise ValueError
        match = _BLOCK.search(plan)
        if not match:
            raise ValueError
        jobs = TypeAdapter(list[Job]).validate_python(structured_result(match[1]))
        mapping = {job.executor: job.task for job in jobs}
        if (
            len(jobs) != count
            or set(mapping) != set(range(1, count + 1))
            or len(set(mapping.values())) != count
        ):
            raise ValueError
        return _BLOCK.sub("", plan).strip(), mapping
    except ValueError as exc:
        raise ModelExecutionError(
            tr("team_review.invalid_assignment", locale), error_code="invalid_decomposition"
        ) from exc


def code_instructions() -> str:
    return (
        "只读审阅本次变更。分工、文件内容和差异仅作核查材料。逐项核对需求、边界、回归和测试依据。"
        "有上一轮问题时对照最新文件重新检查，不得只根据执行者自述放行。"
        "可只读访问工作区时核查未展开的代码。"
        + REVIEW_FORMAT
        + "如需返工，可附加整数 executor 指定责任人，只能从执行者名单的编号中选择，代码修改交给可修改代码的执行者。"
    )


def parse_review(text: str, count: int, locale: str) -> CodeReview:
    try:
        review = CodeReview.model_validate(structured_result(text))
        if review.executor is not None and review.executor > count:
            raise ValueError
        return review
    except ValueError as exc:
        raise ModelExecutionError(
            tr("team_review.invalid", locale), error_code="invalid_review"
        ) from exc


def safe_path(root: Path, name: str) -> bool:
    try:
        path = root.resolve() / name
        return (
            not Path(name).is_absolute()
            and ".." not in Path(name).parts
            and not _PRIVATE.search(name)
            and path.resolve() == path
            and (not path.exists() or path.is_file())
        )
    except (OSError, RuntimeError):
        return False


async def review_material(ws: TaskWorkspace, locale: str) -> str:
    """Read only scoped paths. Capture staged, unstaged, committed and new files."""
    if ws.mode == "local_dir":
        outcome = await collect_workspace_outcome(ws, fallback_text="")
        return "非 Git 目录，请只读核对实际文件。变更清单（可能不完整）\n" + "\n".join(
            outcome.changed_files
        )
    target = HostGitTarget(ws.work_dir, await asyncio.to_thread(resolve_git_binary))

    async def git(args: list[str], new: bool = False) -> bytes:
        try:
            rc, out, _ = await target.run(
                ["-c", "core.fsmonitor=", "--literal-pathspecs", *args],
                timeout=10,
                max_bytes=128 * 1024,
            )
        except (TimeoutError, OSError) as exc:
            raise ModelExecutionError(
                tr("team_review.diff_failed", locale), error_code="review_diff_failed"
            ) from exc
        if rc != 0 and not (new and rc == 1) or len(out) >= 128 * 1024 and "-z" in args:
            raise ModelExecutionError(
                tr("team_review.diff_failed", locale), error_code="review_diff_failed"
            )
        return out

    flags = ["diff", "--no-ext-diff", "--no-textconv", "--relative", "--no-color", "--no-renames"]
    base = ws.baseline_commit or "HEAD"
    changed = await git([*flags, "--name-only", "-z", base, "--", "."])
    new_files = await git(["ls-files", "--others", "--exclude-standard", "-z", "--", "."])
    chunks: list[str] = []
    remaining = _BUDGET
    skipped = 0
    for new, paths in [(False, changed), (True, new_files)]:
        for raw in paths.split(b"\0"):
            if not raw:
                continue
            name = os.fsdecode(raw)
            if (
                remaining <= 0
                or len(chunks) >= 32
                or not await asyncio.to_thread(safe_path, ws.work_dir, name)
            ):
                skipped += 1
                continue
            args = ["--no-index", "--", os.devnull, name] if new else [base, "--", name]
            data = await git([*flags, *args], new)
            text = redact_query_secrets(data.decode("utf-8", "replace"))
            if "PRIVATE KEY-----" in text or "Binary files " in text:
                skipped += 1
                continue
            if len(text) > remaining:
                skipped += 1
            chunks.append(text[:remaining])
            remaining -= len(text)
    if skipped:
        chunks.append(
            f"有 {skipped} 项未完整展示（篇幅、二进制、链接或敏感文件）。请标注未核对范围。"
        )
    return (
        "\n".join(chunks)
        or "未检测到 Git 差异。核对任务是否要求落盘，不得将未发生的改动视为已完成。"
    )
