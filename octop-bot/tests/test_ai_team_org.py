"""Comprehensive Route A verification tests for Intelligent Organization (ai-team) on Octop Bot (v27)."""

from __future__ import annotations

import pathlib
import tempfile

from octop.infra.bot_groups import ai_team
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.errors import OctopError


def _expect_error(fn, expected_status: int | None = None) -> None:
    try:
        fn()
    except OctopError as exc:
        if expected_status is not None:
            assert exc.status == expected_status, f"Expected HTTP {expected_status}, got {exc.status}"
        return
    except ValueError:
        if expected_status is None:
            return
        raise
    raise AssertionError("Expected exception was not raised")


def run_all_tests() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        db_path = pathlib.Path(tmp) / "test_octop_route_a.db"
        pool = SqlitePool(db_path)
        try:
            # 1. Migration & 3-user / 4-task Seeding
            run_migrations(pool)
            with pool.connect() as conn:
                ver = conn.execute("SELECT version FROM _schema_version").fetchone()[0]
                assert ver >= 28, f"Expected schema version >= 28, got {ver}"
            bundle = ai_team.ensure_demo_seeded(pool, 1, "小李")
            same_team_users = {u["username"]: u for u in bundle["users"]}
            assert {"xiaoli", "xiaozhang_demo"}.issubset(same_team_users.keys())
            assert "wang_external" not in same_team_users, "Isolated external user must not leak into team member list"
            users = {u["username"]: u for u in ai_team.list_demo_users(pool)}
            assert {"xiaoli", "xiaozhang_demo", "wang_external"}.issubset(users.keys())
            li_id = users["xiaoli"]["id"]
            zhang_id = users["xiaozhang_demo"]["id"]
            ext_id = users["wang_external"]["id"]
            assert len(bundle["tasks"]) == 4
            assert bundle["group"]["pipeline_stage"] == "awaiting_human"
            assert bundle["group"]["current_version"] == 2
            print("[1/14] Migration v28 + 3 users + 4 tasks seeded OK")

            # 2. Citation Provenance Drawer (#M-402)
            prov_li = ai_team.get_citation_provenance(pool, caller_user_id=li_id, msg_pk=402)
            assert prov_li["observer_readonly"] is True
            assert prov_li["requirement"]["req_id"] == "M-402"
            assert any(
                m["is_ai_suggestion"] and m["badge"] == "AI 建议 · 非约束"
                for m in prov_li["context_messages"]
            )
            prov_zhang = ai_team.get_citation_provenance(pool, caller_user_id=zhang_id, msg_pk=402)
            assert prov_zhang["observer_readonly"] is False
            print("[2/10] Citation provenance drawer & AI non-binding tag verified OK")

            # 3. Bystander Read-Only & Non-Owner Approval Lock (403)
            _expect_error(
                lambda: ai_team.confirm_project_requirement(
                    pool,
                    caller_user_id=li_id,
                    caller_name="小李",
                    thread_id="thread_zhang_customer_a",
                    msg_pk=402,
                    title="越权",
                    statement="越权",
                ),
                expected_status=403,
            )
            _expect_error(
                lambda: ai_team.update_or_revoke_requirement(
                    pool, caller_user_id=li_id, req_id="M-402", new_statement="小李越权改小张要求"
                ),
                expected_status=403,
            )
            _expect_error(
                lambda: ai_team.approve_deliverable_version(
                    pool, caller_user_id=zhang_id, group_id="group_customer_a_spec", version=2
                ),
                expected_status=403,
            )
            print("[3/10] Bystander & non-owner 403 write locks verified OK")

            # 4. Cross-Team Physical Isolation (王外部 vs 通用 AI 团队)
            ext_bundle = ai_team.get_workspace_bundle(pool, ext_id)
            assert len(ext_bundle["tasks"]) == 0
            assert len(ext_bundle["public_threads"]) == 0
            assert len(ext_bundle["team_experiences"]) == 0
            _expect_error(
                lambda: ai_team.get_citation_provenance(pool, caller_user_id=ext_id, msg_pk=402),
                expected_status=403,
            )
            _expect_error(
                lambda: ai_team.publish_experience(
                    pool, caller_user_id=ext_id, caller_name="王外部", exp_id="E-13"
                ),
                expected_status=403,
            )
            ext_task = ai_team.create_task_and_run_pipeline(
                pool,
                caller_user_id=ext_id,
                name="外部团队独立方案",
                project_id="customer-a",
                goal="测试跨团队不泄露经验与公开对话",
                input_content="外部团队资料正文",
            )
            assert len(ext_task["group_citations"]) == 0
            assert len(ext_task["deliverable_versions"][0]["experiences"]) == 0
            print("[4/10] Cross-team physical isolation (tasks/dialogues/experiences) verified OK")

            # 5. 我的 AI: create thread, visibility toggle, chat, confirm/revise requirement -> stale alert
            th = ai_team.create_my_ai_thread(
                pool,
                caller_user_id=zhang_id,
                title="小张 × 专属助手 · 新客户约束",
                project_id="customer-a",
                visibility="private",
            )
            chat_res = ai_team.post_my_ai_message(
                pool,
                caller_user_id=zhang_id,
                thread_id=th["thread_id"],
                content="客户额外要求：附录需包含风险评估矩阵。",
            )
            user_pk = chat_res["user_message"]["msg_pk"]
            ai_pk = chat_res["assistant_message"]["msg_pk"]
            # Private thread invisible to 小李
            assert all(t["msg_pk"] != user_pk for t in ai_team.list_team_public_threads(pool, caller_user_id=li_id))
            # Cannot confirm AI suggestion as formal requirement
            _expect_error(
                lambda: ai_team.confirm_project_requirement(
                    pool,
                    caller_user_id=zhang_id,
                    caller_name="小张",
                    thread_id=th["thread_id"],
                    msg_pk=ai_pk,
                    title="AI 建议",
                    statement="不能直接确认 AI 建议",
                )
            )
            # Confirm human message -> auto-sets thread public & searchable by 小李
            req_new = ai_team.confirm_project_requirement(
                pool,
                caller_user_id=zhang_id,
                caller_name="小张",
                thread_id=th["thread_id"],
                msg_pk=user_pk,
                title="附录风险评估要求",
                statement="附录需包含风险评估矩阵。",
                project_id="customer-a",
            )
            assert req_new["status"] == "active"
            assert any(t["msg_pk"] == user_pk for t in ai_team.list_team_public_threads(pool, caller_user_id=li_id))

            # Revise #M-402 as 小张 -> active task group_customer_a_spec gets stale alert
            rev_req = ai_team.update_or_revoke_requirement(
                pool,
                caller_user_id=zhang_id,
                req_id="M-402",
                new_statement="客户最新确认：报告正文不超过 8 页，详细数据放附录。",
            )
            assert rev_req["version"] == 2
            assert "group_customer_a_spec" in rev_req["alerted_groups"]
            b_alert = ai_team.get_workspace_bundle(pool, li_id, group_id="group_customer_a_spec")
            assert "M-402" in b_alert["stale_requirement_ids"]
            assert any("依据变更联动提醒" in m["text"] for m in b_alert["group_messages"])
            print("[5/10] My AI thread + private/public + requirement confirm & stale alert verified OK")

            # 6. Create Task & Run Fixed 3-Role Pipeline (auto-citing active reqs & published exps only)
            empty_task = ai_team.create_task_and_run_pipeline(
                pool, caller_user_id=li_id, name="信息不足任务", project_id="customer-a", goal="", input_content=""
            )
            assert empty_task["group"]["pipeline_stage"] == "need_info"

            full_task = ai_team.create_task_and_run_pipeline(
                pool,
                caller_user_id=li_id,
                name="客户 A 架构评审说明",
                project_id="customer-a",
                goal="输出客户 A 架构评审正式文档",
                input_doc_name="架构访谈.md",
                input_content="客户重点关注数据隔离与版本可追溯。",
            )
            assert full_task["group"]["pipeline_stage"] == "awaiting_human"
            assert len(full_task["group_citations"]) >= 1
            exp_ids_applied = {e["exp_id"] for e in full_task["deliverable_versions"][0]["experiences"]}
            assert "E-12" in exp_ids_applied
            assert "E-13" not in exp_ids_applied, "Unreviewed candidate E-13 must NOT enter active matching"
            print("[6/10] 3-role pipeline + need_info + candidate experience isolation verified OK")

            # 7. Posting info on a need_info task auto-advances to awaiting_human
            sup_res = ai_team.post_task_message(
                pool,
                caller_user_id=li_id,
                group_id="group_supplier_list",
                text="最短交付周期 14 天，逾期每天扣款 0.5%。",
            )
            assert sup_res["generated_version"] is not None
            assert sup_res["generated_version"]["pipeline_stage"] == "awaiting_human"
            print("[7/10] Task composer + need_info auto-advance to awaiting_human verified OK")

            # 8. Attach citation to task
            cite_att = ai_team.attach_citation_to_group(
                pool, caller_user_id=li_id, group_id="group_supplier_list", msg_pk=402
            )
            assert cite_att["citation_code"] == "#M-402"
            print("[8/10] Manual citation attachment (+ 引用团队对话) verified OK")

            # 9. Version Lock & 2-Revision Circuit Breaker
            app_res = ai_team.approve_deliverable_version(
                pool, caller_user_id=li_id, group_id="group_customer_a_spec", version=2
            )
            assert app_res["human_status"] == "approved"
            v3_res = ai_team.create_deliverable_version(
                pool, group_id="group_customer_a_spec", title="客户 A 需求说明", content_md="# v3 正文"
            )
            assert v3_res["version"] == 3
            ov3 = ai_team.get_workspace_bundle(pool, li_id, group_id="group_customer_a_spec")
            statuses = {v["version"]: v["human_status"] for v in ov3["deliverable_versions"]}
            assert statuses[2] == "superseded" and statuses[3] == "pending"

            rej1 = ai_team.reject_deliverable_version(
                pool,
                caller_user_id=li_id,
                caller_name="小李",
                group_id="group_customer_a_spec",
                version=3,
                comment="补充异常边界测试条件",
            )
            assert rej1["new_version"] == 4 and rej1["revision_count"] == 2
            rej2 = ai_team.reject_deliverable_version(
                pool,
                caller_user_id=li_id,
                caller_name="小李",
                group_id="group_customer_a_spec",
                version=4,
                comment="再次退回触发 2/2 熔断",
            )
            assert rej2["pipeline_stage"] == "halted"
            print("[9/10] Version lock + 2-revision circuit breaker verified OK")

            # 10. Experience publish/disable + LLM config persistence across reset_demo_data
            pub_res = ai_team.publish_experience(pool, caller_user_id=li_id, caller_name="小李", exp_id="E-13")
            assert pub_res["status"] == "published"
            dis_res = ai_team.disable_experience(pool, caller_user_id=li_id, exp_id="E-13")
            assert dis_res["status"] == "disabled"

            saved_llm = ai_team.save_llm_config(
                pool,
                base_url="https://api.deepseek.com/v1",
                model="deepseek-chat",
                api_key="sk-test1234567890abcd",
                enabled=True,
            )
            assert saved_llm["has_api_key"] is True and saved_llm["api_key"] == ""
            assert saved_llm["api_key_masked"].startswith("sk-t")

            # 11. Production safety guard on reset_demo_data & preservation of free 'chat' rooms
            _expect_error(lambda: ai_team.reset_demo_data(pool), expected_status=403)
            with pool.transaction() as conn:
                conn.execute(
                    """
                    INSERT INTO bot_groups(group_id, user_id, name, admin_id, member_ids, reply_mode, created_at, group_kind)
                    VALUES ('chat_free_room_1', ?, '原生自由多Bot群', 'ai-planner', '["ai-planner"]', 'admin_first', 1700000000, 'chat')
                    """,
                    (li_id,),
                )
            # Free chat room must NOT leak into ai-team tasks
            b_with_chat = ai_team.get_workspace_bundle(pool, li_id)
            assert all(t["group_id"] != "chat_free_room_1" for t in b_with_chat["tasks"])

            ai_team.reset_demo_data(pool, force=True)
            after_reset_llm = ai_team.get_llm_config(pool, mask_key=True)
            assert after_reset_llm["has_api_key"] is True, "reset_demo_data must preserve LLM config"
            with pool.connect() as conn:
                still_chat = conn.execute(
                    "SELECT group_kind FROM bot_groups WHERE group_id = 'chat_free_room_1'"
                ).fetchone()
                assert still_chat is not None and still_chat["group_kind"] == "chat"
            print("[10-11/14] Experience lifecycle + LLM persistence + prod reset guard & chat room safety OK")

            # 12. Multi-team scoping (team_id) & cross-team create_deliverable 403
            _expect_error(
                lambda: ai_team.create_deliverable_version(
                    pool,
                    group_id="group_customer_a_spec",
                    title="跨团队伪造交付物",
                    content_md="# forged",
                    caller_user_id=ext_id,
                ),
                expected_status=403,
            )
            li_teams = ai_team.list_my_teams(pool, li_id)
            assert any(t["team_id"] == "ug_ai_team_default" for t in li_teams)
            _expect_error(
                lambda: ai_team.get_workspace_bundle(pool, li_id, team_id="ug_external_isolated"),
                expected_status=403,
            )
            print("[12/14] Multi-team team_id scoping + cross-team deliverable write lock OK")

            # 13. Custom 1~N roles with custom system_prompt & private bot exclusion
            with pool.transaction() as conn:
                conn.execute(
                    """
                    INSERT INTO agents(agent_id, user_id, name, description, system_prompt, enabled, config_json, kind, is_shared, created_at, updated_at)
                    VALUES
                      ('role_arch', ?, '架构师 AI', '负责系统架构设计', '你是资深架构师，专注高可用与数据隔离。', 1, '{}', 'expert', 1, 1700000000, 1700000000),
                      ('role_qa', ?, '测试专家 AI', '负责边界与验收测试', '你是测试专家，输出可执行测试用例。', 1, '{}', 'expert', 1, 1700000000, 1700000000),
                      ('role_secret', ?, '私密助理', '私密不可入群', 'private', 1, '{"octop_bot":{"private":true}}', 'expert', 0, 1700000000, 1700000000)
                    """,
                    (li_id, li_id, li_id),
                )
            avail = {r["agent_id"] for r in ai_team.list_available_roles(pool, li_id)}
            assert "role_arch" in avail and "role_qa" in avail
            assert "role_secret" not in avail, "Private bots must never be eligible for shared tasks"
            _expect_error(
                lambda: ai_team.create_task_and_run_pipeline(
                    pool,
                    caller_user_id=li_id,
                    name="尝试塞入私密角色",
                    goal="测试拦截",
                    member_agent_ids=["role_secret"],
                )
            )
            custom_bundle = ai_team.create_task_and_run_pipeline(
                pool,
                caller_user_id=li_id,
                name="会员积分架构与测试方案",
                project_id="loyalty",
                goal="输出积分系统架构设计与测试方案",
                input_content="需要支持积分获取、核销与幂等防重。",
                member_agent_ids=["role_arch", "role_qa"],
            )
            assert custom_bundle["group"]["pipeline_stage"] == "awaiting_human"
            role_names = [r["name"] for r in custom_bundle["group"]["pipeline_roles"]]
            assert role_names == ["架构师 AI", "测试专家 AI"]
            assert any(m["sender_name"] == "架构师 AI" for m in custom_bundle["group_messages"])
            print("[13/14] Custom 1~N roles with system_prompt & private bot guard OK")

            # 14. Invite user_group_id auto-join on redemption
            from octop.infra.db.repos.invites import InviteRepo

            inv_repo = InviteRepo(pool)
            inv = inv_repo.create(
                code="TEAMINV1234",
                created_by=li_id,
                expires_at=ai_team._now() + 86400,
                user_group_id="ug_ai_team_default",
            )
            assert inv.user_group_id == "ug_ai_team_default"
            new_uid, _ = inv_repo.redeem_creating_user(
                code="TEAMINV1234",
                username="invited_member",
                password_hash="hashed_pw",
                display_name="新同事",
                locale="zh-CN",
            )
            assert li_id in ai_team.same_team_user_ids(pool, new_uid, team_id="ug_ai_team_default")
            print("[14/14] Invite user_group_id auto-join verified OK")
            print("\nALL 14 ROUTE-A & FUSION BACKEND TESTS PASSED!")
        finally:
            pool.close()


if __name__ == "__main__":
    run_all_tests()
