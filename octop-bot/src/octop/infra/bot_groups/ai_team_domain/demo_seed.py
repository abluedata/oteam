"""Demo workspace seeding & production-safe demo reset."""

from __future__ import annotations

import json
import os
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError

from .collaboration import _bind_requirement, _insert_human_request, _put_collaborator
from .common import DEFAULT_PIPELINE_ROLES, _insert_group_message, _now, _sha256
from .deliverables import build_execution_plan
from .workspace import get_workspace_bundle


def demo_mode_enabled() -> bool:
    """Destructive demo reset is only allowed when ``OCTOP_DEMO_MODE=1``."""
    return os.environ.get("OCTOP_DEMO_MODE", "").strip().lower() in {"1", "true", "yes", "on"}


def reset_demo_data(db: DatabasePool, *, force: bool = False) -> dict[str, Any]:
    """Reset demo workspace records while preserving LLM settings, real web threads, and free chats."""
    if not force and not demo_mode_enabled():
        raise OctopError(
            ErrorCode.FORBIDDEN,
            "生产环境禁止重置演示数据（需显式开启环境变量 OCTOP_DEMO_MODE=1）",
        )
    with db.transaction() as conn:
        conn.execute("DELETE FROM deliverable_versions")
        conn.execute("DELETE FROM team_experiences")
        conn.execute("DELETE FROM group_requirement_bindings")
        conn.execute("DELETE FROM bot_group_citations")
        conn.execute(
            "DELETE FROM bot_group_messages WHERE group_id IN (SELECT group_id FROM bot_groups WHERE COALESCE(group_kind, 'task') = 'task')"
        )
        conn.execute(
            "DELETE FROM bot_group_turns WHERE group_id IN (SELECT group_id FROM bot_groups WHERE COALESCE(group_kind, 'task') = 'task')"
        )
        conn.execute("DELETE FROM bot_groups WHERE COALESCE(group_kind, 'task') = 'task'")
        conn.execute("DELETE FROM project_requirements")
        if force:
            conn.execute("DELETE FROM thread_messages")
            conn.execute("DELETE FROM threads")
        else:
            demo_thread_filter = (
                "thread_id IN ('thread_zhang_customer_a', 'thread_li_customer_a', 'thread_wang_ext') "
                "OR thread_id LIKE 'thread_demo_%'"
            )
            conn.execute(
                f"DELETE FROM thread_messages WHERE thread_id IN (SELECT thread_id FROM threads WHERE {demo_thread_filter})"
            )
            conn.execute(f"DELETE FROM threads WHERE {demo_thread_filter}")
    return ensure_demo_seeded(db, 1, "小李")


_DEMO_TEAM = "ug_ai_team_default"
_EXTERNAL_TEAM = "ug_external_isolated"
_MAIN_TASK = "group_customer_a_spec"
_API_TASK = "group_customer_a_redemption"
_REVIEW_TASK = "group_q4_channel"


def _seed_user(conn: Any, username: str, name: str, now: int, role: str = "user") -> int:
    conn.execute(
        """
        INSERT INTO users(username, password_hash, role, display_name, created_at)
        VALUES (?, 'demo_nologin', ?, ?, ?) ON CONFLICT (username) DO NOTHING
        """,
        (username, role, name, now),
    )
    row = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
    return int(row["id"])


