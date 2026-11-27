"""Demo workspace seeding & production-safe demo reset."""

from __future__ import annotations

import json
import os
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError

from .common import DEFAULT_PIPELINE_ROLES, _now, _sha256
from .pipeline import _append_group_msg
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


def ensure_demo_seeded(
    db: DatabasePool, current_user_id: int = 1, current_user_name: str = "小李"
) -> dict[str, Any]:
    """Idempotently seed all 3 demo users, 4 tasks, public thread #M-402, and experiences #E-12/#E-13."""
    ts = _now()
    with db.transaction() as conn:
        conn.execute(
            """
            INSERT INTO users(id, username, password_hash, role, display_name, created_at)
            VALUES (1, 'xiaoli', 'demo_nologin', 'admin', '小李', ?)
            ON CONFLICT(id) DO NOTHING
            """,
            (ts,),
        )
        zhang = conn.execute("SELECT id FROM users WHERE username = 'xiaozhang_demo'").fetchone()
        if zhang is None:
            conn.execute(
                """
                INSERT INTO users(username, password_hash, role, display_name, created_at)
                VALUES ('xiaozhang_demo', 'demo_nologin', 'user', '小张', ?)
                """,
                (ts,),
            )
            zhang = conn.execute("SELECT id FROM users WHERE username = 'xiaozhang_demo'").fetchone()
        zhang_id = int(zhang["id"])

        ext = conn.execute("SELECT id FROM users WHERE username = 'wang_external'").fetchone()
        if ext is None:
            conn.execute(
                """
                INSERT INTO users(username, password_hash, role, display_name, created_at)
                VALUES ('wang_external', 'demo_nologin', 'user', '王外部', ?)
                """,
                (ts,),
            )
            ext = conn.execute("SELECT id FROM users WHERE username = 'wang_external'").fetchone()
        ext_id = int(ext["id"])

        ug_id = "ug_ai_team_default"
        conn.execute(
            """
            INSERT INTO user_group(user_group_id, name, description, created_at, updated_at)
            VALUES (?, '通用 AI 团队', '人与 AI 协作、积累经验的智能组织团队', ?, ?)
            ON CONFLICT(user_group_id) DO NOTHING
            """,
            (ug_id, ts, ts),
        )
        ug_ext_id = "ug_external_isolated"
        conn.execute(
            """
            INSERT INTO user_group(user_group_id, name, description, created_at, updated_at)
            VALUES (?, '外部隔离团队', '用于验证跨团队物理隔离的外部组织', ?, ?)
            ON CONFLICT(user_group_id) DO NOTHING
            """,
            (ug_ext_id, ts, ts),
        )
        for uid in {int(current_user_id), 1, zhang_id}:
            conn.execute(
                """
                INSERT INTO user_group_member(user_group_id, user_id, created_at)
                VALUES (?, ?, ?)
                ON CONFLICT(user_group_id, user_id) DO NOTHING
                """,
                (ug_id, uid, ts),
            )
        conn.execute(
            """
            INSERT INTO user_group_member(user_group_id, user_id, created_at)
            VALUES (?, ?, ?)
            ON CONFLICT(user_group_id, user_id) DO NOTHING
            """,
            (ug_ext_id, ext_id, ts),
        )

        demo_agents = [
            ("agent_zhang_assistant", zhang_id, "小张的专属助手", "小张的日常项目助手"),
            ("agent_assistant_u1", 1, "小李的专属助手", "小李的日常项目助手"),
            ("agent_assistant_ext", ext_id, "王外部的专属助手", "外部团队专属助手"),
            ("ai-planner", 1, "规划 AI", "负责任务拆解、上下文检索与团队经验候选提炼"),
            ("ai-executor", 1, "执行 AI", "负责按项目要求与团队经验生成交付物正文"),
            ("ai-checker", 1, "检查 AI", "负责核对验收标准与自动修订"),
        ]
        for aid, a_uid, a_name, a_desc in demo_agents:
            conn.execute(
                """
                INSERT INTO agents(agent_id, user_id, name, description, enabled, created_at, updated_at)
                VALUES (?, ?, ?, ?, 1, ?, ?)
                ON CONFLICT(agent_id) DO NOTHING
                """,
                (aid, a_uid, a_name, a_desc, ts, ts),
            )

        zhang_thread_id = "thread_zhang_customer_a"
        conn.execute(
            """
            INSERT INTO threads(
              thread_id, agent_id, user_id, channel_type, session_key,
              title, pinned, last_active, created_at, project_id, visibility, user_group_id
            ) VALUES (
              ?, 'agent_zhang_assistant', ?, 'web', 'web:zhang:customer-a',
              '小张 × 专属助手 · 客户 A 报告项目', 1, ?, ?, 'customer-a', 'public', ?
            )
            ON CONFLICT(thread_id) DO UPDATE SET visibility = 'public', project_id = 'customer-a', user_group_id = excluded.user_group_id
            """,
            (zhang_thread_id, zhang_id, ts - 3600, ts - 7200, ug_id),
        )
        m402 = conn.execute("SELECT id FROM thread_messages WHERE id = 402").fetchone()
        if m402 is None:
            for pk, seq, mid, role, payload in [
                (
                    400,
                    1,
                    "msg_zhang_400",
                    "user",
                    {
                        "role": "user",
                        "content": "刚跟客户 A 负责人对完需求，他们老板习惯快速看核心结论，对报告篇幅有明确要求。",
                        "time_label": "昨日 18:08",
                    },
                ),
                (
                    401,
                    2,
                    "msg_zhang_401",
                    "assistant",
                    {
                        "role": "assistant",
                        "content": "建议将正式正文控制在 10 页左右，把完整访谈记录和明细数据放到附录，这样审阅效率最高。",
                        "time_label": "昨日 18:09",
                    },
                ),
                (
                    402,
                    3,
                    "msg_zhang_402",
                    "user",
                    {
                        "role": "user",
                        "content": "客户确认了：报告正文不超过 10 页，详细数据放附录。这条可以直接标记为客户 A 项目要求，后面写报告的 AI 都按这个来。",
                        "time_label": "昨日 18:10",
                    },
                ),
            ]:
                conn.execute(
                    """
                    INSERT INTO thread_messages(id, thread_id, seq, message_id, role, message_json, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(id) DO NOTHING
                    """,
                    (pk, zhang_thread_id, seq, mid, role, json.dumps(payload, ensure_ascii=False), ts - 3600),
                )

        li_thread_id = "thread_li_customer_a"
        conn.execute(
            """
            INSERT INTO threads(
              thread_id, agent_id, user_id, channel_type, session_key,
              title, pinned, last_active, created_at, project_id, visibility, user_group_id
            ) VALUES (
              ?, 'agent_assistant_u1', 1, 'web', 'web:1:customer-a',
              '小李 × 专属助手 · 客户 A 需求与验收梳理', 1, ?, ?, 'customer-a', 'public', ?
            )
            ON CONFLICT(thread_id) DO NOTHING
            """,
            (li_thread_id, ts - 1800, ts - 2400, ug_id),
        )
        li_has_msg = conn.execute(
            "SELECT 1 FROM thread_messages WHERE thread_id = ?", (li_thread_id,)
        ).fetchone()
        if li_has_msg is None:
            for seq, mid, role, payload in [
                (
                    1,
                    "msg_li_101",
                    "user",
                    {
                        "role": "user",
                        "content": "本季度所有客户正式需求说明，首版都必须附带可测试验收条件，避免研发返工。",
                        "time_label": "今日 14:20",
                    },
                ),
                (
                    2,
                    "msg_li_102",
                    "assistant",
                    {
                        "role": "assistant",
                        "content": "明白！已为你记录这条工作背景。如果需要全团队工作 AI 在生成文档时强制遵守，可以点击你上方消息旁的「✓ 确认为项目要求」，或在团队经验库中启用 #E-12。",
                        "time_label": "今日 14:21",
                    },
                ),
            ]:
                conn.execute(
                    """
                    INSERT INTO thread_messages(thread_id, seq, message_id, role, message_json, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(thread_id, seq) DO NOTHING
                    """,
                    (li_thread_id, seq, mid, role, json.dumps(payload, ensure_ascii=False), ts - 1800),
                )

        conn.execute(
            """
            INSERT INTO project_requirements(
              req_id, project_id, user_group_id, source_thread_id, source_msg_pk,
              title, statement, status, version, confirmed_by, confirmed_by_name,
              created_at, updated_at
            ) VALUES (
              'M-402', 'customer-a', ?, ?, 402,
              '客户 A 报告篇幅与附录约束',
              '客户要求报告正文不超过 10 页，详细数据放附录。',
              'active', 1, ?, '小张', ?, ?
            )
            ON CONFLICT(req_id) DO NOTHING
            """,
            (ug_id, zhang_thread_id, zhang_id, ts - 3500, ts - 3500),
        )

        conn.execute(
            """
            INSERT INTO team_experiences(
              exp_id, project_id, user_group_id, title, applicable_when, not_applicable_when,
              action_steps, source_group_id, source_revision_note,
              reviewed_by, reviewed_by_name, status, version, created_at, published_at, updated_at
            ) VALUES (
              'E-12', 'customer-a', ?,
              '输出正式需求说明时，每项功能须补充可测试的验收条件。',
              '输出正式需求说明时',
              '仅整理访谈原文、尚未形成需求时',
              '为每项功能补充可测试的验收条件与异常边界。',
              'group_huadong_interview',
              '来源：华东客户访谈整理任务验收沉淀',
              1, '小李', 'published', 1, ?, ?, ?
            )
            ON CONFLICT(exp_id) DO NOTHING
            """,
            (ug_id, ts - 86400, ts - 86400, ts - 86400),
        )
        conn.execute(
            """
            INSERT INTO team_experiences(
              exp_id, project_id, user_group_id, title, applicable_when, not_applicable_when,
              action_steps, source_group_id, source_revision_note,
              status, version, created_at, updated_at
            ) VALUES (
              'E-13', 'customer-a', ?,
              '生成正式需求说明时，为每项核心功能自动补充可测试的验收条件与异常边界',
              '输出正式需求说明时',
              '仅整理访谈原文时',
              '1. 读写边界校验；2. 原消息 ID 溯源绑定；3. 版本锁验旧批准自动失效。',
              'group_customer_a_spec',
              '来源：本任务 v1→v2 退回修正 · 未审核前不进入生效库',
              'candidate', 1, ?, ?
            )
            ON CONFLICT(exp_id) DO NOTHING
            """,
            (ug_id, ts - 120, ts - 120),
        )

        seed_groups = [
            ("group_customer_a_spec", 1, "客户 A 需求说明", "customer-a", "awaiting_human", 1, 2, 2500, 620, 2, ts - 1800),
            ("group_q4_channel", 1, "Q4 渠道复盘报告", "q4-review", "executing", 0, 2, 2500, 410, 1, ts - 2400),
            ("group_supplier_list", 1, "供应商准入清单", "supplier", "need_info", 0, 2, 2000, 180, 1, ts - 3600),
            ("group_huadong_interview", 1, "华东客户访谈整理", "customer-a", "approved", 1, 2, 2500, 540, 1, ts - 86400),
        ]
        for gid, uid, name, pid, stage, rev, max_rev, lim, used, cur_v, c_at in seed_groups:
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
                  ?, ?, ?, 'ai-planner',
                  '["ai-planner","ai-executor","ai-checker"]', 'admin_first',
                  NULL, '', ?, ?,
                  'ai-planner', 'ai-executor', 'ai-checker',
                  ?, ?, ?, ?, ?, ?,
                  'task', ?, ?
                )
                ON CONFLICT(group_id) DO NOTHING
                """,
                (
                    gid, uid, name, c_at, pid, stage, rev, max_rev, lim, used, cur_v,
                    ug_ext_id if uid == ext_id else ug_id,
                    json.dumps(DEFAULT_PIPELINE_ROLES, ensure_ascii=False),
                ),
            )

        main_gid = "group_customer_a_spec"
        conn.execute(
            """
            INSERT INTO group_requirement_bindings(group_id, req_id, bound_version, stale_alerted)
            VALUES (?, 'M-402', 1, 0)
            ON CONFLICT(group_id, req_id) DO NOTHING
            """,
            (main_gid,),
        )
        conn.execute(
            """
            INSERT INTO bot_group_citations(
              group_id, source_thread_id, source_msg_pk, source_message_id,
              owner_user_id, owner_name, quote_excerpt, requirement_id, created_at
            ) VALUES (
              ?, ?, 402, 'msg_zhang_402', ?, '小张',
              '客户要求报告正文不超过 10 页，详细数据放附录。', 'M-402', ?
            )
            ON CONFLICT(group_id, source_msg_pk) DO NOTHING
            """,
            (main_gid, zhang_thread_id, zhang_id, ts - 1500),
        )

        citations_main = json.dumps(
            [
                {
                    "msg_pk": 402,
                    "citation_code": "#M-402",
                    "owner_name": "小张",
                    "quote_excerpt": "客户要求报告正文不超过 10 页，详细数据放附录。",
                    "requirement_id": "M-402",
                }
            ],
            ensure_ascii=False,
        )
        exp_e12 = json.dumps(
            [
                {
                    "exp_id": "E-12",
                    "version": 1,
                    "title": "输出正式需求说明时，每项功能须补充可测试的验收条件。",
                }
            ],
            ensure_ascii=False,
        )

        if conn.execute(
            "SELECT 1 FROM deliverable_versions WHERE group_id = ?", (main_gid,)
        ).fetchone() is None:
            v1_md = (
                "# 客户 A 智能协作平台需求说明 (v1 初稿)\n\n"
                "## 1. 项目交付约束与范围\n"
                "首版聚焦可审阅文档交付与组织上下文复用，正式交付报告正文严格控制在 10 页以内，"
                "原始访谈统计与对照明细统一归入附录章节。\n\n"
                "## 3. 核心功能描述\n"
                "支持团队公开工作对话检索、任务交付物审阅与经验沉淀复用。\n"
            )
            v2_md = (
                "# 客户 A 智能协作平台需求说明\n\n"
                "## 1. 项目交付约束与范围\n"
                "首版聚焦可审阅文档交付与组织上下文复用，正式交付报告正文严格控制在 10 页以内，"
                "原始访谈统计与对照明细统一归入附录章节。\n\n"
                "## 3. 核心功能与可测试验收标准\n"
                "① 读写边界：成员 A 公开对话自动存档，成员 B 仅可只读检索、不可代发确认\n"
                "② 来源追溯：工作 AI 产出正文须绑定原消息 ID，点击可展开原文前后文\n"
                "③ 版本锁验：交付物修订后旧版本批准自动失效，须由负责人重新确认\n"
            )
            conn.execute(
                """
                INSERT INTO deliverable_versions(
                  group_id, version, title, content_md, content_hash,
                  page_summary, input_doc_name, author_agent_id, checker_agent_id,
                  checker_verdict, checker_summary, human_status, human_reviewer_id,
                  human_comment, citations_json, experiences_json, created_at, reviewed_at
                ) VALUES (?, 1, '客户 A 智能协作平台需求说明', ?, ?, '正文 7/10 页', '客户访谈记录.md',
                          'ai-executor', 'ai-checker', 'rejected',
                          '初稿已完成，但第 3 章缺少可测试验收条件', 'rejected', 1,
                          '小李退回：第 3 章缺少可测试的验收条件', ?, '[]', ?, ?)
                """,
                (main_gid, v1_md, _sha256(v1_md), citations_main, ts - 600, ts - 300),
            )
            conn.execute(
                """
                INSERT INTO deliverable_versions(
                  group_id, version, title, content_md, content_hash,
                  page_summary, input_doc_name, author_agent_id, checker_agent_id,
                  checker_verdict, checker_summary, human_status,
                  citations_json, experiences_json, created_at
                ) VALUES (?, 2, '客户 A 智能协作平台需求说明', ?, ?, '正文 8/10 页 ✓', '客户访谈记录.md',
                          'ai-executor', 'ai-checker', 'passed',
                          '检查 AI 补全 6 项验收标准 · 引用经验 #E-12 v1', 'pending',
                          ?, ?, ?)
                """,
                (main_gid, v2_md, _sha256(v2_md), citations_main, exp_e12, ts - 180),
            )

        other_deliverables = [
            (
                "group_q4_channel",
                "Q4 渠道复盘报告",
                "# Q4 渠道复盘报告 (v1 编写中)\n\n## 1. 复盘口径与数据来源\n执行 AI 正在交叉核对华东、华南 3 条公开对话中的渠道返点与 ROI 统计数据。\n\n## 2. 初步发现\n① 直客渠道转化率提升 18%；\n② 合作伙伴线索跟进周期缩短 2.4 天。\n",
                "正文 5/10 页",
                "Q4渠道数据汇总.md",
                "pending",
                "执行 AI 正在交叉核对 3 条公开对话数据",
                "pending",
            ),
            (
                "group_supplier_list",
                "供应商准入清单",
                "# 供应商准入清单 (待补充信息)\n\n## 1. 待补充项\n⚠️ 规划 AI 检查发现缺少「最小交付周期约束」与「质量违约扣款标准」，请负责人小李在左侧或中栏补充后继续生成。\n",
                "待补充",
                "供应商初筛表.txt",
                "pending",
                "规划 AI：缺少交付周期约束，等待负责人补充",
                "pending",
            ),
            (
                "group_huadong_interview",
                "华东客户访谈整理",
                "# 华东客户访谈整理 (v1 已验收锁定)\n\n## 1. 核心诉求汇总\n- 客户希望所有正式需求说明都附带可测试的验收标准；\n- 历史沟通中的项目约束必须可追溯至原发言人。\n\n## 2. 已沉淀组织经验\n本任务已通过人工验收，并提炼发布团队经验 `#E-12 v1`。\n",
                "正文 6/10 页 ✓",
                "华东客户访谈录音转写.txt",
                "passed",
                "检查 AI 核对通过，已验收并沉淀经验 #E-12 v1",
                "approved",
            ),
        ]
        for gid, d_title, d_md, pg_sum, in_doc, cv, csum, hst in other_deliverables:
            if conn.execute(
                "SELECT 1 FROM deliverable_versions WHERE group_id = ?", (gid,)
            ).fetchone() is None:
                conn.execute(
                    """
                    INSERT INTO deliverable_versions(
                      group_id, version, title, content_md, content_hash,
                      page_summary, input_doc_name, author_agent_id, checker_agent_id,
                      checker_verdict, checker_summary, human_status, human_reviewer_id,
                      citations_json, experiences_json, created_at, reviewed_at
                    ) VALUES (?, 1, ?, ?, ?, ?, ?, 'ai-executor', 'ai-checker', ?, ?, ?, ?, '[]', ?, ?, ?)
                    """,
                    (
                        gid,
                        d_title,
                        d_md,
                        _sha256(d_md),
                        pg_sum,
                        in_doc,
                        cv,
                        csum,
                        hst,
                        1 if hst == "approved" else None,
                        exp_e12 if gid == "group_huadong_interview" else "[]",
                        ts - 1000,
                        ts - 500 if hst == "approved" else None,
                    ),
                )

    with db.connect() as conn:
        has_main_msgs = conn.execute(
            "SELECT 1 FROM bot_group_messages WHERE group_id = ?", ("group_customer_a_spec",)
        ).fetchone()
    if has_main_msgs is None:
        _append_group_msg(
            db,
            group_id="group_customer_a_spec",
            role="assistant",
            agent_id="ai-executor",
            slot="seed:exec",
            text="已基于《客户 A 访谈记录.md》生成 v1 初稿，并在团队公开对话中检索到以下已确认项目要求：",
            request_id="seed-main-1",
            created_at=ts - 420,
        )
        _append_group_msg(
            db,
            group_id="group_customer_a_spec",
            role="user",
            agent_id="user:1:小李",
            slot="seed:human",
            text="方向准确，页数控制很好 👍 @检查 AI\n但第 3 章功能描述缺少可测试的验收标准，先退回修改一版。",
            request_id="seed-main-2",
            created_at=ts - 300,
        )
        _append_group_msg(
            db,
            group_id="group_customer_a_spec",
            role="assistant",
            agent_id="ai-checker",
            slot="seed:check",
            text="收到退回意见，已完成自动修订 v2（第 1/2 次），匹配并应用团队经验库规范：",
            request_id="seed-main-3",
            created_at=ts - 240,
        )
        _append_group_msg(
            db,
            group_id="group_q4_channel",
            role="assistant",
            agent_id="ai-executor",
            slot="seed:q4",
            text="正在交叉核对华东与华南区 3 条团队公开对话中的 Q4 渠道数据，稍后提交检查 AI 审核。",
            request_id="seed-q4-1",
            created_at=ts - 1200,
        )
        _append_group_msg(
            db,
            group_id="group_supplier_list",
            role="assistant",
            agent_id="ai-planner",
            slot="seed:sup",
            text="⚠️ 规划 AI 发现输入资料缺少「最短交付周期约束」，任务已暂停等待负责人补充信息。",
            request_id="seed-sup-1",
            created_at=ts - 2000,
        )
        _append_group_msg(
            db,
            group_id="group_huadong_interview",
            role="assistant",
            agent_id="ai-planner",
            slot="seed:hd",
            text="✓ v1 验收结论已归档，新经验「#E-12 v1」已审核发布至团队经验库，后续同类需求说明任务将自动复用！",
            request_id="seed-hd-1",
            created_at=ts - 80000,
        )

    return get_workspace_bundle(db, current_user_id, group_id="group_customer_a_spec")
