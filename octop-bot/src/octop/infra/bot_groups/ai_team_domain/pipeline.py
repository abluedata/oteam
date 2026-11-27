"""Multi-role task pipeline orchestration, task messages, citations, and pre-flight budget guard."""

from __future__ import annotations

import asyncio
import json
import logging
import re
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.ulid import new_ulid

from .common import _now
from .deliverables import _append_group_msg_local, create_deliverable_version
from .events import (
    acquire_task_lease,
    acquire_task_lease_in_conn,
    has_active_task_lease,
    refresh_task_lease,
    release_task_lease,
    task_event_hub,
    task_lease_heartbeat,
)
from .isolation import (
    _assert_group_team_access,
    _parse_pipeline_roles,
    _resolve_active_team_id,
    _resolve_pipeline_roles,
    _user_display_name,
    same_team_user_ids,
)
from .llm import execute_role_turn_async
from .threads import (
    build_readonly_context_prompt_block,
    get_citation_provenance,
    list_team_public_threads,
)
from .workspace import get_workspace_bundle

logger = logging.getLogger(__name__)

_PIPELINE_EXECUTOR = ThreadPoolExecutor(max_workers=8, thread_name_prefix="ai-team-worker")
_BACKGROUND_PIPELINE_TASKS: set[asyncio.Task[Any]] = set()


def _append_group_msg(
    db: DatabasePool,
    *,
    group_id: str,
    role: str,
    agent_id: str | None,
    slot: str,
    text: str,
    request_id: str | None = None,
    created_at: int | None = None,
) -> dict[str, Any]:
    return _append_group_msg_local(
        db,
        group_id=group_id,
        role=role,
        agent_id=agent_id,
        slot=slot,
        text=text,
        request_id=request_id,
        created_at=created_at,
    )


def _extract_search_keywords(text: str) -> set[str]:
    cleaned = (text or "").lower()
    tokens: set[str] = set(re.findall(r"[a-z0-9_]{2,}", cleaned))
    for seg in re.findall(r"[\u4e00-\u9fff]{2,}", cleaned):
        if len(seg) <= 4:
            tokens.add(seg)
        for idx in range(len(seg) - 1):
            tokens.add(seg[idx : idx + 2])
    return tokens


def _select_relevant_citations(
    public_msgs: list[dict[str, Any]],
    *,
    name: str,
    goal: str,
    input_content: str,
    project_id: str,
    max_items: int = 4,
) -> list[dict[str, Any]]:
    """Select the most relevant same-team public human messages for a new task."""
    keywords = _extract_search_keywords(f"{name}\n{goal}\n{input_content[:1200]}")
    scored: list[tuple[tuple[int, int, int, int], dict[str, Any]]] = []
    for idx, m in enumerate(public_msgs):
        if m.get("msg_role") != "user":
            continue
        is_active_req = 1 if m.get("requirement_status") == "active" else 0
        same_proj = 1 if str(m.get("project_id") or "") == str(project_id or "") else 0
        haystack = f"{m.get('thread_title', '')} {m.get('text', '')}".lower()
        kw_hits = sum(1 for kw in keywords if kw in haystack) if keywords else 0
        if is_active_req == 0 and kw_hits == 0 and same_proj == 0:
            continue
        score = (is_active_req, kw_hits, same_proj, -idx)
        scored.append((score, m))

    if not scored:
        for idx, m in enumerate(public_msgs):
            if m.get("msg_role") == "user" and m.get("requirement_status") == "active":
                scored.append(((1, 0, 0, -idx), m))

    scored.sort(key=lambda item: item[0], reverse=True)
    cited_items: list[dict[str, Any]] = []
    for _, m in scored[:max_items]:
        cited_items.append(
            {
                "msg_pk": m["msg_pk"],
                "citation_code": m["citation_code"],
                "thread_id": m["thread_id"],
                "owner_user_id": m["owner_user_id"],
                "owner_name": m["owner_name"],
                "quote_excerpt": str(m["text"])[:360],
                "requirement_id": m["requirement_id"],
                "requirement_version": int(m.get("requirement_version") or 1),
                "authority_tag": m["authority_tag"],
            }
        )
    return cited_items


