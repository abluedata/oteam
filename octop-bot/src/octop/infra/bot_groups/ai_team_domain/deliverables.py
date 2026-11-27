"""Versioned deliverable lock, human-only approval/rejection, and bounded auto-revision."""

from __future__ import annotations

import asyncio
import json
import logging
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.ulid import new_ulid

from .common import _hhmm, _now, _sha256
from .events import (
    acquire_task_lease_in_conn,
    refresh_task_lease,
    release_task_lease,
    task_event_hub,
    task_lease_heartbeat,
)
from .experiences import extract_experience_candidate
from .isolation import _assert_group_team_access, _parse_pipeline_roles, same_team_user_ids
from .llm import call_llm_chat_detailed, execute_role_turn_async

logger = logging.getLogger(__name__)

_REJECT_EXECUTOR = ThreadPoolExecutor(max_workers=4, thread_name_prefix="ai-team-reject")
_BACKGROUND_REJECT_TASKS: set[asyncio.Task[Any]] = set()


def _append_group_msg_local(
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
    ts = created_at or _now()
    rid = request_id or f"turn-{new_ulid().lower()}"
    mid = new_ulid()
    with db.transaction() as conn:
        conn.execute(
            """
            INSERT INTO bot_group_turns(group_id, request_id, input_json, lease_token, lease_until, finished)
            VALUES (?, ?, '[]', NULL, 0, 1)
            ON CONFLICT(group_id, request_id) DO NOTHING
            """,
            (group_id, rid),
        )
        conn.execute(
            """
            INSERT INTO bot_group_messages(message_id, group_id, request_id, slot, role, agent_id, text, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(group_id, request_id, slot) DO NOTHING
            """,
            (mid, group_id, rid, slot, role, agent_id, text, ts),
        )
    task_event_hub.publish(group_id, "message_appended", {"slot": slot, "agent_id": agent_id})
    return {
        "message_id": mid,
        "group_id": group_id,
        "role": role,
        "agent_id": agent_id,
        "slot": slot,
        "text": text,
        "created_at": ts,
        "time_label": _hhmm(ts),
    }


def create_deliverable_version(
    db: DatabasePool,
    *,
    group_id: str,
    title: str,
    content_md: str,
    author_agent_id: str = "ai-executor",
    checker_agent_id: str = "ai-checker",
    checker_verdict: str = "passed",
    checker_summary: str = "",
    citations: list[dict[str, Any]] | None = None,
    experiences: list[dict[str, Any]] | None = None,
    page_summary: str = "",
    input_doc_name: str = "任务输入资料.md",
    cost_cents_delta: int = 0,
    caller_user_id: int | None = None,
) -> dict[str, Any]:
    """Create a new deliverable version and automatically invalidate any previous human approvals."""
    ts = _now()
    content_hash = _sha256(content_md)
    if caller_user_id is not None:
        with db.connect() as conn:
            owner_row = conn.execute(
                "SELECT * FROM bot_groups WHERE group_id = ?", (group_id,)
            ).fetchone()
        if owner_row is None:
            raise OctopError.localized(ErrorCode.TEAM_NOT_FOUND)
        _assert_group_team_access(db, int(caller_user_id), owner_row)

    with db.transaction() as conn:
        g_row = conn.execute(
            "SELECT user_id, user_group_id, current_version, project_id, budget_used_cents, budget_limit_cents "
            "FROM bot_groups WHERE group_id = ?",
            (group_id,),
        ).fetchone()
        if g_row is None:
            raise OctopError.localized(ErrorCode.TEAM_NOT_FOUND)
        next_ver = int(g_row["current_version"] or 0) + 1
        project_id = str(g_row["project_id"] or "default")
        group_owner_id = int(g_row["user_id"])
        g_team_id = str(g_row["user_group_id"] or "") if "user_group_id" in set(g_row.keys()) else ""

        conn.execute(
            """
            UPDATE deliverable_versions
            SET human_status = CASE WHEN human_status = 'approved' THEN 'superseded' ELSE human_status END
            WHERE group_id = ? AND version < ?
            """,
            (group_id, next_ver),
        )

        if experiences is None:
            owner_team = sorted(same_team_user_ids(db, group_owner_id, team_id=g_team_id or None))
            team_ph = ",".join("?" for _ in owner_team)
            if g_team_id:
                exp_rows = conn.execute(
                    f"""
                    SELECT DISTINCT e.exp_id, e.title, e.version, e.applicable_when
                    FROM team_experiences e
                    LEFT JOIN bot_groups bg ON bg.group_id = e.source_group_id
                    WHERE e.status = 'published'
                      AND (e.project_id = ? OR e.project_id = 'default')
                      AND (e.user_group_id = ? OR (e.user_group_id IS NULL AND (COALESCE(bg.user_id, -1) IN ({team_ph}) OR COALESCE(e.reviewed_by, -1) IN ({team_ph}))))
                    ORDER BY e.exp_id ASC
                    """,
                    (project_id, g_team_id, *owner_team, *owner_team),
                ).fetchall()
            else:
                exp_rows = conn.execute(
                    f"""
                    SELECT DISTINCT e.exp_id, e.title, e.version, e.applicable_when
                    FROM team_experiences e
                    LEFT JOIN bot_groups bg ON bg.group_id = e.source_group_id
                    WHERE e.status = 'published'
                      AND (e.project_id = ? OR e.project_id = 'default')
                      AND (COALESCE(bg.user_id, -1) IN ({team_ph}) OR COALESCE(e.reviewed_by, -1) IN ({team_ph}))
                    ORDER BY e.exp_id ASC
                    """,
                    (project_id, *owner_team, *owner_team),
                ).fetchall()
            experiences = [
                {
                    "exp_id": str(r["exp_id"]),
                    "version": int(r["version"]),
                    "title": str(r["title"]),
                    "applicable_when": str(r["applicable_when"]),
                }
                for r in exp_rows
            ]

        citations_payload = json.dumps(citations or [], ensure_ascii=False)
        experiences_payload = json.dumps(experiences, ensure_ascii=False)

        conn.execute(
            """
            INSERT INTO deliverable_versions(
              group_id, version, title, content_md, content_hash,
              page_summary, input_doc_name, author_agent_id, checker_agent_id,
              checker_verdict, checker_summary, human_status,
              citations_json, experiences_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
            """,
            (
                group_id,
                next_ver,
                title,
                content_md,
                content_hash,
                page_summary,
                input_doc_name,
                author_agent_id,
                checker_agent_id,
                checker_verdict,
                checker_summary,
                citations_payload,
                experiences_payload,
                ts,
            ),
        )

        new_budget_used = int(g_row["budget_used_cents"] or 0) + int(cost_cents_delta)
        budget_limit = int(g_row["budget_limit_cents"] or 2500)
        next_stage = (
            "halted"
            if new_budget_used >= budget_limit
            else ("awaiting_human" if checker_verdict == "passed" else "checking")
        )
        next_halt_reason = "budget" if next_stage == "halted" else ""
        conn.execute(
            """
            UPDATE bot_groups
            SET current_version = ?, budget_used_cents = ?, pipeline_stage = ?, halt_reason = ?
            WHERE group_id = ?
            """,
            (next_ver, new_budget_used, next_stage, next_halt_reason, group_id),
        )

    task_event_hub.publish(
        group_id,
        "deliverable_created",
        {"version": next_ver, "pipeline_stage": next_stage},
    )
    return {
        "group_id": group_id,
        "version": next_ver,
        "title": title,
        "content_hash": content_hash,
        "human_status": "pending",
        "pipeline_stage": next_stage,
        "experiences_snapshot": experiences,
    }


def approve_deliverable_version(
    db: DatabasePool,
    *,
    caller_user_id: int,
    group_id: str,
    version: int,
) -> dict[str, Any]:
    """Human-only approval bound to a specific deliverable version and content hash."""
    ts = _now()
    with db.transaction() as conn:
        g_row = conn.execute(
            "SELECT user_id, current_version, pipeline_stage FROM bot_groups WHERE group_id = ?",
            (group_id,),
        ).fetchone()
        if g_row is None:
            raise OctopError.localized(ErrorCode.TEAM_NOT_FOUND)
        if int(g_row["user_id"]) != int(caller_user_id):
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        if int(g_row["current_version"]) != int(version):
            raise ValueError(
                f"旧版本 v{version} 已被新版本替代，必须对最新交付物版本 v{g_row['current_version']} 重新验收。"
            )

        v_row = conn.execute(
            "SELECT * FROM deliverable_versions WHERE group_id = ? AND version = ?",
            (group_id, version),
        ).fetchone()
        if v_row is None:
            raise OctopError.localized(ErrorCode.NOT_FOUND)

        conn.execute(
            """
            UPDATE deliverable_versions
            SET human_status = 'approved', human_reviewer_id = ?, reviewed_at = ?
            WHERE group_id = ? AND version = ?
            """,
            (caller_user_id, ts, group_id, version),
        )
        conn.execute(
            "UPDATE bot_groups SET pipeline_stage = 'approved', halt_reason = '' WHERE group_id = ?",
            (group_id,),
        )
    task_event_hub.publish(group_id, "stage_changed", {"pipeline_stage": "approved", "version": version})
    return {
        "group_id": group_id,
        "version": version,
        "human_status": "approved",
        "content_hash": str(v_row["content_hash"]),
        "pipeline_stage": "approved",
        "reviewed_at": ts,
    }


def _parse_experience_response(
    exp_llm: str | None,
    *,
    task_name: str,
    clean_comment: str,
    cost: int,
    err: str | None,
) -> tuple[dict[str, str], int, str | None]:
    if exp_llm:
        try:
            raw = exp_llm.strip()
            if raw.startswith("```"):
                raw = raw.split("```", 2)[1]
                if raw.startswith("json"):
                    raw = raw[4:]
                raw = raw.strip()
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                fields = {
                    "title": str(parsed.get("title") or "").strip(),
                    "applicable_when": str(parsed.get("applicable_when") or "").strip(),
                    "not_applicable_when": str(parsed.get("not_applicable_when") or "").strip(),
                    "action_steps": str(parsed.get("action_steps") or "").strip(),
                }
                if all(fields.values()):
                    return fields, cost, err
        except Exception:
            logger.warning("ai_team experience JSON parse failed, falling back to generic template")

    fallback = {
        "title": f"处理「{task_name[:20]}」同类交付时，提前核验「{clean_comment[:32]}」",
        "applicable_when": f"执行与「{task_name[:24]}」相同类型的正式交付物编写与自检时",
        "not_applicable_when": "仅做初步资料收集或非正式内部草稿沟通时",
        "action_steps": (
            f"1. 产出初稿前逐条对照目标与引用依据；"
            f"2. 重点自检：{clean_comment[:80]}；"
            f"3. 提交前确认可测试验收条件与边界说明完整。"
        ),
    }
    return fallback, cost, err


def _extract_experience_with_llm(
    db: DatabasePool,
    *,
    task_name: str,
    old_md: str,
    revised_md: str,
    comment: str,
    preferred_model: str | None = None,
) -> tuple[dict[str, str], int, str | None]:
    """Use LLM (with generic fallback) to distill a structured 4-field team experience."""
    clean_comment = comment.strip()
    prompt_user = (
        f"任务名称：{task_name}\n"
        f"负责人退回意见：{clean_comment}\n"
        f"修订前节选：\n{old_md[:1500]}\n\n"
        f"修订后节选：\n{revised_md[:1500]}\n\n"
        "请只输出一个 JSON 对象，必须包含以下 4 个字符串字段（不要输出额外说明）：\n"
        '{"title":"一句话可复用经验标题","applicable_when":"明确适用条件",'
        '"not_applicable_when":"明确不适用情况（与本次任务领域相关，禁止套话）","action_steps":"1. ...; 2. ...; 3. ..."}'
    )
    exp_llm, cost, err, _ = call_llm_chat_detailed(
        db,
        [
            {
                "role": "system",
                "content": "你是智能组织知识沉淀专家。请从本次人工退回修订中提炼一条结构化、避免过拟合的团队经验 JSON。",
            },
            {"role": "user", "content": prompt_user},
        ],
        temperature=0.3,
        max_tokens=450,
        preferred_model=preferred_model,
    )
    return _parse_experience_response(
        exp_llm, task_name=task_name, clean_comment=clean_comment, cost=cost, err=err
    )


async def _run_reject_revision_pipeline_async(
    db: DatabasePool,
    *,
    caller_user_id: int,
    caller_name: str,
    group_id: str,
    version: int,
    new_rev_count: int,
    max_rev: int,
    comment: str,
    v_row_dict: dict[str, Any],
    pipeline_roles: list[dict[str, Any]],
    lease_info: tuple[str, str] | None = None,
    runtime: Any | None = None,
    caller_user: Any | None = None,
) -> dict[str, Any]:
    """Execute bounded AI revision + candidate experience extraction after rejection."""
    ts = _now()
    old_md = str(v_row_dict["content_md"])
    checker_role = pipeline_roles[-1]
    executor_candidates = [r for r in pipeline_roles if r.get("role_slot") == "executor"]
    if executor_candidates:
        exec_role = executor_candidates[-1]
    elif len(pipeline_roles) >= 2:
        exec_role = pipeline_roles[-2]
    else:
        exec_role = pipeline_roles[0]
    role_prompt = str(exec_role.get("system_prompt") or "").strip()
    rev_sys = (
        (f"{role_prompt}\n\n" if role_prompt else "")
        + f"你是智能组织中负责修订交付物正文的「{exec_role['name']}」。"
        "请根据负责人的退回意见直接修订并输出完整的新版 Markdown 正式交付文档："
        "保留原有正确内容和引用编号，针对退回问题直接补全具体代码、建表 SQL、交互片段与可测试验收用例。"
        "严禁只输出“审核不通过清单”或空泛建议来替代正文修订。"
    )
    llm_errors: list[str] = []
    used_real_llm = False
    try:
      async with task_lease_heartbeat(db, group_id, lease_info):
        def _budget_exceeded() -> tuple[bool, int, int]:
            with db.connect() as conn:
                b_row = conn.execute(
                    "SELECT budget_used_cents, budget_limit_cents FROM bot_groups WHERE group_id = ?",
                    (group_id,),
                ).fetchone()
            used_c = int(b_row["budget_used_cents"] or 0) if b_row else 0
            lim_c = int(b_row["budget_limit_cents"] or 2500) if b_row else 2500
            return used_c >= lim_c, used_c, lim_c

        exceeded, used_c, lim_c = await asyncio.to_thread(_budget_exceeded)
        if exceeded:
            with db.transaction() as conn:
                conn.execute(
                    "UPDATE bot_groups SET pipeline_stage = 'halted', halt_reason = 'budget' WHERE group_id = ?",
                    (group_id,),
                )
            halt_msg = (
                f"⚠️ 已触及预算上限（¥{used_c/100:.2f}/¥{lim_c/100:.2f}），自动修订未执行并已切为「已熔断」，请人工接管。"
            )
            await asyncio.to_thread(
                _append_group_msg_local,
                db,
                group_id=group_id,
                role="assistant",
                agent_id="ai-planner",
                slot=f"halt:budget:v{version}",
                text=halt_msg,
                created_at=_now(),
            )
            task_event_hub.publish(group_id, "halted", {"pipeline_stage": "halted", "reason": "budget"})
            return {
                "group_id": group_id,
                "rejected_version": version,
                "revision_count": new_rev_count,
                "max_revisions": max_rev,
                "pipeline_stage": "halted",
                "halted_reason": halt_msg,
                "llm_mode": "halted_budget_guard",
                "llm_error": None,
            }

        task_event_hub.publish(group_id, "stage_changed", {"pipeline_stage": "checking", "role": exec_role["name"]})
        rev_llm, rev_cost, rev_err, _ = await execute_role_turn_async(
            db,
            runtime=runtime,
            caller_user=caller_user,
            caller_user_id=caller_user_id,
            group_id=group_id,
            agent_id=str(exec_role["agent_id"]),
            role_name=str(exec_role["name"]),
            system_prompt=rev_sys,
            user_prompt=f"原交付文档（v{version}）：\n{old_md}\n\n负责人（{caller_name}）退回意见：\n{comment.strip()}",
            preferred_model=str(exec_role.get("default_model") or "") or None,
            max_tokens=2200,
        )
        if rev_llm:
            used_real_llm = True
        elif rev_err:
            llm_errors.append(rev_err)
            await asyncio.to_thread(
                _append_group_msg_local,
                db,
                group_id=group_id,
                role="assistant",
                agent_id="ai-planner",
                slot=f"system:llm_error:{ts}",
                text=f"⚠️ 【模型调用失败已降级】{exec_role['name']} 自动修订：{rev_err}。已基于原稿附加修订结构，请检查模型配置后重试。",
                created_at=ts,
            )

        if lease_info:
            await asyncio.to_thread(refresh_task_lease, db, group_id, lease_info[0], lease_info[1])

        revised_md = rev_llm or (
            old_md.rstrip()
            + f"\n\n### v{version + 1} 针对退回意见的自动修订（第 {new_rev_count}/{max_rev} 次）\n"
            + f"- **退回意见（{caller_name}）**：{comment.strip()}\n"
            + "- **增补可测试验收标准**：① 读写边界校验；② 原消息 ID 溯源绑定；③ 交付物修订后旧版本批准自动失效。\n"
        )
        citations = json.loads(v_row_dict["citations_json"] or "[]")

        # Pre-flight budget check before experience extraction LLM call
        with db.connect() as conn:
            b2 = conn.execute(
                "SELECT budget_used_cents, budget_limit_cents FROM bot_groups WHERE group_id = ?",
                (group_id,),
            ).fetchone()
        cur_used = (int(b2["budget_used_cents"] or 0) if b2 else 0) + rev_cost
        cur_lim = int(b2["budget_limit_cents"] or 2500) if b2 else 2500
        if cur_used >= cur_lim:
            exp_fields, exp_cost, exp_err = _parse_experience_response(
                None,
                task_name=str(v_row_dict["title"]),
                clean_comment=comment.strip(),
                cost=0,
                err=None,
            )
        else:
            exp_fields, exp_cost, exp_err = await asyncio.to_thread(
                _extract_experience_with_llm,
                db,
                task_name=str(v_row_dict["title"]),
                old_md=old_md,
                revised_md=revised_md,
                comment=comment,
                preferred_model=str(checker_role.get("default_model") or "") or None,
            )
        if exp_err and exp_err not in llm_errors:
            llm_errors.append(exp_err)

        new_ver_info = await asyncio.to_thread(
            create_deliverable_version,
            db,
            group_id=group_id,
            title=str(v_row_dict["title"]),
            content_md=revised_md,
            author_agent_id=str(exec_role["agent_id"]),
            checker_agent_id=str(checker_role["agent_id"]),
            checker_verdict="passed",
            checker_summary=f"{exec_role['name']} 根据退回意见完成 v{version + 1} 自动修订（第 {new_rev_count}/{max_rev} 次）",
            citations=citations,
            page_summary=f"v{version + 1} 已修订 · {len(revised_md)} 字",
            input_doc_name=str(v_row_dict["input_doc_name"] or "任务输入资料.md"),
            cost_cents_delta=rev_cost + exp_cost,
        )

        await asyncio.to_thread(
            _append_group_msg_local,
            db,
            group_id=group_id,
            role="assistant",
            agent_id=str(exec_role["agent_id"]),
            slot=f"revise:v{version + 1}",
            text=(
                f"收到退回意见，已完成自动修订 v{version + 1}（第 {new_rev_count}/{max_rev} 次），"
                f"旧版本批准已自动失效，请负责人 {caller_name} 重新审阅。"
            ),
            created_at=ts + 1,
        )

        candidate = await asyncio.to_thread(
            extract_experience_candidate,
            db,
            project_id=str(v_row_dict.get("project_id") or "default"),
            source_group_id=group_id,
            source_revision_note=f"来源：任务 v{version}→v{version + 1} 退回修正（{comment.strip()}）· 未审核前不进入生效库",
            title=exp_fields["title"],
            applicable_when=exp_fields["applicable_when"],
            not_applicable_when=exp_fields["not_applicable_when"],
            action_steps=exp_fields["action_steps"],
            user_group_id=v_row_dict.get("user_group_id") or None,
        )
        llm_mode = (
            "live"
            if used_real_llm and not llm_errors
            else ("fallback_error" if llm_errors else "fallback_unconfigured")
        )
        task_event_hub.publish(
            group_id,
            "completed" if new_ver_info["pipeline_stage"] != "halted" else "halted",
            {"pipeline_stage": new_ver_info["pipeline_stage"], "version": new_ver_info["version"]},
        )
        return {
            "group_id": group_id,
            "rejected_version": version,
            "new_version": new_ver_info["version"],
            "revision_count": new_rev_count,
            "max_revisions": max_rev,
            "pipeline_stage": new_ver_info["pipeline_stage"],
            "experience_candidate": candidate,
            "used_real_llm": used_real_llm,
            "llm_mode": llm_mode,
            "llm_error": "；".join(llm_errors) if llm_errors else None,
        }
    except Exception as exc:
        logger.exception("ai_team reject revision pipeline failed for %s", group_id)
        with db.transaction() as conn:
            conn.execute(
                "UPDATE bot_groups SET pipeline_stage = 'halted', halt_reason = 'llm_error' WHERE group_id = ?",
                (group_id,),
            )
        await asyncio.to_thread(
            _append_group_msg_local,
            db,
            group_id=group_id,
            role="assistant",
            agent_id="ai-planner",
            slot=f"system:pipeline_error:{_now()}",
            text=f"⚠️ 自动修订异常中断：{exc}。任务已切为「已熔断」，请人工接管。",
            created_at=_now(),
        )
        task_event_hub.publish(group_id, "halted", {"pipeline_stage": "halted", "error": str(exc)})
        return {
            "group_id": group_id,
            "rejected_version": version,
            "revision_count": new_rev_count,
            "max_revisions": max_rev,
            "pipeline_stage": "halted",
            "llm_mode": "fallback_error",
            "llm_error": str(exc),
        }
    finally:
        if lease_info:
            await asyncio.to_thread(release_task_lease, db, group_id, lease_info[0], lease_info[1])


def _prepare_reject(
    db: DatabasePool,
    *,
    caller_user_id: int,
    caller_name: str,
    group_id: str,
    version: int,
    comment: str,
    auto_revise: bool,
) -> dict[str, Any]:
    if not comment.strip():
        raise ValueError("退回修改时必须填写具体问题与修改要求。")
    ts = _now()
    lease_info: tuple[str, str] | None = None
    with db.transaction() as conn:
        select_sql = (
            "SELECT * FROM bot_groups WHERE group_id = ? FOR UPDATE"
            if db.dialect == "postgres"
            else "SELECT * FROM bot_groups WHERE group_id = ?"
        )
        g_row = conn.execute(select_sql, (group_id,)).fetchone()
        if g_row is None:
            raise OctopError.localized(ErrorCode.TEAM_NOT_FOUND)
        if int(g_row["user_id"]) != int(caller_user_id):
            raise OctopError.localized(ErrorCode.FORBIDDEN)

        v_row = conn.execute(
            "SELECT * FROM deliverable_versions WHERE group_id = ? AND version = ?",
            (group_id, version),
        ).fetchone()
        if v_row is None:
            raise OctopError.localized(ErrorCode.NOT_FOUND)

        active = conn.execute(
            "SELECT 1 FROM bot_group_turns WHERE group_id = ? AND finished = 0 AND lease_until > ? LIMIT 1",
            (group_id, ts),
        ).fetchone()
        if active is not None:
            raise OctopError(
                ErrorCode.THREAD_TURN_ACTIVE,
                "当前任务正在执行或修订中，请等待完成后再退回",
            )

        rev_count = int(g_row["revision_count"] or 0)
        max_rev = int(g_row["max_revisions"] or 2)
        budget_used = int(g_row["budget_used_cents"] or 0)
        budget_limit = int(g_row["budget_limit_cents"] or 2500)

        conn.execute(
            """
            UPDATE deliverable_versions
            SET human_status = 'rejected', human_reviewer_id = ?, human_comment = ?, reviewed_at = ?
            WHERE group_id = ? AND version = ?
            """,
            (caller_user_id, comment.strip(), ts, group_id, version),
        )

        if budget_used >= budget_limit or rev_count >= max_rev or not auto_revise:
            halt_code = (
                "budget"
                if budget_used >= budget_limit
                else ("revision_limit" if rev_count >= max_rev else "manual")
            )
            conn.execute(
                "UPDATE bot_groups SET pipeline_stage = 'halted', halt_reason = ? WHERE group_id = ?",
                (halt_code, group_id),
            )
            halt_reason = (
                f"⚠️ 已触发自动修订上限（{rev_count}/{max_rev} 次）或预算上限（¥{budget_used/100:.1f}/¥{budget_limit/100:.0f}），"
                "系统已停止自动循环、保存当前交付物并转为人工接管。"
            )
            halted = True
            new_rev_count = rev_count
        else:
            lease_info = acquire_task_lease_in_conn(
                conn, db.dialect, group_id, "reject", {"version": version}
            )
            new_rev_count = rev_count + 1
            conn.execute(
                "UPDATE bot_groups SET revision_count = ?, pipeline_stage = 'checking', halt_reason = '' WHERE group_id = ?",
                (new_rev_count, group_id),
            )
            halted = False
            halt_reason = ""

    _append_group_msg_local(
        db,
        group_id=group_id,
        role="user",
        agent_id=f"user:{caller_user_id}:{caller_name}",
        slot=f"reject:v{version}",
        text=f"@检查 AI 退回 v{version} 修改：{comment.strip()}",
        created_at=ts,
    )

    if halted:
        _append_group_msg_local(
            db,
            group_id=group_id,
            role="assistant",
            agent_id="ai-planner",
            slot=f"halt:v{version}",
            text=halt_reason,
            created_at=ts + 1,
        )
        task_event_hub.publish(group_id, "halted", {"pipeline_stage": "halted", "reason": halt_reason})
        return {
            "halted": True,
            "response": {
                "group_id": group_id,
                "rejected_version": version,
                "pipeline_stage": "halted",
                "halted_reason": halt_reason,
                "async_running": False,
            },
        }

    assert lease_info is not None
    g_keys = set(g_row.keys()) if hasattr(g_row, "keys") else set()
    return {
        "halted": False,
        "lease_info": lease_info,
        "new_rev_count": new_rev_count,
        "max_rev": max_rev,
        "pipeline_roles": _parse_pipeline_roles(g_row),
        "v_row_dict": {
            "title": str(v_row["title"]),
            "content_md": str(v_row["content_md"]),
            "citations_json": str(v_row["citations_json"] or "[]"),
            "page_summary": str(v_row["page_summary"] or ""),
            "input_doc_name": str(v_row["input_doc_name"] or "任务输入资料.md"),
            "project_id": str(g_row["project_id"] or "default"),
            "user_group_id": str(g_row["user_group_id"] or "") if "user_group_id" in g_keys else "",
        },
    }


async def reject_deliverable_version_async(
    db: DatabasePool,
    *,
    caller_user_id: int,
    caller_name: str,
    group_id: str,
    version: int,
    comment: str,
    auto_revise: bool = True,
    async_run: bool = False,
    runtime: Any | None = None,
    caller_user: Any | None = None,
) -> dict[str, Any]:
    prep = await asyncio.to_thread(
        _prepare_reject,
        db,
        caller_user_id=caller_user_id,
        caller_name=caller_name,
        group_id=group_id,
        version=version,
        comment=comment,
        auto_revise=auto_revise,
    )
    if prep["halted"]:
        return dict(prep["response"])

    coro = _run_reject_revision_pipeline_async(
        db,
        caller_user_id=caller_user_id,
        caller_name=caller_name,
        group_id=group_id,
        version=version,
        new_rev_count=prep["new_rev_count"],
        max_rev=prep["max_rev"],
        comment=comment,
        v_row_dict=prep["v_row_dict"],
        pipeline_roles=prep["pipeline_roles"],
        lease_info=prep["lease_info"],
        runtime=runtime,
        caller_user=caller_user,
    )
    if async_run:
        task = asyncio.create_task(coro)
        _BACKGROUND_REJECT_TASKS.add(task)
        task.add_done_callback(_BACKGROUND_REJECT_TASKS.discard)
        return {
            "group_id": group_id,
            "rejected_version": version,
            "revision_count": prep["new_rev_count"],
            "max_revisions": prep["max_rev"],
            "pipeline_stage": "checking",
            "async_running": True,
        }

    res = await coro
    res["async_running"] = False
    return res


def reject_deliverable_version(
    db: DatabasePool,
    *,
    caller_user_id: int,
    caller_name: str,
    group_id: str,
    version: int,
    comment: str,
    auto_revise: bool = True,
    async_run: bool = False,
) -> dict[str, Any]:
    """Synchronous entrypoint for rejecting a deliverable version (used by direct Python callers/tests)."""
    prep = _prepare_reject(
        db,
        caller_user_id=caller_user_id,
        caller_name=caller_name,
        group_id=group_id,
        version=version,
        comment=comment,
        auto_revise=auto_revise,
    )
    if prep["halted"]:
        return dict(prep["response"])

    def _run_sync() -> dict[str, Any]:
        return asyncio.run(
            _run_reject_revision_pipeline_async(
                db,
                caller_user_id=caller_user_id,
                caller_name=caller_name,
                group_id=group_id,
                version=version,
                new_rev_count=prep["new_rev_count"],
                max_rev=prep["max_rev"],
                comment=comment,
                v_row_dict=prep["v_row_dict"],
                pipeline_roles=prep["pipeline_roles"],
                lease_info=prep["lease_info"],
            )
        )

    if async_run:
        _REJECT_EXECUTOR.submit(_run_sync)
        return {
            "group_id": group_id,
            "rejected_version": version,
            "revision_count": prep["new_rev_count"],
            "max_revisions": prep["max_rev"],
            "pipeline_stage": "checking",
            "async_running": True,
        }

    res = _run_sync()
    res["async_running"] = False
    return res