def _seed_task(
    conn: Any,
    *,
    group_id: str,
    creator: int,
    approver: int,
    approver_name: str,
    title: str,
    project: str,
    goal: str,
    drafts: list[str],
    now: int,
    completed: bool = False,
    citations: list[dict[str, Any]] | None = None,
    experiences: list[dict[str, Any]] | None = None,
) -> bool:
    stage = "approved" if completed else "awaiting_human"
    execution = None
    if completed:
        plan = build_execution_plan({"name": title, "goal": goal}, {"content_md": drafts[-1]})
        for step in plan["steps"]:
            step["status"] = "done"
        execution = {
            **plan,
            "approved_by_user_id": approver,
            "approved_by_name": approver_name,
            "countdown_seconds": 8,
            "countdown_until": now - 4,
            "countdown_left": 0,
            "current_step_idx": len(plan["steps"]) - 1,
            "run_token": now * 1000,
            "stopped_by_user_id": None,
            "stopped_by_name": None,
            "rolled_back": False,
        }
    added = conn.execute(
        """
        INSERT INTO bot_groups(group_id, user_id, creator_user_id, approver_user_id, name, admin_id,
            member_ids, reply_mode, goal, memory, created_at, project_id, planner_agent_id, executor_agent_id,
            checker_agent_id, pipeline_stage, revision_count, current_version, group_kind, user_group_id,
            pipeline_roles_json, execution_json)
        VALUES (?, ?, ?, ?, ?, 'ai-planner', '["ai-planner","ai-executor","ai-checker"]',
            'admin_first', ?, '', ?, ?, 'ai-planner', 'ai-executor', 'ai-checker',
            ?, ?, ?, 'task', ?, ?, ?) ON CONFLICT(group_id) DO NOTHING
        """,
        (
            group_id,
            approver,
            creator,
            approver,
            title,
            goal,
            now,
            project,
            stage,
            len(drafts) - 1,
            len(drafts),
            _DEMO_TEAM,
            json.dumps(DEFAULT_PIPELINE_ROLES, ensure_ascii=False),
            json.dumps(execution, ensure_ascii=False) if execution else None,
        ),
    )
    if not added.rowcount:
        return False
    for version, md in enumerate(drafts, 1):
        old_version = version < len(drafts)
        status = "approved" if completed else ("rejected" if old_version else "pending")
        conn.execute(
            """
            INSERT INTO deliverable_versions(group_id, version, title, content_md, content_hash, page_summary,
                input_doc_name, author_agent_id, author_label, checker_agent_id, checker_verdict,
                checker_summary, check_fixed, check_attention, human_status, human_reviewer_id,
                human_comment, citations_json, experiences_json, created_at, reviewed_at)
            VALUES (?, ?, ?, ?, ?, '', '任务输入资料.md', 'ai-executor', '执行 AI', 'ai-checker', 'passed',
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                group_id,
                version,
                title,
                md,
                _sha256(md),
                "已核对交付目标与团队要求",
                "已自动补齐：对账与退回验证" if version == 2 else "",
                "请核对各自负责部分的边界条件",
                status,
                approver if status != "pending" else None,
                "请补上对账和失败退回验收条件。" if old_version else "",
                json.dumps(citations or [], ensure_ascii=False),
                json.dumps(experiences or [], ensure_ascii=False),
                now + version,
                now + version if status != "pending" else None,
            ),
        )
    _insert_group_message(
        conn,
        group_id,
        role="assistant",
        agent_id="ai-checker",
        slot="stage-3:checker",
        text=f"已完成 v{len(drafts)} 检查。"
        + ("交付物已验收并锁定。" if completed else "请参与人核对自己负责的部分。"),
        created_at=now + len(drafts),
    )
    return True


def ensure_demo_seeded(
    db: DatabasePool,
    current_user_id: int = 1,
    current_user_name: str = "小李",
) -> dict[str, Any]:
    """Create the three demo task scenarios with realistic, prewritten deliverables."""
    now = _now()
    with db.transaction() as conn:
        current = conn.execute("SELECT id FROM users WHERE id = ?", (current_user_id,)).fetchone()
        li = (
            int(current["id"])
            if current
            else _seed_user(conn, "xiaoli", current_user_name, now, "admin")
        )
        zhang = _seed_user(conn, "xiaozhang_demo", "小张", now)
        chen = _seed_user(conn, "chenmin_demo", "陈敏", now)
        external = _seed_user(conn, "wang_external", "王外部", now)
        for team, name in ((_DEMO_TEAM, "产品研发团队"), (_EXTERNAL_TEAM, "外部协作组")):
            conn.execute(
                """
                INSERT INTO user_group(user_group_id, name, description, created_at, updated_at)
                VALUES (?, ?, '', ?, ?) ON CONFLICT(user_group_id) DO UPDATE SET name = excluded.name
                """,
                (team, name, now, now),
            )
        for team, uid, title, duty in (
            (_DEMO_TEAM, li, "产品负责人", "明确会员积分业务规则和产品验收范围"),
            (_DEMO_TEAM, zhang, "后端负责人", "负责积分兑换接口、扣减幂等与账务一致性"),
            (_DEMO_TEAM, chen, "质量负责人", "覆盖资金与积分变更、对账与退回验证"),
            (_EXTERNAL_TEAM, external, "外部团队成员", "负责外部项目协作"),
        ):
            conn.execute(
                """
                INSERT INTO user_group_member(user_group_id, user_id, role_title, responsibility, created_at)
                VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_group_id, user_id) DO UPDATE SET
                    role_title = CASE WHEN user_group_member.role_title = '' THEN excluded.role_title ELSE user_group_member.role_title END,
                    responsibility = CASE WHEN user_group_member.responsibility = '' THEN excluded.responsibility ELSE user_group_member.responsibility END
                """,
                (team, uid, title, duty, now),
            )

        thread_id = "thread_zhang_customer_a"
        agent_id = f"agent_assistant_u{zhang}"
        conn.execute(
            """
            INSERT INTO agents(agent_id, user_id, name, enabled, created_at, updated_at)
            VALUES (?, ?, '小张的专属助手', 1, ?, ?) ON CONFLICT(agent_id) DO NOTHING
            """,
            (agent_id, zhang, now, now),
        )
        conn.execute(
            """
            INSERT INTO threads(thread_id, agent_id, user_id, channel_type, session_key, title,
                last_active, created_at, project_id, visibility, user_group_id)
            VALUES (?, ?, ?, 'web', 'demo:customer-a:points', '客户 A 积分规则讨论', ?, ?, 'customer-a', 'public', ?)
            ON CONFLICT(thread_id) DO NOTHING
            """,
            (thread_id, agent_id, zhang, now, now, _DEMO_TEAM),
        )
        for sequence, content in enumerate(
            (
                "客户 A 确认会员兑换请求需要保留幂等键，重复提交不得重复扣减积分。",
                "积分兑换失败时，实时核对积分账本和操作流水，核实原余额是否恢复。",
            ),
            1,
        ):
            conn.execute(
                """
                INSERT INTO thread_messages(thread_id, seq, message_id, role, message_json, created_at)
                VALUES (?, ?, ?, 'user', ?, ?) ON CONFLICT(thread_id, seq) DO NOTHING
                """,
                (
                    thread_id,
                    sequence,
                    f"demo-points-{sequence}",
                    json.dumps({"content": content}, ensure_ascii=False),
                    now,
                ),
            )
        source = conn.execute(
            "SELECT id, message_json FROM thread_messages WHERE thread_id = ? AND message_id = 'demo-points-1'",
            (thread_id,),
        ).fetchone()
        source_pk = int(source["id"]) if source else 0

        conn.execute(
            """
            INSERT INTO project_requirements(req_id, project_id, user_group_id, source_thread_id, source_msg_pk,
                title, statement, confirmed_by, confirmed_by_name, created_at, updated_at)
            VALUES ('R-POINTS-IDEMPOTENCY', 'customer-a', ?, ?, ?, '积分兑换必须防止重复扣减',
                '以会员与兑换请求编号作为幂等键，相同请求不得重复扣减积分。', ?, '小张', ?, ?)
            ON CONFLICT(req_id) DO NOTHING
            """,
            (_DEMO_TEAM, thread_id if source else "", source_pk, zhang, now, now),
        )
        conn.execute(
            """
            INSERT INTO team_experiences(exp_id, project_id, user_group_id, title, applicable_when,
                not_applicable_when, action_steps, reviewed_by, reviewed_by_name, author_user_id,
                status, created_at, published_at, updated_at)
            VALUES ('E-POINTS-VERIFY', 'customer-a', ?, '资金或积分变更需列出对账与退回验证',
                '资金或积分账户发生变更', '仅调整页面展示时', '核对账本与操作流水，验证失败路径及退回后余额。',
                ?, '陈敏', ?, 'published', ?, ?, ?) ON CONFLICT(exp_id) DO NOTHING
            """,
            (_DEMO_TEAM, chen, chen, now, now, now),
        )
        rule = {
            "req_id": "R-POINTS-IDEMPOTENCY",
            "requirement_id": "R-POINTS-IDEMPOTENCY",
            "version": 1,
            "requirement_version": 1,
            "msg_pk": source_pk,
            "citation_code": f"#M-{source_pk}" if source_pk else "#R-POINTS-IDEMPOTENCY",
            "owner_user_id": zhang,
            "owner_name": "小张",
            "quote_excerpt": "积分兑换必须防止重复扣减",
        }
        experience = {
            "exp_id": "E-POINTS-VERIFY",
            "version": 1,
            "title": "资金或积分变更需列出对账与退回验证",
            "author_user_id": chen,
            "author_name": "陈敏",
        }
        if _seed_task(
            conn,
            group_id=_MAIN_TASK,
            creator=li,
            approver=li,
            approver_name=current_user_name,
            title="客户 A 会员积分系统方案",
            project="customer-a",
            goal="明确积分兑换、扣减幂等与对账验收",
            drafts=[
                "# 客户 A 会员积分系统方案\n\n## 兑换规则\n账户余额不能为负，兑换请求使用幂等键。\n",
                "# 客户 A 会员积分系统方案\n\n## 兑换规则\n账户余额不能为负，兑换请求使用幂等键。\n\n"
                "## 验收\n- 同一兑换请求重复提交，仅记一条积分流水。\n- 兑换失败后核对账本，退回积分恢复原余额。\n",
            ],
            now=now - 120,
            citations=[rule],
            experiences=[experience],
        ):
            _bind_requirement(conn, _MAIN_TASK, rule)
            _put_collaborator(
                conn, _MAIN_TASK, zhang, status="pending", focus="确认兑换幂等键和扣减边界"
            )
            _put_collaborator(
                conn, _MAIN_TASK, chen, status="confirmed", focus="核对积分对账与退回验收"
            )
            _insert_human_request(
                conn,
                _MAIN_TASK,
                li,
                zhang,
                "兑换幂等键按什么范围唯一？",
                "重复请求只允许扣减一次。",
                ["会员 + 请求编号", "全局请求编号"],
            )
        if _seed_task(
            conn,
            group_id=_API_TASK,
            creator=zhang,
            approver=chen,
            approver_name="陈敏",
            title="客户 A 积分兑换接口方案",
            project="customer-a",
            goal="定义积分兑换接口和异常边界",
            drafts=[
                "# 客户 A 积分兑换接口方案\n\n| 场景 | 结果 |\n| --- | --- |\n"
                "| 同一幂等键重放 | 返回原兑换结果 |\n| 余额不足 | 拒绝兑换 |\n\n优惠券与双倍积分不可叠加。\n",
            ],
            now=now - 360,
            citations=[rule],
        ):
            _bind_requirement(conn, _API_TASK, rule)
            _put_collaborator(
                conn, _API_TASK, li, status="pending", focus="确认优惠券和积分叠加策略"
            )
            _put_collaborator(conn, _API_TASK, zhang, status="confirmed", focus="确认兑换接口")
            _insert_human_request(
                conn,
                _API_TASK,
                zhang,
                li,
                "优惠券与双倍积分能否叠加？",
                "这会影响兑换接口的计价逻辑。",
                ["不可叠加", "允许叠加"],
            )
        _seed_task(
            conn,
            group_id=_REVIEW_TASK,
            creator=chen,
            approver=chen,
            approver_name="陈敏",
            title="Q4 渠道复盘报告",
            project="q4-review",
            goal="整理各渠道线索转化与下一季度改进项",
            drafts=[
                "# Q4 渠道复盘报告\n\n| 渠道 | 有效线索 | 转化率 |\n| --- | ---: | ---: |\n"
                "| 直客渠道 | 180 | 18% |\n| 合作伙伴 | 92 | 14% |\n\n"
                "下一季度统一线索归因口径，并按周复核渠道转化。\n",
            ],
            now=now - 720,
            completed=True,
        )
    return get_workspace_bundle(db, li, group_id=_MAIN_TASK, team_id=_DEMO_TEAM)