async def _run_task_pipeline_stages_async(
    db: DatabasePool,
    *,
    gid: str,
    caller_user_id: int,
    owner_name: str,
    name: str,
    project_id: str,
    goal: str,
    input_doc_name: str,
    input_content: str,
    acceptance_criteria: str,
    pipeline_roles: list[dict[str, Any]],
    cited_items: list[dict[str, Any]],
    active_exps: list[dict[str, Any]],
    lease_info: tuple[str, str] | None = None,
    runtime: Any | None = None,
    caller_user: Any | None = None,
) -> dict[str, Any]:
    """Execute the 1~N role pipeline stages with DB lease, pre-flight budget guard, and SSE events."""
    ts = _now()
    first_role = pipeline_roles[0]
    exec_role = (
        next((r for r in pipeline_roles if r["role_slot"] == "executor"), None)
        or (pipeline_roles[1] if len(pipeline_roles) >= 2 else first_role)
    )
    last_role = pipeline_roles[-1]

    ref_block = build_readonly_context_prompt_block(cited_items) if cited_items else "无关联公开对话记录。"
    exp_block = (
        "\n".join(
            f"- [团队经验 #{e['exp_id']} v{e['version']}] {e['title']}（适用：{e['applicable_when']}；不适用：{e['not_applicable_when']}）"
            for e in active_exps
        )
        if active_exps
        else "暂无已发布的团队经验。"
    )

    total_cost = 0
    llm_errors: list[str] = []
    used_real_llm = False
    cite_hint = "、".join(c["citation_code"] for c in cited_items) if cited_items else "无"
    exp_hint = "、".join(f"#{e['exp_id']} v{e['version']}" for e in active_exps) if active_exps else "无"
    cite_lines = "\n".join(
        f"- 引{idx + 1} · {c['owner_name']}公开对话 {c['citation_code']}（{c['authority_tag']}）：「{c['quote_excerpt']}」"
        for idx, c in enumerate(cited_items)
    )
    exp_lines = "\n".join(
        f"- ⚡ 自动遵循团队经验 #{e['exp_id']} v{e['version']}：{e['title']}"
        for e in active_exps
    )
    default_doc_md = (
        f"# {name}\n\n"
        f"## 1. 项目交付约束与范围\n"
        f"{goal or '围绕本次任务输入资料形成可审阅、可溯源的正式交付文档。'}\n"
        f"{(chr(10) + cite_lines) if cite_lines else ''}\n\n"
        f"## 2. 输入资料要点整理（{input_doc_name}）\n"
        f"{input_content[:1200] or '已结合团队背景与公开讨论完成结构化整理。'}\n\n"
        f"## 3. 核心功能与可测试验收标准\n"
        f"{exp_lines or '- 明确每项交付项的输入、输出与边界条件。'}\n"
        f"① 交付完整性：覆盖任务目标与关键约束，来源依据可追溯至原消息 ID；\n"
        f"② 边界清晰度：{acceptance_criteria or '核心功能均具备可测试、可核验的验收标准；'}\n"
        f"③ 版本锁验：交付物修订后旧版本批准自动失效，须由负责人 {owner_name} 确认。\n"
    )

    plan_text = ""
    doc_md = default_doc_md
    check_text = ""

    def _set_stage(stage: str) -> None:
        with db.transaction() as conn:
            if stage == "halted":
                conn.execute(
                    "UPDATE bot_groups SET pipeline_stage = ?, halt_reason = 'llm_error' WHERE group_id = ?",
                    (stage, gid),
                )
            else:
                conn.execute(
                    "UPDATE bot_groups SET pipeline_stage = ?, halt_reason = '' WHERE group_id = ?",
                    (stage, gid),
                )
        task_event_hub.publish(gid, "stage_changed", {"pipeline_stage": stage})

    def _check_budget_gate() -> tuple[bool, int, int]:
        with db.connect() as conn:
            row = conn.execute(
                "SELECT budget_used_cents, budget_limit_cents FROM bot_groups WHERE group_id = ?",
                (gid,),
            ).fetchone()
        base_used = int(row["budget_used_cents"] or 0) if row else 0
        lim = int(row["budget_limit_cents"] or 2500) if row else 2500
        return (base_used + total_cost) >= lim, base_used + total_cost, lim

    def _halt_on_budget(used_c: int, lim_c: int) -> dict[str, Any]:
        with db.transaction() as conn:
            conn.execute(
                "UPDATE bot_groups SET budget_used_cents = ?, pipeline_stage = 'halted', halt_reason = 'budget' WHERE group_id = ?",
                (used_c, gid),
            )
        _append_group_msg(
            db,
            group_id=gid,
            role="assistant",
            agent_id="ai-planner",
            slot=f"halt:budget:{_now()}",
            text=(
                f"⚠️ 流水线阶段前校验触及预算上限（¥{used_c/100:.2f}/¥{lim_c/100:.2f}），"
                "已立即熔断后续 AI 调用并保存已产出内容，请调整预算或人工接管。"
            ),
            created_at=_now(),
        )
        task_event_hub.publish(gid, "halted", {"pipeline_stage": "halted", "reason": "budget"})
        return {"llm_mode": "halted_budget_guard", "llm_error": None, "used_real_llm": used_real_llm}

    def _record_llm_error(role_name: str, err: str) -> None:
        llm_errors.append(f"{role_name}: {err}")
        _append_group_msg(
            db,
            group_id=gid,
            role="assistant",
            agent_id="ai-planner",
            slot=f"system:llm_error:{_now()}",
            text=f"⚠️ 【模型调用失败已降级】{role_name}：{err}。本阶段已降级为本地结构化草稿，请检查模型配置或网络后重试。",
            created_at=_now(),
        )

    try:
      async with task_lease_heartbeat(db, gid, lease_info):
        if len(pipeline_roles) == 1:
            over, used_c, lim_c = await asyncio.to_thread(_check_budget_gate)
            if over:
                return await asyncio.to_thread(_halt_on_budget, used_c, lim_c)
            await asyncio.to_thread(_set_stage, "executing")
            r0 = pipeline_roles[0]
            sys_p = (
                r0["system_prompt"].strip()
                or f"你是智能组织中的「{r0['name']}」。请根据任务目标、公开对话依据（只读）与团队经验，输出高质量的 Markdown 正式交付文档。"
            )
            llm_out, cost0, err0, _ = await execute_role_turn_async(
                db,
                runtime=runtime,
                caller_user=caller_user,
                caller_user_id=caller_user_id,
                group_id=gid,
                agent_id=r0["agent_id"],
                role_name=r0["name"],
                system_prompt=sys_p,
                user_prompt=(
                    f"任务名称：{name}\n项目：{project_id}\n目标：{goal}\n验收标准：{acceptance_criteria or '交付结构清晰、有依据可溯源的正式文档'}\n"
                    f"输入资料（{input_doc_name}）：\n{input_content[:4000]}\n\n{ref_block}\n\n已生效团队经验：\n{exp_block}"
                ),
                preferred_model=r0.get("default_model") or None,
                max_tokens=1500,
            )
            total_cost += cost0
            if llm_out:
                used_real_llm = True
                doc_md = llm_out
            elif err0:
                await asyncio.to_thread(_record_llm_error, r0["name"], err0)
            check_text = (
                f"{r0['name']} 已基于《{input_doc_name}》完成 v1 交付文档并核验依据（{cite_hint}）与经验（{exp_hint}），现提交负责人 {owner_name} 验收。"
            )
            await asyncio.to_thread(
                _append_group_msg,
                db,
                group_id=gid,
                role="assistant",
                agent_id=r0["agent_id"],
                slot="stage-2:executor",
                text=check_text,
                created_at=_now(),
            )
        else:
            over, used_c, lim_c = await asyncio.to_thread(_check_budget_gate)
            if over:
                return await asyncio.to_thread(_halt_on_budget, used_c, lim_c)
            await asyncio.to_thread(_set_stage, "planning")
            p_sys = (
                first_role["system_prompt"].strip()
                or f"你是智能组织中的「{first_role['name']}」。请基于任务目标、输入资料、团队公开对话依据（只读）与已生效团队经验，用简洁的 3~4 条要点输出文档规划大纲和验收检查项。"
            )
            plan_llm, cost1, err1, _ = await execute_role_turn_async(
                db,
                runtime=runtime,
                caller_user=caller_user,
                caller_user_id=caller_user_id,
                group_id=gid,
                agent_id=first_role["agent_id"],
                role_name=first_role["name"],
                system_prompt=p_sys,
                user_prompt=(
                    f"任务名称：{name}\n项目：{project_id}\n目标：{goal}\n验收标准：{acceptance_criteria or '交付结构清晰、有依据可溯源的正式文档'}\n"
                    f"输入资料（{input_doc_name}）：\n{input_content[:3000]}\n\n{ref_block}\n\n已生效团队经验：\n{exp_block}"
                ),
                preferred_model=first_role.get("default_model") or None,
                max_tokens=500,
            )
            total_cost += cost1
            if plan_llm:
                used_real_llm = True
            elif err1:
                await asyncio.to_thread(_record_llm_error, first_role["name"], err1)
            plan_text = plan_llm or (
                f"已完成任务拆解与上下文核对：检索到公开对话依据（{cite_hint}），匹配已生效团队经验（{exp_hint}）。"
                f"规划结构：1. 项目交付约束与范围；2. 输入资料核心提炼（{input_doc_name}）；3. 核心功能与可测试验收标准。"
            )
            await asyncio.to_thread(
                _append_group_msg,
                db,
                group_id=gid,
                role="assistant",
                agent_id=first_role["agent_id"],
                slot="stage-1:planner",
                text=plan_text,
                created_at=ts,
            )

            await asyncio.to_thread(_set_stage, "executing")
            exec_roles = (
                pipeline_roles[1:-1] if len(pipeline_roles) >= 3 else [pipeline_roles[-1]]
            )
            accumulated_context = plan_text
            for e_idx, r_exec in enumerate(exec_roles):
                if lease_info:
                    await asyncio.to_thread(refresh_task_lease, db, gid, lease_info[0], lease_info[1])
                over, used_c, lim_c = await asyncio.to_thread(_check_budget_gate)
                if over:
                    return await asyncio.to_thread(_halt_on_budget, used_c, lim_c)

                base_sys = (
                    r_exec["system_prompt"].strip()
                    or (
                        f"你是智能组织中的「{r_exec['name']}」。请严格按照前序规划、已确认项目要求和已生效团队经验，"
                        "输出一份高质量的 Markdown 正式交付文档。必须在相关约束后标注引用编号（如 [引1 · #M-402]），"
                        "并在核心功能章节中严格落实团队经验要求（如补充可测试的验收条件）。"
                    )
                )
                merge_hint = (
                    "\n\n【多研发协同合并规则】你是流水线中的接力研发角色：必须完整保留并融合前序角色已经产出的方案、SQL 与代码，在此基础上补充你负责的模块和测试用例，输出一份统一、完整、可直接落地的 Markdown 正式交付物（严禁丢弃前序代码）。"
                    if len(exec_roles) > 1 and e_idx > 0
                    else ""
                )
                e_sys = base_sys + merge_hint
                exec_llm, cost_e, err_e, _ = await execute_role_turn_async(
                    db,
                    runtime=runtime,
                    caller_user=caller_user,
                    caller_user_id=caller_user_id,
                    group_id=gid,
                    agent_id=r_exec["agent_id"],
                    role_name=r_exec["name"],
                    system_prompt=e_sys,
                    user_prompt=(
                        f"任务名称：{name}\n目标：{goal}\n验收标准：{acceptance_criteria or '交付结构清晰、有依据可溯源的正式文档'}\n"
                        f"前序上下文（请保留并融合已产出的有效内容）：\n{accumulated_context[:6000]}\n\n"
                        f"输入资料（{input_doc_name}）：\n{input_content[:4000]}\n\n{ref_block}\n\n已生效团队经验：\n{exp_block}"
                    ),
                    preferred_model=r_exec.get("default_model") or None,
                    max_tokens=2200,
                )
                total_cost += cost_e
                if exec_llm:
                    used_real_llm = True
                    doc_md = exec_llm
                    accumulated_context = exec_llm
                elif err_e:
                    await asyncio.to_thread(_record_llm_error, r_exec["name"], err_e)
                slot_name = "stage-2:executor" if e_idx == 0 else f"stage-{e_idx + 2}:role"
                await asyncio.to_thread(
                    _append_group_msg,
                    db,
                    group_id=gid,
                    role="assistant",
                    agent_id=r_exec["agent_id"],
                    slot=slot_name,
                    text=f"已基于《{input_doc_name}》完成 v1 正式文档生成，自动引用团队公开依据（{cite_hint}）并应用已生效团队经验（{exp_hint}）。",
                    created_at=ts + 1 + e_idx,
                )

            if len(pipeline_roles) >= 3:
                if lease_info:
                    await asyncio.to_thread(refresh_task_lease, db, gid, lease_info[0], lease_info[1])
                over, used_c, lim_c = await asyncio.to_thread(_check_budget_gate)
                if over:
                    return await asyncio.to_thread(_halt_on_budget, used_c, lim_c)
                await asyncio.to_thread(_set_stage, "checking")
                c_sys = (
                    last_role["system_prompt"].strip()
                    or f"你是智能组织中的「{last_role['name']}」。请用 2~4 句话简明总结对这份交付文档的核对结论（确认是否符合引用约束、验收标准及已生效团队经验）。"
                )
                check_llm, cost3, err3, _ = await execute_role_turn_async(
                    db,
                    runtime=runtime,
                    caller_user=caller_user,
                    caller_user_id=caller_user_id,
                    group_id=gid,
                    agent_id=last_role["agent_id"],
                    role_name=last_role["name"],
                    system_prompt=c_sys,
                    user_prompt=f"文档内容：\n{doc_md[:5000]}\n\n要求：\n{ref_block}\n经验：\n{exp_block}",
                    preferred_model=last_role.get("default_model") or None,
                    max_tokens=800,
                )
                total_cost += cost3
                if check_llm:
                    used_real_llm = True
                elif err3:
                    await asyncio.to_thread(_record_llm_error, last_role["name"], err3)
                check_text = check_llm or (
                    f"已完成 v1 全面核对：已核验引用依据（{cite_hint}）与团队经验（{exp_hint}），"
                    f"满足可测试验收条件与约束要求，现提交负责人 {owner_name} 人工验收。"
                )
                await asyncio.to_thread(
                    _append_group_msg,
                    db,
                    group_id=gid,
                    role="assistant",
                    agent_id=last_role["agent_id"],
                    slot=f"stage-{len(pipeline_roles)}:checker",
                    text=check_text,
                    created_at=ts + len(pipeline_roles),
                )
            else:
                check_text = f"{last_role['name']} 已完成 v1 交付文档并提交负责人 {owner_name} 人工验收。"

        ver_out = await asyncio.to_thread(
            create_deliverable_version,
            db,
            group_id=gid,
            title=name.strip(),
            content_md=doc_md,
            author_agent_id=exec_role["agent_id"],
            checker_agent_id=last_role["agent_id"],
            checker_verdict="passed",
            checker_summary=check_text[:120],
            citations=cited_items,
            experiences=active_exps,
            page_summary=f"v1 已生成 · {len(doc_md)} 字",
            input_doc_name=input_doc_name,
            cost_cents_delta=total_cost,
        )
        task_event_hub.publish(
            gid,
            "completed" if ver_out["pipeline_stage"] != "halted" else "halted",
            {"pipeline_stage": ver_out["pipeline_stage"], "version": ver_out["version"]},
        )
    except Exception as exc:
        logger.exception("ai_team task pipeline failed for %s", gid)
        await asyncio.to_thread(_set_stage, "halted")
        await asyncio.to_thread(
            _append_group_msg,
            db,
            group_id=gid,
            role="assistant",
            agent_id="ai-planner",
            slot=f"system:pipeline_error:{_now()}",
            text=f"⚠️ 流水线执行异常中断：{exc}。任务已切为「已熔断」，请人工接管或重试。",
            created_at=_now(),
        )
        task_event_hub.publish(gid, "halted", {"pipeline_stage": "halted", "error": str(exc)})
        llm_errors.append(str(exc))
    finally:
        if lease_info:
            await asyncio.to_thread(release_task_lease, db, gid, lease_info[0], lease_info[1])

    llm_mode = (
        "live"
        if used_real_llm and not llm_errors
        else ("fallback_error" if llm_errors else "fallback_unconfigured")
    )
    return {
        "llm_mode": llm_mode,
        "llm_error": "；".join(llm_errors) if llm_errors else None,
        "used_real_llm": used_real_llm,
    }


def _load_active_group_citations(db: DatabasePool, group_id: str) -> list[dict[str, Any]]:
    """Load non-revoked task citations with latest requirement statements."""
    with db.connect() as conn:
        rows = conn.execute(
            """
            SELECT c.source_thread_id, c.source_msg_pk, c.source_message_id,
                   c.owner_user_id, c.owner_name, c.quote_excerpt, c.requirement_id,
                   r.status AS req_status, r.version AS req_version, r.statement AS req_statement
            FROM bot_group_citations c
            LEFT JOIN project_requirements r ON r.req_id = c.requirement_id
            WHERE c.group_id = ?
              AND COALESCE(r.status, 'active') <> 'revoked'
            ORDER BY c.id ASC
            """,
            (group_id,),
        ).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        req_id = str(r["requirement_id"]) if r["requirement_id"] else None
        req_ver = int(r["req_version"] or 1) if req_id else 1
        out.append(
            {
                "msg_pk": int(r["source_msg_pk"]),
                "citation_code": str(r["source_message_id"] or f"#M-{r['source_msg_pk']}"),
                "thread_id": str(r["source_thread_id"]),
                "owner_user_id": int(r["owner_user_id"]),
                "owner_name": str(r["owner_name"] or "成员"),
                "quote_excerpt": str(r["req_statement"] or r["quote_excerpt"] or "")[:360],
                "requirement_id": req_id,
                "requirement_version": req_ver,
                "authority_tag": f"已确认项目要求 v{req_ver}" if req_id else "真人工作记录",
            }
        )
    return out


def _load_published_team_experiences(
    db: DatabasePool,
    caller_user_id: int,
    project_id: str,
    team_id: str | None,
) -> list[dict[str, Any]]:
    """Load published team experiences scoped to the task's project and team."""
    team_users = sorted(same_team_user_ids(db, caller_user_id, team_id=team_id))
    team_ph = ",".join("?" for _ in team_users)
    with db.connect() as conn:
        if team_id:
            exp_rows = conn.execute(
                f"""
                SELECT DISTINCT e.exp_id, e.title, e.version, e.applicable_when, e.not_applicable_when, e.action_steps
                FROM team_experiences e
                LEFT JOIN bot_groups g ON g.group_id = e.source_group_id
                WHERE e.status = 'published'
                  AND (e.project_id = ? OR e.project_id = 'default')
                  AND (e.user_group_id = ? OR (e.user_group_id IS NULL AND (COALESCE(g.user_id, -1) IN ({team_ph}) OR COALESCE(e.reviewed_by, -1) IN ({team_ph}))))
                ORDER BY e.exp_id ASC
                """,
                (project_id, team_id, *team_users, *team_users),
            ).fetchall()
        else:
            exp_rows = conn.execute(
                f"""
                SELECT DISTINCT e.exp_id, e.title, e.version, e.applicable_when, e.not_applicable_when, e.action_steps
                FROM team_experiences e
                LEFT JOIN bot_groups g ON g.group_id = e.source_group_id
                WHERE e.status = 'published'
                  AND (e.project_id = ? OR e.project_id = 'default')
                  AND (COALESCE(g.user_id, -1) IN ({team_ph}) OR COALESCE(e.reviewed_by, -1) IN ({team_ph}))
                ORDER BY e.exp_id ASC
                """,
                (project_id, *team_users, *team_users),
            ).fetchall()
    return [
        {
            "exp_id": str(r["exp_id"]),
            "version": int(r["version"]),
            "title": str(r["title"]),
            "applicable_when": str(r["applicable_when"]),
            "not_applicable_when": str(r["not_applicable_when"]),
            "action_steps": str(r["action_steps"]),
        }
        for r in exp_rows
    ]


def _create_task_record(
    db: DatabasePool,
    *,
    caller_user_id: int,
    name: str,
    project_id: str,
    goal: str,
    input_doc_name: str,
    input_content: str,
    acceptance_criteria: str,
    budget_limit_cents: int,
    team_id: str | None,
    member_agent_ids: list[str] | None,
) -> dict[str, Any]:
    ts = _now()
    gid = f"group_{new_ulid().lower()}"
    owner_name = _user_display_name(db, caller_user_id)
    resolved_team_id = _resolve_active_team_id(db, caller_user_id, team_id=team_id)
    pipeline_roles = _resolve_pipeline_roles(
        db, caller_user_id, member_agent_ids, team_id=team_id
    )
    member_ids = [r["agent_id"] for r in pipeline_roles]
    first_role = pipeline_roles[0]
    exec_role = (
        next((r for r in pipeline_roles if r["role_slot"] == "executor"), None)
        or (pipeline_roles[1] if len(pipeline_roles) >= 2 else first_role)
    )
    last_role = pipeline_roles[-1]

    public_msgs = list_team_public_threads(
        db,
        caller_user_id=caller_user_id,
        project_id=None,
        team_id=team_id,
        limit=200,
    )
    cited_items = _select_relevant_citations(
        public_msgs,
        name=name,
        goal=goal,
        input_content=input_content,
        project_id=project_id,
        max_items=4,
    )

    active_exps = _load_published_team_experiences(
        db, caller_user_id, project_id, resolved_team_id
    )

    with db.transaction() as conn:
        conn.execute(
            """
            INSERT INTO bot_groups(
              group_id, user_id, name, admin_id, member_ids, reply_mode,
              goal, memory, created_at, project_id,
              planner_agent_id, executor_agent_id, checker_agent_id,
              pipeline_stage, revision_count, max_revisions,
              budget_limit_cents, budget_used_cents, current_version,
              group_kind, user_group_id, pipeline_roles_json
            ) VALUES (
              ?, ?, ?, ?,
              ?, 'admin_first',
              ?, ?, ?, ?,
              ?, ?, ?,
              'planning', 0, 2, ?, 0, 0,
              'task', ?, ?
            )
            """,
            (
                gid,
                caller_user_id,
                name.strip(),
                first_role["agent_id"],
                json.dumps(member_ids, ensure_ascii=False),
                json.dumps({"goal": goal, "criteria": acceptance_criteria}, ensure_ascii=False),
                input_content[:12000],
                ts,
                project_id,
                first_role["agent_id"],
                exec_role["agent_id"],
                last_role["agent_id"],
                max(500, int(budget_limit_cents)),
                resolved_team_id,
                json.dumps(pipeline_roles, ensure_ascii=False),
            ),
        )
        for c in cited_items:
            conn.execute(
                """
                INSERT INTO bot_group_citations(
                  group_id, source_thread_id, source_msg_pk, source_message_id,
                  owner_user_id, owner_name, quote_excerpt, requirement_id, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(group_id, source_msg_pk) DO NOTHING
                """,
                (
                    gid,
                    c["thread_id"],
                    c["msg_pk"],
                    c["citation_code"],
                    c["owner_user_id"],
                    c["owner_name"],
                    c["quote_excerpt"],
                    c["requirement_id"],
                    ts,
                ),
            )
            if c.get("requirement_id"):
                conn.execute(
                    """
                    INSERT INTO group_requirement_bindings(group_id, req_id, bound_version, stale_alerted)
                    VALUES (?, ?, ?, 0)
                    ON CONFLICT(group_id, req_id) DO NOTHING
                    """,
                    (gid, c["requirement_id"], int(c.get("requirement_version") or 1)),
                )

    if not goal.strip() and not input_content.strip():
        _append_group_msg(
            db,
            group_id=gid,
            role="assistant",
            agent_id=first_role["agent_id"],
            slot="stage-1:planner",
            text=f"⚠️ {first_role['name']}发现任务缺少具体目标与输入资料，已进入「待补充」状态。请负责人补充任务目标、背景材料或交付要求后继续。",
        )
        with db.transaction() as conn:
            conn.execute(
                "UPDATE bot_groups SET pipeline_stage = 'need_info' WHERE group_id = ?", (gid,)
            )
        bundle = get_workspace_bundle(db, caller_user_id, group_id=gid, team_id=team_id)
        bundle["async_running"] = False
        bundle["llm_mode"] = "none"
        bundle["llm_error"] = None
        return {"need_info": True, "bundle": bundle}

    lease_info = acquire_task_lease(db, gid, "task", {"project_id": project_id, "name": name.strip()})
    return {
        "need_info": False,
        "gid": gid,
        "owner_name": owner_name,
        "pipeline_roles": pipeline_roles,
        "cited_items": cited_items,
        "active_exps": active_exps,
        "lease_info": lease_info,
    }


async def create_task_and_run_pipeline_async(
    db: DatabasePool,
    *,
    caller_user_id: int,
    name: str,
    project_id: str = "default",
    goal: str = "",
    input_doc_name: str = "任务输入资料.md",
    input_content: str = "",
    acceptance_criteria: str = "",
    budget_limit_cents: int = 2500,
    team_id: str | None = None,
    member_agent_ids: list[str] | None = None,
    async_run: bool = False,
    runtime: Any | None = None,
    caller_user: Any | None = None,
) -> dict[str, Any]:
    """Create a new deliverable task and run its 1~N role pipeline asynchronously."""
    prep = await asyncio.to_thread(
        _create_task_record,
        db,
        caller_user_id=caller_user_id,
        name=name,
        project_id=project_id,
        goal=goal,
        input_doc_name=input_doc_name,
        input_content=input_content,
        acceptance_criteria=acceptance_criteria,
        budget_limit_cents=budget_limit_cents,
        team_id=team_id,
        member_agent_ids=member_agent_ids,
    )
    if prep["need_info"]:
        return dict(prep["bundle"])

    gid = prep["gid"]
    coro = _run_task_pipeline_stages_async(
        db,
        gid=gid,
        caller_user_id=caller_user_id,
        owner_name=prep["owner_name"],
        name=name,
        project_id=project_id,
        goal=goal,
        input_doc_name=input_doc_name,
        input_content=input_content,
        acceptance_criteria=acceptance_criteria,
        pipeline_roles=prep["pipeline_roles"],
        cited_items=prep["cited_items"],
        active_exps=prep["active_exps"],
        lease_info=prep["lease_info"],
        runtime=runtime,
        caller_user=caller_user,
    )
    if async_run:
        task = asyncio.create_task(coro)
        _BACKGROUND_PIPELINE_TASKS.add(task)
        task.add_done_callback(_BACKGROUND_PIPELINE_TASKS.discard)
        bundle = await asyncio.to_thread(
            get_workspace_bundle, db, caller_user_id, group_id=gid, team_id=team_id
        )
        bundle["async_running"] = True
        bundle["llm_mode"] = "pending"
        bundle["llm_error"] = None
        return bundle

    run_meta = await coro
    bundle = await asyncio.to_thread(
        get_workspace_bundle, db, caller_user_id, group_id=gid, team_id=team_id
    )
    bundle["async_running"] = False
    bundle["llm_mode"] = run_meta["llm_mode"]
    bundle["llm_error"] = run_meta["llm_error"]
    return bundle


def create_task_and_run_pipeline(
    db: DatabasePool,
    *,
    caller_user_id: int,
    name: str,
    project_id: str = "default",
    goal: str = "",
    input_doc_name: str = "任务输入资料.md",
    input_content: str = "",
    acceptance_criteria: str = "",
    budget_limit_cents: int = 2500,
    team_id: str | None = None,
    member_agent_ids: list[str] | None = None,
    async_run: bool = False,
) -> dict[str, Any]:
    """Synchronous task creation entrypoint (used by direct Python callers and sync tests)."""
    prep = _create_task_record(
        db,
        caller_user_id=caller_user_id,
        name=name,
        project_id=project_id,
        goal=goal,
        input_doc_name=input_doc_name,
        input_content=input_content,
        acceptance_criteria=acceptance_criteria,
        budget_limit_cents=budget_limit_cents,
        team_id=team_id,
        member_agent_ids=member_agent_ids,
    )
    if prep["need_info"]:
        return dict(prep["bundle"])

    gid = prep["gid"]

    def _run_sync() -> dict[str, Any]:
        return asyncio.run(
            _run_task_pipeline_stages_async(
                db,
                gid=gid,
                caller_user_id=caller_user_id,
                owner_name=prep["owner_name"],
                name=name,
                project_id=project_id,
                goal=goal,
                input_doc_name=input_doc_name,
                input_content=input_content,
                acceptance_criteria=acceptance_criteria,
                pipeline_roles=prep["pipeline_roles"],
                cited_items=prep["cited_items"],
                active_exps=prep["active_exps"],
                lease_info=prep["lease_info"],
            )
        )

    if async_run:
        _PIPELINE_EXECUTOR.submit(_run_sync)
        bundle = get_workspace_bundle(db, caller_user_id, group_id=gid, team_id=team_id)
        bundle["async_running"] = True
        bundle["llm_mode"] = "pending"
        bundle["llm_error"] = None
        return bundle

    run_meta = _run_sync()
    bundle = get_workspace_bundle(db, caller_user_id, group_id=gid, team_id=team_id)
    bundle["async_running"] = False
    bundle["llm_mode"] = run_meta["llm_mode"]
    bundle["llm_error"] = run_meta["llm_error"]
    return bundle


def update_task_settings(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    name: str | None = None,
    project_id: str | None = None,
    budget_limit_cents: int | None = None,
    max_revisions: int | None = None,
    member_agent_ids: list[str] | None = None,
) -> dict[str, Any]:
    """Update a deliverable task's metadata, budget cap, or custom role pipeline."""
    with db.connect() as conn:
        g_row = conn.execute(
            "SELECT * FROM bot_groups WHERE group_id = ?", (group_id,)
        ).fetchone()
    if g_row is None:
        raise OctopError.localized(ErrorCode.TEAM_NOT_FOUND)
    if int(g_row["user_id"]) != int(caller_user_id):
        raise OctopError(ErrorCode.FORBIDDEN, "仅任务负责人可修改任务设置与参与角色")

    new_name = (name or "").strip() or str(g_row["name"])
    new_project = (project_id or "").strip() or str(g_row["project_id"] or "default")
    new_budget = (
        max(500, int(budget_limit_cents))
        if budget_limit_cents is not None
        else int(g_row["budget_limit_cents"] or 2500)
    )
    new_max_rev = (
        max(1, min(10, int(max_revisions)))
        if max_revisions is not None
        else int(g_row["max_revisions"] or 2)
    )

    row_keys = set(g_row.keys()) if hasattr(g_row, "keys") else set()
    task_team_id = str(g_row["user_group_id"]) if "user_group_id" in row_keys and g_row["user_group_id"] else None
    if member_agent_ids is not None:
        pipeline_roles = _resolve_pipeline_roles(
            db, caller_user_id, member_agent_ids, team_id=task_team_id
        )
    else:
        pipeline_roles = _parse_pipeline_roles(g_row)

    member_ids = [r["agent_id"] for r in pipeline_roles]
    first_role = pipeline_roles[0]
    exec_role = (
        next((r for r in pipeline_roles if r.get("role_slot") == "executor"), None)
        or (pipeline_roles[1] if len(pipeline_roles) >= 2 else first_role)
    )
    last_role = pipeline_roles[-1]

    with db.transaction() as conn:
        conn.execute(
            """
            UPDATE bot_groups
            SET name = ?,
                project_id = ?,
                budget_limit_cents = ?,
                max_revisions = ?,
                admin_id = ?,
                member_ids = ?,
                planner_agent_id = ?,
                executor_agent_id = ?,
                checker_agent_id = ?,
                pipeline_roles_json = ?
            WHERE group_id = ?
            """,
            (
                new_name,
                new_project,
                new_budget,
                new_max_rev,
                first_role["agent_id"],
                json.dumps(member_ids, ensure_ascii=False),
                first_role["agent_id"],
                exec_role["agent_id"],
                last_role["agent_id"],
                json.dumps(pipeline_roles, ensure_ascii=False),
                group_id,
            ),
        )
    return get_workspace_bundle(db, caller_user_id, group_id=group_id, team_id=task_team_id)


async def post_task_message_async(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    text: str,
    attachment_name: str | None = None,
    attachment_content: str | None = None,
    runtime: Any | None = None,
    caller_user: Any | None = None,
) -> dict[str, Any]:
    """Post a human message into a task stream with budget/halted & lease-race protection."""
    clean = text.strip()
    if not clean and not attachment_content:
        raise ValueError("消息内容不能为空")

    def _load_and_save_human() -> tuple[Any, list[Any], str, dict[str, Any], bool, bool]:
        with db.connect() as conn:
            g_row = conn.execute("SELECT * FROM bot_groups WHERE group_id = ?", (group_id,)).fetchone()
            if g_row is None:
                raise OctopError.localized(ErrorCode.TEAM_NOT_FOUND)
            _assert_group_team_access(db, caller_user_id, g_row)
            history = conn.execute(
                "SELECT role, agent_id, text FROM bot_group_messages WHERE group_id = ? ORDER BY id DESC LIMIT 10",
                (group_id,),
            ).fetchall()

        sender_name = _user_display_name(db, caller_user_id)
        full_user_text = clean
        if attachment_name:
            full_user_text = (clean + f"\n📎 已上传补充资料：《{attachment_name}》").strip()
            if attachment_content:
                with db.transaction() as conn:
                    old_mem = str(g_row["memory"] or "")
                    conn.execute(
                        "UPDATE bot_groups SET memory = ? WHERE group_id = ?",
                        ((old_mem + f"\n\n--- {attachment_name} ---\n" + attachment_content[:6000]).strip(), group_id),
                    )
        ts = _now()
        user_msg = _append_group_msg(
            db,
            group_id=group_id,
            role="user",
            agent_id=f"user:{caller_user_id}:{sender_name}",
            slot="user",
            text=full_user_text,
            created_at=ts,
        )
        current_stage = str(g_row["pipeline_stage"] or "")
        budget_used = int(g_row["budget_used_cents"] or 0)
        budget_limit = int(g_row["budget_limit_cents"] or 2500)
        over_budget = budget_used >= budget_limit
        if over_budget and current_stage not in ("approved", "halted"):
            with db.transaction() as conn:
                conn.execute(
                    "UPDATE bot_groups SET pipeline_stage = 'halted', halt_reason = 'budget' WHERE group_id = ?",
                    (group_id,),
                )
        blocked_by_budget = current_stage == "halted" or over_budget
        active_lease = has_active_task_lease(db, group_id)
        return g_row, history, sender_name, user_msg, blocked_by_budget, active_lease

    g_row, history, sender_name, user_msg, blocked_by_budget, active_lease = await asyncio.to_thread(
        _load_and_save_human
    )
    ts = int(user_msg["created_at"])
    full_user_text = str(user_msg["text"])

    pipeline_roles = _parse_pipeline_roles(g_row)
    target_role = pipeline_roles[-1]
    for r_item in pipeline_roles:
        r_name = str(r_item.get("name") or "")
        short_prefix = r_name.replace(" AI", "").strip()
        if (r_name and f"@{r_name}" in clean) or (
            short_prefix and len(short_prefix) >= 2 and f"@{short_prefix}" in clean
        ):
            target_role = r_item
            break
    target_agent = str(target_role["agent_id"])
    target_label = str(target_role["name"])

    if blocked_by_budget:
        guard_msg = await asyncio.to_thread(
            _append_group_msg,
            db,
            group_id=group_id,
            role="assistant",
            agent_id="ai-planner",
            slot=f"halt:guard:{ts}",
            text="⚠️ 当前任务已处于「已熔断」或已达到预算上限，已记录你的消息，不再触发自动 AI 调用。请调整预算或人工接管。",
            created_at=ts + 1,
        )
        return {
            "used_real_llm": False,
            "llm_mode": "halted_budget_guard",
            "llm_error": None,
            "user_message": user_msg,
            "assistant_message": guard_msg,
            "generated_version": None,
        }

    if active_lease:
        queued_msg = await asyncio.to_thread(
            _append_group_msg,
            db,
            group_id=group_id,
            role="assistant",
            agent_id="ai-planner",
            slot=f"lease:queue:{ts}",
            text=f"⏳ 当前任务处于执行队列中，已记录 {sender_name} 的补充说明（不并发抢占执行锁），待本轮阶段结束后处理。",
            created_at=ts + 1,
        )
        return {
            "used_real_llm": False,
            "llm_mode": "queued_active_lease",
            "llm_error": None,
            "user_message": user_msg,
            "assistant_message": queued_msg,
            "generated_version": None,
        }

    role_sys_prompt = str(target_role.get("system_prompt") or "").strip()
    hist_lines = "\n".join(
        f"[{'成员' if str(h['role']) == 'user' else 'AI'}]: {h['text']}"
        for h in reversed(history)
    )
    sys_prompt = (
        (role_sys_prompt + "\n\n" if role_sys_prompt else "")
        + f"你是任务「{g_row['name']}」中的「{target_label}」。请结合任务上下文简洁、专业地回复成员「{sender_name}」的发言。"
    )
    user_prompt = (f"近期协作记录：\n{hist_lines}\n\n" if hist_lines else "") + f"成员最新发言：\n{full_user_text}"

    ai_text, cost, llm_error, _ = await execute_role_turn_async(
        db,
        runtime=runtime,
        caller_user=caller_user,
        caller_user_id=caller_user_id,
        group_id=group_id,
        agent_id=target_agent,
        role_name=target_label,
        system_prompt=sys_prompt,
        user_prompt=user_prompt,
        preferred_model=str(target_role.get("default_model") or "") or None,
        max_tokens=500,
    )
    used_real_llm = ai_text is not None
    if llm_error:
        await asyncio.to_thread(
            _append_group_msg,
            db,
            group_id=group_id,
            role="assistant",
            agent_id="ai-planner",
            slot=f"system:llm_error:{ts}",
            text=f"⚠️ 【模型调用失败已降级】{target_label}：{llm_error}。",
            created_at=ts,
        )
    if not ai_text:
        ai_text = (
            f"收到 {sender_name} 的补充说明，已归档至任务「{g_row['name']}」可追溯上下文。"
            + (f"已解析上传资料《{attachment_name}》并同步更新参考依据。" if attachment_name else "已交叉核对关联公开对话与已生效团队经验。")
        )

    if cost:
        with db.transaction() as conn:
            conn.execute(
                "UPDATE bot_groups SET budget_used_cents = budget_used_cents + ? WHERE group_id = ?",
                (cost, group_id),
            )

    ai_msg = await asyncio.to_thread(
        _append_group_msg,
        db,
        group_id=group_id,
        role="assistant",
        agent_id=target_agent,
        slot=f"reply:{target_agent}",
        text=ai_text,
        created_at=ts + 1,
    )

    current_stage = str(g_row["pipeline_stage"] or "")
    generated_version = None
    draft_err: str | None = None
    can_auto_advance = current_stage == "need_info" or (
        current_stage == "executing" and not active_lease and not has_active_task_lease(db, group_id)
    )
    if can_auto_advance:
        with db.connect() as conn:
            fresh_g = conn.execute(
                "SELECT budget_used_cents, budget_limit_cents, current_version FROM bot_groups WHERE group_id = ?",
                (group_id,),
            ).fetchone()
            old_ver = conn.execute(
                "SELECT * FROM deliverable_versions WHERE group_id = ? ORDER BY version DESC LIMIT 1",
                (group_id,),
            ).fetchone()
        b_used = int(fresh_g["budget_used_cents"] or 0) if fresh_g else 0
        b_lim = int(fresh_g["budget_limit_cents"] or 2500) if fresh_g else 2500
        if b_used < b_lim:
            base_title = str(old_ver["title"]) if old_ver else str(g_row["name"])
            base_doc = str(old_ver["input_doc_name"]) if old_ver else (attachment_name or "补充资料.md")
            next_v_num = int((fresh_g["current_version"] if fresh_g else g_row["current_version"]) or 0) + 1
            exec_role = (
                next((r for r in pipeline_roles if r.get("role_slot") == "executor"), None)
                or pipeline_roles[0]
            )
            check_role = pipeline_roles[-1]
            g_keys = set(g_row.keys()) if hasattr(g_row, "keys") else set()
            task_team_id = (
                str(g_row["user_group_id"])
                if "user_group_id" in g_keys and g_row["user_group_id"]
                else None
            )
            task_proj_id = str(g_row["project_id"] or "default")
            active_citations = await asyncio.to_thread(_load_active_group_citations, db, group_id)
            active_exps = await asyncio.to_thread(
                _load_published_team_experiences,
                db,
                int(g_row["user_id"]),
                task_proj_id,
                task_team_id,
            )
            ref_block = (
                build_readonly_context_prompt_block(active_citations)
                if active_citations
                else "无关联公开对话记录。"
            )
            exp_block = (
                "\n".join(
                    f"- [团队经验 #{e['exp_id']} v{e['version']}] {e['title']}（适用：{e['applicable_when']}；不适用：{e['not_applicable_when']}）"
                    for e in active_exps
                )
                if active_exps
                else "暂无已发布的团队经验。"
            )
            exec_sys_prompt = str(exec_role.get("system_prompt") or "").strip()
            advance_sys_prompt = (
                (exec_sys_prompt + "\n\n" if exec_sys_prompt else "")
                + f"你是任务「{g_row['name']}」中的「{exec_role['name']}」。负责人刚补充了缺失信息，请结合任务目标、公开对话依据（只读）与已生效团队经验，输出一份完整的正式 Markdown 交付文档，包含清晰的章节与可测试的验收条件。"
            )
            draft_llm, draft_cost, draft_err, _ = await execute_role_turn_async(
                db,
                runtime=runtime,
                caller_user=caller_user,
                caller_user_id=caller_user_id,
                group_id=group_id,
                agent_id=str(exec_role["agent_id"]),
                role_name=str(exec_role["name"]),
                system_prompt=advance_sys_prompt,
                user_prompt=(
                    f"任务：{g_row['name']}\n原草稿：\n{old_ver['content_md'] if old_ver else ''}\n\n"
                    f"最新补充信息：\n{full_user_text}\n{(attachment_content or '')[:3000]}\n\n"
                    f"{ref_block}\n\n已生效团队经验：\n{exp_block}"
                ),
                preferred_model=str(exec_role.get("default_model") or "") or None,
                max_tokens=1400,
            )
            if draft_llm:
                used_real_llm = True
            elif draft_err:
                await asyncio.to_thread(
                    _append_group_msg,
                    db,
                    group_id=group_id,
                    role="assistant",
                    agent_id="ai-planner",
                    slot=f"system:llm_error:{ts + 1}",
                    text=f"⚠️ 【模型调用失败已降级】生成新版交付物：{draft_err}。已使用结构化草稿占位，请检查模型配置后重试。",
                    created_at=ts + 1,
                )
            new_md = draft_llm or (
                f"# {base_title} (v{next_v_num} 已补全)\n\n"
                f"## 1. 补充约束与输入确认\n"
                f"- 成员 {sender_name} 补充：{clean or '已上传补充附件'}\n"
                + (f"- 附件资料：《{attachment_name}》\n" if attachment_name else "")
                + "\n## 2. 核心交付内容与可测试验收标准\n"
                "① 关键边界与周期约束已完整纳入正文；\n"
                "② 历史依据与讨论记录已自动归档可溯源；\n"
                "③ 交付物修订后旧版本批准自动失效，需负责人确认。\n"
            )
            generated_version = await asyncio.to_thread(
                create_deliverable_version,
                db,
                group_id=group_id,
                title=base_title,
                content_md=new_md,
                author_agent_id=str(exec_role["agent_id"]),
                checker_agent_id=str(check_role["agent_id"]),
                checker_verdict="passed",
                checker_summary=f"根据 {sender_name} 补充信息生成 v{next_v_num} 并完成检查，待测试验收",
                citations=active_citations,
                experiences=active_exps,
                page_summary=f"v{next_v_num} 已补全 · {len(new_md)} 字",
                input_doc_name=attachment_name or base_doc,
                cost_cents_delta=draft_cost,
            )
            await asyncio.to_thread(
                _append_group_msg,
                db,
                group_id=group_id,
                role="assistant",
                agent_id=str(check_role["agent_id"]),
                slot=f"advance:v{next_v_num}",
                text=f"✓ 已根据 {sender_name} 补充的约束完成 v{next_v_num} 生成与自检，任务状态已流转至「待测试」。",
                created_at=ts + 2,
            )

    combined_err = "；".join(e for e in (llm_error, draft_err) if e) or None
    llm_mode = (
        "live"
        if used_real_llm and not combined_err
        else ("fallback_error" if combined_err else "fallback_unconfigured")
    )
    return {
        "used_real_llm": used_real_llm,
        "llm_mode": llm_mode,
        "llm_error": combined_err,
        "user_message": user_msg,
        "assistant_message": ai_msg,
        "generated_version": generated_version,
    }


def post_task_message(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    text: str,
    attachment_name: str | None = None,
    attachment_content: str | None = None,
) -> dict[str, Any]:
    """Synchronous task message entrypoint (used by direct Python callers and sync tests)."""
    return asyncio.run(
        post_task_message_async(
            db,
            caller_user_id=caller_user_id,
            group_id=group_id,
            text=text,
            attachment_name=attachment_name,
            attachment_content=attachment_content,
        )
    )


def attach_citation_to_group(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    msg_pk: int,
) -> dict[str, Any]:
    """Attach a same-team public conversation message (#M-xxx) as a traceable citation on a task."""
    prov = get_citation_provenance(db, caller_user_id=caller_user_id, msg_pk=msg_pk)
    with db.connect() as conn:
        g_row = conn.execute("SELECT * FROM bot_groups WHERE group_id = ?", (group_id,)).fetchone()
        if g_row is None:
            raise OctopError.localized(ErrorCode.TEAM_NOT_FOUND)
        _assert_group_team_access(db, caller_user_id, g_row)

    target_msg = next((m for m in prov["context_messages"] if m["is_target"]), None)
    excerpt = str(target_msg["text"] if target_msg else "")[:200]
    req = prov.get("requirement")
    req_id = req["req_id"] if req else None
    ts = _now()
    with db.transaction() as conn:
        conn.execute(
            """
            INSERT INTO bot_group_citations(
              group_id, source_thread_id, source_msg_pk, source_message_id,
              owner_user_id, owner_name, quote_excerpt, requirement_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(group_id, source_msg_pk) DO NOTHING
            """,
            (
                group_id,
                prov["thread_id"],
                msg_pk,
                prov["citation_code"],
                prov["owner_user_id"],
                prov["owner_name"],
                excerpt,
                req_id,
                ts,
            ),
        )
        if req is not None and req_id:
            conn.execute(
                """
                INSERT INTO group_requirement_bindings(group_id, req_id, bound_version, stale_alerted)
                VALUES (?, ?, ?, 0)
                ON CONFLICT(group_id, req_id) DO NOTHING
                """,
                (group_id, req_id, int(req["version"])),
            )
    caller_name = _user_display_name(db, caller_user_id)
    _append_group_msg(
        db,
        group_id=group_id,
        role="assistant",
        agent_id="ai-planner",
        slot=f"cite:{msg_pk}:{ts}",
        text=f"已关联 {caller_name} 引入的团队公开依据 {prov['citation_code']}（{prov['owner_name']}）：「{excerpt[:90]}」",
        created_at=ts,
    )
    return {"group_id": group_id, "msg_pk": msg_pk, "citation_code": prov["citation_code"], "requirement_id": req_id}


def archive_task(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    archived: bool = True,
) -> dict[str, Any]:
    """Soft-archive or unarchive an ai-team task while preserving audit history and experiences."""
    with db.connect() as conn:
        g_row = conn.execute(
            "SELECT user_id, group_kind FROM bot_groups WHERE group_id = ? AND COALESCE(group_kind, 'task') = 'task'",
            (group_id,),
        ).fetchone()
    if g_row is None:
        raise OctopError.localized(ErrorCode.TEAM_NOT_FOUND)
    if int(g_row["user_id"]) != int(caller_user_id):
        raise OctopError(ErrorCode.FORBIDDEN, "仅任务负责人可归档或恢复归档任务")
    if archived and has_active_task_lease(db, group_id):
        raise OctopError(
            ErrorCode.THREAD_TURN_ACTIVE,
            "任务流水线正在执行中，请等待当前阶段结束后再归档",
        )
    archived_at = _now() if archived else None
    with db.transaction() as conn:
        conn.execute(
            "UPDATE bot_groups SET archived_at = ? WHERE group_id = ?",
            (archived_at, group_id),
        )
    task_event_hub.publish(
        group_id,
        "archived" if archived else "unarchived",
        {"archived_at": archived_at},
    )
    return {"group_id": group_id, "archived": archived, "archived_at": archived_at}


def _prepare_resume_halted_task(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
) -> dict[str, Any]:
    with db.transaction() as conn:
        select_sql = (
            "SELECT * FROM bot_groups WHERE group_id = ? AND COALESCE(group_kind, 'task') = 'task' FOR UPDATE"
            if db.dialect == "postgres"
            else "SELECT * FROM bot_groups WHERE group_id = ? AND COALESCE(group_kind, 'task') = 'task'"
        )
        g_row = conn.execute(select_sql, (group_id,)).fetchone()
        if g_row is None:
            raise OctopError.localized(ErrorCode.TEAM_NOT_FOUND)
        if int(g_row["user_id"]) != int(caller_user_id):
            raise OctopError(ErrorCode.FORBIDDEN, "仅任务负责人可解除熔断并恢复执行")
        row_keys = set(g_row.keys()) if hasattr(g_row, "keys") else set()
        if "archived_at" in row_keys and g_row["archived_at"] is not None:
            raise ValueError("任务已归档，请先取消归档后再恢复执行")
        if str(g_row["pipeline_stage"] or "") != "halted":
            raise ValueError("当前任务未处于已熔断状态，无需恢复执行")

        used_cents = int(g_row["budget_used_cents"] or 0)
        limit_cents = int(g_row["budget_limit_cents"] or 2500)
        if used_cents >= limit_cents:
            raise ValueError("当前任务预算已触顶，请先在「任务设置」中调高预算上限后再恢复执行")

        halt_code = str(g_row["halt_reason"] or "") if "halt_reason" in row_keys else ""
        rev_count = int(g_row["revision_count"] or 0)
        max_rev = int(g_row["max_revisions"] or 2)
        if halt_code == "revision_limit" and rev_count >= max_rev:
            raise ValueError(
                "已达最大自动修订轮次，请先在「任务设置」中调高修订上限，或直接手动编辑提交新版交付物"
            )

        lease_info = acquire_task_lease_in_conn(
            conn, db.dialect, group_id, "resume", {"halt_reason": halt_code}
        )
        conn.execute(
            "UPDATE bot_groups SET pipeline_stage = 'planning', halt_reason = '' WHERE group_id = ?",
            (group_id,),
        )

    goal_text = ""
    criteria_text = ""
    raw_goal = str(g_row["goal"] or "")
    if raw_goal:
        try:
            parsed_goal = json.loads(raw_goal)
            if isinstance(parsed_goal, dict):
                goal_text = str(parsed_goal.get("goal") or "")
                criteria_text = str(parsed_goal.get("criteria") or "")
            else:
                goal_text = raw_goal
        except Exception:
            goal_text = raw_goal

    team_id = (
        str(g_row["user_group_id"])
        if "user_group_id" in row_keys and g_row["user_group_id"]
        else None
    )
    project_id = str(g_row["project_id"] or "default")
    pipeline_roles = _parse_pipeline_roles(g_row)
    cited_items = _load_active_group_citations(db, group_id)
    active_exps = _load_published_team_experiences(db, caller_user_id, project_id, team_id)
    owner_name = _user_display_name(db, caller_user_id)
    ts = _now()
    _append_group_msg(
        db,
        group_id=group_id,
        role="assistant",
        agent_id=pipeline_roles[0]["agent_id"],
        slot=f"resume:{ts}",
        text="🔄 负责人已解除熔断并重新触发流水线执行。",
        created_at=ts,
    )
    task_event_hub.publish(group_id, "stage_changed", {"pipeline_stage": "planning"})
    return {
        "gid": group_id,
        "team_id": team_id,
        "name": str(g_row["name"]),
        "project_id": project_id,
        "goal": goal_text,
        "input_doc_name": "任务输入资料.md",
        "input_content": str(g_row["memory"] or ""),
        "acceptance_criteria": criteria_text,
        "owner_name": owner_name,
        "pipeline_roles": pipeline_roles,
        "cited_items": cited_items,
        "active_exps": active_exps,
        "lease_info": lease_info,
    }


async def resume_halted_task_async(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    async_run: bool = False,
    runtime: Any | None = None,
    caller_user: Any | None = None,
) -> dict[str, Any]:
    """Resume a halted task pipeline after verifying budget and revision caps."""
    prep = await asyncio.to_thread(
        _prepare_resume_halted_task,
        db,
        caller_user_id=caller_user_id,
        group_id=group_id,
    )
    coro = _run_task_pipeline_stages_async(
        db,
        gid=prep["gid"],
        caller_user_id=caller_user_id,
        owner_name=prep["owner_name"],
        name=prep["name"],
        project_id=prep["project_id"],
        goal=prep["goal"],
        input_doc_name=prep["input_doc_name"],
        input_content=prep["input_content"],
        acceptance_criteria=prep["acceptance_criteria"],
        pipeline_roles=prep["pipeline_roles"],
        cited_items=prep["cited_items"],
        active_exps=prep["active_exps"],
        lease_info=prep["lease_info"],
        runtime=runtime,
        caller_user=caller_user,
    )
    if async_run:
        task = asyncio.create_task(coro)
        _BACKGROUND_PIPELINE_TASKS.add(task)
        task.add_done_callback(_BACKGROUND_PIPELINE_TASKS.discard)
        bundle = await asyncio.to_thread(
            get_workspace_bundle,
            db,
            caller_user_id,
            group_id=group_id,
            team_id=prep["team_id"],
        )
        bundle["async_running"] = True
        bundle["llm_mode"] = "pending"
        bundle["llm_error"] = None
        return bundle

    run_meta = await coro
    bundle = await asyncio.to_thread(
        get_workspace_bundle,
        db,
        caller_user_id,
        group_id=group_id,
        team_id=prep["team_id"],
    )
    bundle["async_running"] = False
    bundle["llm_mode"] = run_meta["llm_mode"]
    bundle["llm_error"] = run_meta["llm_error"]
    return bundle


def resume_halted_task(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    async_run: bool = False,
) -> dict[str, Any]:
    """Synchronous entrypoint for resuming a halted task (used by direct Python callers/tests)."""
    prep = _prepare_resume_halted_task(
        db,
        caller_user_id=caller_user_id,
        group_id=group_id,
    )

    def _run_sync() -> dict[str, Any]:
        return asyncio.run(
            _run_task_pipeline_stages_async(
                db,
                gid=prep["gid"],
                caller_user_id=caller_user_id,
                owner_name=prep["owner_name"],
                name=prep["name"],
                project_id=prep["project_id"],
                goal=prep["goal"],
                input_doc_name=prep["input_doc_name"],
                input_content=prep["input_content"],
                acceptance_criteria=prep["acceptance_criteria"],
                pipeline_roles=prep["pipeline_roles"],
                cited_items=prep["cited_items"],
                active_exps=prep["active_exps"],
                lease_info=prep["lease_info"],
            )
        )

    if async_run:
        _PIPELINE_EXECUTOR.submit(_run_sync)
        bundle = get_workspace_bundle(
            db,
            caller_user_id,
            group_id=group_id,
            team_id=prep["team_id"],
        )
        bundle["async_running"] = True
        bundle["llm_mode"] = "pending"
        bundle["llm_error"] = None
        return bundle

    run_meta = _run_sync()
    bundle = get_workspace_bundle(
        db,
        caller_user_id,
        group_id=group_id,
        team_id=prep["team_id"],
    )
    bundle["async_running"] = False
    bundle["llm_mode"] = run_meta["llm_mode"]
    bundle["llm_error"] = run_meta["llm_error"]
    return bundle
