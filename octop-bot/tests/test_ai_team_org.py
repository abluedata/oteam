"""Comprehensive Route A verification tests for Intelligent Organization (ai-team) on Octop Bot (v27)."""

from __future__ import annotations

import io
import json
import pathlib
import tempfile
import time
import urllib.error
from unittest.mock import patch

import pytest

from octop.infra.bot_groups import ai_team
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.errors import ErrorCode, OctopError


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


def test_ai_team_org_route_a_and_fusion() -> None:
    run_all_tests()


def test_missing_thread_raises_not_found_not_attribute_error() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "missing_thread.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            with pytest.raises(OctopError) as ei1:
                ai_team.set_thread_visibility(
                    pool, caller_user_id=1, thread_id="nonexistent_tid", visibility="public"
                )
            assert ei1.value.code is ErrorCode.NOT_FOUND
            assert ei1.value.status == 404

            with pytest.raises(OctopError) as ei2:
                ai_team.post_my_ai_message(
                    pool, caller_user_id=1, thread_id="nonexistent_tid", content="hello"
                )
            assert ei2.value.code is ErrorCode.NOT_FOUND

            with pytest.raises(OctopError) as ei3:
                ai_team.confirm_project_requirement(
                    pool,
                    caller_user_id=1,
                    caller_name="小李",
                    thread_id="nonexistent_tid",
                    msg_pk=1,
                    title="t",
                    statement="s",
                )
            assert ei3.value.code is ErrorCode.NOT_FOUND
        finally:
            pool.close()


def test_llm_error_visible_and_unconfigured_zero_fake_cost() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "llm_err.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")

            # 1. Unconfigured LLM -> fallback_unconfigured, zero fake budget cost
            t_unconf = ai_team.create_task_and_run_pipeline(
                pool,
                caller_user_id=1,
                name="无模型配置任务",
                project_id="default",
                goal="验证无 Key 时不虚增成本",
                input_content="测试输入内容",
            )
            assert t_unconf["llm_mode"] == "fallback_unconfigured"
            assert t_unconf["llm_error"] is None
            assert t_unconf["group"]["budget_used_cents"] == 0

            # 2. Configured LLM failing with HTTP 401 -> explicit llm_error & system:llm_error message
            ai_team.save_llm_config(
                pool,
                base_url="https://api.example.com/v1",
                model="test-model",
                api_key="sk-invalid-key-1234",
                enabled=True,
            )
            err_body = io.BytesIO(b'{"error":{"message":"invalid api key"}}')
            http_err = urllib.error.HTTPError(
                url="https://api.example.com/v1/chat/completions",
                code=401,
                msg="Unauthorized",
                hdrs=None,  # type: ignore[arg-type]
                fp=err_body,
            )
            with patch("urllib.request.urlopen", side_effect=http_err):
                t_err = ai_team.create_task_and_run_pipeline(
                    pool,
                    caller_user_id=1,
                    name="模型报错显性化任务",
                    project_id="default",
                    goal="验证模型报错不会静默吞掉",
                    input_content="测试输入内容",
                )
            assert t_err["llm_mode"] == "fallback_error"
            assert t_err["llm_error"] and "HTTP 401" in t_err["llm_error"]
            assert any(
                m["slot"].startswith("system:llm_error") for m in t_err["group_messages"]
            )
        finally:
            pool.close()


class _FakeResp:
    def __init__(self, payload: dict) -> None:
        self._raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")

    def read(self) -> bytes:
        return self._raw

    def __enter__(self) -> _FakeResp:
        return self

    def __exit__(self, *args: object) -> None:
        return None


def test_llm_experience_extraction_json_and_generic_fallback() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "exp_llm.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")

            # Unconfigured fallback should be generic (no hardcoded "仅整理原始访谈记录")
            fields_fb, cost_fb, err_fb = ai_team._extract_experience_with_llm(
                pool,
                task_name="供应链风控方案",
                old_md="# old",
                revised_md="# new",
                comment="补充供应商黑名单校验",
            )
            assert cost_fb == 0 and err_fb is None
            assert "仅整理原始访谈记录" not in fields_fb["not_applicable_when"]
            assert "供应链风控方案" in fields_fb["title"]

            # Live LLM returns structured JSON experience
            ai_team.save_llm_config(
                pool,
                base_url="https://api.example.com/v1",
                model="test-model",
                api_key="sk-valid-key-1234",
                enabled=True,
            )
            llm_payload = {
                "choices": [
                    {
                        "message": {
                            "content": (
                                "```json\n"
                                + json.dumps(
                                    {
                                        "title": "风控方案需校验黑名单",
                                        "applicable_when": "编写供应商准入或风控方案时",
                                        "not_applicable_when": "处理纯财务报表汇总时",
                                        "action_steps": "1. 查询黑名单库；2. 阻断高风险主体",
                                    },
                                    ensure_ascii=False,
                                )
                                + "\n```"
                            )
                        }
                    }
                ],
                "usage": {"prompt_tokens": 500, "completion_tokens": 200, "total_tokens": 700},
            }
            with patch("urllib.request.urlopen", return_value=_FakeResp(llm_payload)):
                fields_live, cost_live, err_live = ai_team._extract_experience_with_llm(
                    pool,
                    task_name="供应链风控方案",
                    old_md="# old",
                    revised_md="# new",
                    comment="补充供应商黑名单校验",
                )
            assert err_live is None
            assert cost_live >= 1
            assert fields_live["title"] == "风控方案需校验黑名单"
            assert fields_live["not_applicable_when"] == "处理纯财务报表汇总时"
        finally:
            pool.close()


def test_async_task_and_reject_pipeline_completion() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "async_pipe.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")

            res = ai_team.create_task_and_run_pipeline(
                pool,
                caller_user_id=1,
                name="异步流水线任务",
                project_id="default",
                goal="验证后台异步执行到待测试",
                input_content="背景材料正文",
                async_run=True,
            )
            assert res["async_running"] is True
            gid = res["group"]["group_id"]

            # Wait up to 3s for background thread completion
            for _ in range(30):
                latest = ai_team.get_workspace_bundle(pool, 1, group_id=gid)
                if latest["group"]["pipeline_stage"] == "awaiting_human":
                    break
                time.sleep(0.1)
            assert latest["group"]["pipeline_stage"] == "awaiting_human"
            assert len(latest["deliverable_versions"]) == 1

            rej = ai_team.reject_deliverable_version(
                pool,
                caller_user_id=1,
                caller_name="小李",
                group_id=gid,
                version=1,
                comment="异步补充异常重试机制",
                async_run=True,
            )
            assert rej["async_running"] is True
            assert rej["pipeline_stage"] == "checking"

            for _ in range(30):
                latest2 = ai_team.get_workspace_bundle(pool, 1, group_id=gid)
                if (
                    latest2["group"]["pipeline_stage"] == "awaiting_human"
                    and latest2["group"]["current_version"] == 2
                ):
                    break
                time.sleep(0.1)
            assert latest2["group"]["pipeline_stage"] == "awaiting_human"
            assert latest2["group"]["current_version"] == 2
        finally:
            pool.close()


def test_public_threads_pagination_and_citation_relevance() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "search_cite.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            th = ai_team.create_my_ai_thread(
                pool, caller_user_id=1, title="支付网关幂等规范", project_id="pay", visibility="public"
            )
            m1 = ai_team.post_my_ai_message(
                pool, caller_user_id=1, thread_id=th["thread_id"], content="支付回调必须校验证书签名与幂等流水号"
            )
            ai_team.post_my_ai_message(
                pool, caller_user_id=1, thread_id=th["thread_id"], content="普通背景记录：周会时间调整"
            )
            ai_team.confirm_project_requirement(
                pool,
                caller_user_id=1,
                caller_name="小李",
                thread_id=th["thread_id"],
                msg_pk=m1["user_message"]["msg_pk"],
                title="支付回调验签与幂等",
                statement="支付回调必须校验证书签名与幂等流水号",
                project_id="pay",
            )

            all_hits = ai_team.list_team_public_threads(
                pool, caller_user_id=1, query="幂等", limit=10, offset=0
            )
            assert len(all_hits) >= 1
            page1 = ai_team.list_team_public_threads(
                pool, caller_user_id=1, limit=1, offset=0
            )
            page2 = ai_team.list_team_public_threads(
                pool, caller_user_id=1, limit=1, offset=1
            )
            assert len(page1) == 1 and len(page2) == 1
            assert page1[0]["msg_pk"] != page2[0]["msg_pk"]

            task = ai_team.create_task_and_run_pipeline(
                pool,
                caller_user_id=1,
                name="支付回调接入方案",
                project_id="pay",
                goal="设计支付回调验签与幂等流水号防重方案",
                input_content="需要对接第三方支付异步通知回调。",
            )
            cited_pks = {c["msg_pk"] for c in task["group_citations"]}
            assert m1["user_message"]["msg_pk"] in cited_pks
        finally:
            pool.close()


def test_sealed_provider_decryption_and_auto_fallback_resolution() -> None:
    from octop.infra.crypto.sealed_repos import SealedProviderRepo
    from octop.infra.db.repos.providers import ProviderRepo
    from octop.infra.db.repos.secrets import SecretRepo

    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "sealed_prov.db")
        try:
            run_migrations(pool)
            sealed = SealedProviderRepo(ProviderRepo(pool), SecretRepo(pool))
            sealed.create(
                name="chiyi",
                kind="openai",
                base_url="https://api.example.com",
                api_key="sk-real-secret-value-9999",
                models_json=json.dumps(
                    [
                        {"id": "disabled-model", "enabled": False},
                        {"id": "gpt-6.1-sol", "enabled": True},
                    ]
                ),
                extra_json=json.dumps({"purpose": "chat"}),
            )
            # Even without active_model or ai_team:llm_config, Level 3.5 resolves decrypted key + enabled model
            resolved = ai_team._resolve_provider_endpoint(pool)
            assert resolved is not None
            base_url, api_key, model_name = resolved
            assert base_url == "https://api.example.com"
            assert api_key == "sk-real-secret-value-9999"
            assert model_name == "gpt-6.1-sol"
        finally:
            pool.close()


def test_reject_revision_uses_executor_role_not_checker() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "reject_role.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            with pool.transaction() as conn:
                conn.execute(
                    """
                    INSERT INTO agents(agent_id, user_id, name, description, system_prompt, enabled, config_json, kind, is_shared, created_at, updated_at)
                    VALUES
                      ('role_req', 1, '需求 AI', 'desc', '需求系统提示', 1, '{}', 'expert', 1, 1700000000, 1700000000),
                      ('role_dev', 1, '全栈研发 AI', 'desc', '全栈代码实现提示', 1, '{}', 'expert', 1, 1700000000, 1700000000),
                      ('role_pm_chk', 1, '项目经理审核 AI', 'desc', '只做审核清单不做开发', 1, '{}', 'expert', 1, 1700000000, 1700000000)
                    """
                )
            task = ai_team.create_task_and_run_pipeline(
                pool,
                caller_user_id=1,
                name="CRUD 页面开发",
                project_id="default",
                goal="输出完整 CRUD 代码",
                input_content="字段：姓名、工号。",
                member_agent_ids=["role_req", "role_dev", "role_pm_chk"],
            )
            gid = task["group"]["group_id"]

            ai_team.save_llm_config(
                pool,
                base_url="https://api.example.com/v1",
                model="test-model",
                api_key="sk-valid-key-1234",
                enabled=True,
            )
            captured_sys: list[str] = []

            def _fake_urlopen(req, timeout=0, context=None):  # noqa: ARG001
                body = json.loads(req.data.decode("utf-8"))
                captured_sys.append(body["messages"][0]["content"])
                if len(captured_sys) == 1:
                    return _FakeResp(
                        {
                            "choices": [{"message": {"content": "# CRUD 完整修订版 v2\n```python\n# 409 check\n```"}}],
                            "usage": {"prompt_tokens": 100, "completion_tokens": 80, "total_tokens": 180},
                        }
                    )
                return _FakeResp(
                    {
                        "choices": [
                            {
                                "message": {
                                    "content": json.dumps(
                                        {
                                            "title": "退回修订须补全代码",
                                            "applicable_when": "代码交付被退回时",
                                            "not_applicable_when": "纯文档评审时",
                                            "action_steps": "1. 补全代码；2. 核验用例",
                                        },
                                        ensure_ascii=False,
                                    )
                                }
                            }
                        ],
                        "usage": {"prompt_tokens": 80, "completion_tokens": 60, "total_tokens": 140},
                    }
                )

            with patch("urllib.request.urlopen", side_effect=_fake_urlopen):
                rej = ai_team.reject_deliverable_version(
                    pool,
                    caller_user_id=1,
                    caller_name="小李",
                    group_id=gid,
                    version=1,
                    comment="补充 409 冲突代码",
                )
            assert rej["new_version"] == 2
            assert captured_sys, "Expected LLM call during revision"
            assert "全栈研发 AI" in captured_sys[0]
            assert "全栈代码实现提示" in captured_sys[0]
            assert "严禁只输出“审核不通过清单”" in captured_sys[0]

            ov = ai_team.get_workspace_bundle(pool, 1, group_id=gid)
            rev_msgs = [m for m in ov["group_messages"] if m["slot"] == "revise:v2"]
            assert rev_msgs and rev_msgs[0]["agent_id"] == "role_dev"
        finally:
            pool.close()


class _FakeSseResp:
    def __init__(self, chunks: list[str]) -> None:
        self._lines = [c.encode("utf-8") for c in chunks]
        self.headers = {"Content-Type": "text/event-stream; charset=utf-8"}

    def __iter__(self):
        return iter(self._lines)

    def __enter__(self) -> _FakeSseResp:
        return self

    def __exit__(self, *args: object) -> None:
        return None


def test_call_llm_chat_detailed_parses_sse_stream() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "sse.db")
        try:
            run_migrations(pool)
            ai_team.save_llm_config(
                pool,
                base_url="https://api.example.com/v1",
                model="stream-model",
                api_key="sk-stream-test-1234",
                enabled=True,
            )
            sse_chunks = [
                'data: {"choices":[{"delta":{"content":"```sql\\nCREATE TABLE "}}]}\n\n',
                'data: {"choices":[{"delta":{"content":"employees(id INT);\\n```"}}]}\n\n',
                "data: [DONE]\n\n",
            ]
            with patch("urllib.request.urlopen", return_value=_FakeSseResp(sse_chunks)):
                txt, cost, err, usage = ai_team.call_llm_chat_detailed(
                    pool, [{"role": "user", "content": "输出建表SQL"}]
                )
            assert err is None
            assert txt == "```sql\nCREATE TABLE employees(id INT);\n```"
            assert usage["total_tokens"] >= 2
            assert cost >= 1
        finally:
            pool.close()


def test_confirm_requirement_rejects_arbitrary_req_id_overwrite(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("OCTOP_DEMO_MODE", "1")
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "req_guard.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            users = {u["username"]: u["id"] for u in ai_team.list_demo_users(pool)}
            li_id = users["xiaoli"]
            th = ai_team.create_my_ai_thread(pool, caller_user_id=li_id, title="需求测试会话")
            m1 = ai_team.post_my_ai_message(
                pool, caller_user_id=li_id, thread_id=th["thread_id"], content="要求1：导出必须异步生成"
            )
            m2 = ai_team.post_my_ai_message(
                pool, caller_user_id=li_id, thread_id=th["thread_id"], content="要求2：必须校验证书签名"
            )

            # Cannot hijack another user's requirement ID (#M-402) using one's own message
            _expect_error(
                lambda: ai_team.confirm_project_requirement(
                    pool,
                    caller_user_id=li_id,
                    caller_name="小李",
                    thread_id=th["thread_id"],
                    msg_pk=m1["user_message"]["msg_pk"],
                    title="劫持",
                    statement="劫持 M-402",
                    req_id="M-402",
                ),
                expected_status=403,
            )

            # Valid confirmation creates own req_id; trying to overwrite that req_id with a different msg_pk fails with 403
            r1 = ai_team.confirm_project_requirement(
                pool,
                caller_user_id=li_id,
                caller_name="小李",
                thread_id=th["thread_id"],
                msg_pk=m1["user_message"]["msg_pk"],
                title="异步导出",
                statement="导出必须异步生成",
            )
            _expect_error(
                lambda: ai_team.confirm_project_requirement(
                    pool,
                    caller_user_id=li_id,
                    caller_name="小李",
                    thread_id=th["thread_id"],
                    msg_pk=m2["user_message"]["msg_pk"],
                    title="错绑",
                    statement="错绑原要求",
                    req_id=r1["req_id"],
                ),
                expected_status=403,
            )
        finally:
            pool.close()


def test_multi_team_bridge_isolation() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "bridge.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            ts = ai_team._now()
            with pool.transaction() as conn:
                conn.execute(
                    """
                    INSERT INTO users(id, username, display_name, password_hash, role, created_at)
                    VALUES
                      (101, 'mem_x', 'X成员', 'h', 'user', ?),
                      (102, 'mem_y', 'Y成员', 'h', 'user', ?)
                    """,
                    (ts, ts),
                )
                conn.execute(
                    """
                    INSERT INTO user_group(user_group_id, name, description, enabled, created_at, updated_at)
                    VALUES
                      ('ug_x', '团队X', 'X团队', 1, ?, ?),
                      ('ug_y', '团队Y', 'Y团队', 1, ?, ?)
                    """,
                    (ts, ts, ts, ts),
                )
                # user 1 (小李) is a bridge member in BOTH ug_x and ug_y
                conn.execute(
                    """
                    INSERT INTO user_group_member(user_group_id, user_id, created_at)
                    VALUES
                      ('ug_x', 1, ?), ('ug_x', 101, ?),
                      ('ug_y', 1, ?), ('ug_y', 102, ?)
                    """,
                    (ts, ts, ts, ts),
                )
                conn.execute(
                    """
                    INSERT INTO agents(agent_id, user_id, name, description, system_prompt, enabled, config_json, kind, is_shared, created_at, updated_at)
                    VALUES ('role_x_only', 101, 'X团队专属AI', 'desc', 'x-prompt', 1, '{}', 'expert', 1, ?, ?)
                    """,
                    (ts, ts),
                )

            # Work created strictly inside ug_x by mem_x
            th_x = ai_team.create_my_ai_thread(
                pool, caller_user_id=101, title="X团队公开背景", project_id="px", visibility="public", team_id="ug_x"
            )
            msg_x = ai_team.post_my_ai_message(
                pool, caller_user_id=101, thread_id=th_x["thread_id"], content="X团队核心约束：禁止跨团队读取"
            )
            req_x = ai_team.confirm_project_requirement(
                pool,
                caller_user_id=101,
                caller_name="X成员",
                thread_id=th_x["thread_id"],
                msg_pk=msg_x["user_message"]["msg_pk"],
                title="X要求",
                statement="仅限X团队",
                project_id="px",
                team_id="ug_x",
            )
            task_x = ai_team.create_task_and_run_pipeline(
                pool,
                caller_user_id=101,
                name="X团队机密任务",
                project_id="px",
                goal="输出X团队方案",
                input_content="内部数据",
                team_id="ug_x",
            )
            gid_x = task_x["group"]["group_id"]
            exp_x = ai_team.extract_experience_candidate(
                pool,
                project_id="px",
                source_group_id=gid_x,
                source_revision_note="X团队修订",
                title="X团队经验卡",
                applicable_when="X",
                not_applicable_when="Y",
                action_steps="步骤",
            )

            # mem_y (in ug_y only) must NOT see any ug_x artifacts despite bridge user 1
            assert all(
                t["group_id"] != gid_x
                for t in ai_team.list_team_tasks(pool, caller_user_id=102, team_id="ug_y")["tasks"]
            )
            _expect_error(
                lambda: ai_team.get_task_detail(pool, caller_user_id=102, group_id=gid_x),
                expected_status=403,
            )
            assert all(m["thread_id"] != th_x["thread_id"] for m in ai_team.list_team_public_threads(pool, caller_user_id=102, team_id="ug_y"))
            assert all(r["req_id"] != req_x["req_id"] for r in ai_team.list_team_requirements(pool, caller_user_id=102, team_id="ug_y"))
            assert all(e["exp_id"] != exp_x["exp_id"] for e in ai_team.list_team_experiences(pool, caller_user_id=102, team_id="ug_y"))
            assert all(r["agent_id"] != "role_x_only" for r in ai_team.list_available_roles(pool, caller_user_id=102, team_id="ug_y"))
        finally:
            pool.close()


def test_orphan_experience_fails_closed_and_concurrent_ids_unique() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "exp_safe.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            ts = ai_team._now()
            with pool.transaction() as conn:
                conn.execute(
                    """
                    INSERT INTO team_experiences(
                      exp_id, project_id, user_group_id, title, applicable_when, not_applicable_when,
                      action_steps, source_group_id, reviewed_by, status, version, created_at, updated_at
                    ) VALUES ('E-ORPHAN', 'default', NULL, '孤立经验', 'a', 'b', 'c', NULL, NULL, 'candidate', 1, ?, ?)
                    """,
                    (ts, ts),
                )
            _expect_error(
                lambda: ai_team.publish_experience(pool, caller_user_id=1, caller_name="小李", exp_id="E-ORPHAN"),
                expected_status=403,
            )
            _expect_error(
                lambda: ai_team.disable_experience(pool, caller_user_id=1, exp_id="E-ORPHAN"),
                expected_status=403,
            )

            created_ids = [
                ai_team.extract_experience_candidate(
                    pool,
                    project_id="default",
                    source_group_id="group_customer_a_spec",
                    source_revision_note=f"note {i}",
                    title=f"并发经验 {i}",
                    applicable_when="a",
                    not_applicable_when="b",
                    action_steps="step",
                )["exp_id"]
                for i in range(5)
            ]
            assert len(set(created_ids)) == 5
        finally:
            pool.close()


def test_llm_config_encrypted_at_rest_and_usage_recorded() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "enc_usage.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            secret_key = "sk-secret-fernet-test-9999"
            ai_team.save_llm_config(
                pool,
                base_url="https://api.example.com/v1",
                model="enc-model",
                api_key=secret_key,
                enabled=True,
            )
            with pool.connect() as conn:
                row = conn.execute(
                    "SELECT value FROM settings WHERE key = ?", (ai_team.LLM_CONFIG_KEY,)
                ).fetchone()
            assert row is not None
            raw_json = str(row["value"])
            assert secret_key not in raw_json, "API key must be encrypted at rest"
            opened = ai_team.get_llm_config(pool, mask_key=False)
            assert opened["api_key"] == secret_key

            fake = _FakeResp(
                {
                    "choices": [{"message": {"content": "ok"}}],
                    "usage": {"prompt_tokens": 120, "completion_tokens": 40, "total_tokens": 160},
                }
            )
            with patch("urllib.request.urlopen", return_value=fake):
                txt, cost, err, usage = ai_team.call_llm_chat_detailed(
                    pool,
                    [{"role": "user", "content": "hi"}],
                    record_usage={"agent_id": "ai-planner", "user_id": 1, "group_id": "g_usage"},
                )
            assert err is None and txt == "ok" and cost >= 1 and usage["total_tokens"] == 160
            with pool.connect() as conn:
                u_row = conn.execute(
                    "SELECT agent_id, input_tokens, output_tokens, model, source FROM usage_log WHERE source = 'ai_team'"
                ).fetchone()
            assert u_row is not None
            assert u_row["input_tokens"] == 120 and u_row["output_tokens"] == 40
            assert u_row["model"] == "enc-model"
        finally:
            pool.close()


def test_preflight_budget_gate_and_halted_blocks_post_task_message() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "budget_gate.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            gid = "group_customer_a_spec"
            ai_team.save_llm_config(
                pool,
                base_url="https://api.example.com/v1",
                model="budget-model",
                api_key="sk-budget-test-1234",
                enabled=True,
            )

            with pool.transaction() as conn:
                conn.execute(
                    "UPDATE bot_groups SET pipeline_stage = 'halted', budget_limit_cents = 50, budget_used_cents = 10 WHERE group_id = ?",
                    (gid,),
                )
            with patch("urllib.request.urlopen") as mock_open:
                res_halted = ai_team.post_task_message(
                    pool, caller_user_id=1, group_id=gid, text="熔断后不应触发LLM"
                )
                assert mock_open.call_count == 0
                assert res_halted["llm_mode"] == "halted_budget_guard"

            with pool.transaction() as conn:
                conn.execute(
                    "UPDATE bot_groups SET pipeline_stage = 'need_info', budget_limit_cents = 50, budget_used_cents = 50 WHERE group_id = ?",
                    (gid,),
                )
            with patch("urllib.request.urlopen") as mock_open2:
                res_over = ai_team.post_task_message(
                    pool, caller_user_id=1, group_id=gid, text="预算已用尽不应触发LLM"
                )
                assert mock_open2.call_count == 0
                assert res_over["llm_mode"] == "halted_budget_guard"
            with pool.connect() as conn:
                stage_now = conn.execute(
                    "SELECT pipeline_stage FROM bot_groups WHERE group_id = ?", (gid,)
                ).fetchone()["pipeline_stage"]
            assert stage_now == "halted"
        finally:
            pool.close()


def test_task_lease_prevents_race_and_crash_recovery_halts_stuck_task() -> None:
    import asyncio
    from types import SimpleNamespace

    from octop.infra.bot_groups.turns import recover_room_turns

    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "lease_rec.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            gid = "group_customer_a_spec"
            with pool.transaction() as conn:
                conn.execute("UPDATE bot_groups SET pipeline_stage = 'executing' WHERE group_id = ?", (gid,))

            req_id, tok = ai_team.acquire_task_lease(pool, gid, "run", {"caller_user_id": 1})
            assert req_id.startswith("ai-team:run:") and tok
            assert ai_team.has_active_task_lease(pool, gid) is True

            _expect_error(
                lambda: ai_team.acquire_task_lease(pool, gid, "revise"),
                expected_status=409,
            )

            with patch("urllib.request.urlopen") as mock_open:
                res_msg = ai_team.post_task_message(
                    pool, caller_user_id=1, group_id=gid, text="运行中追加信息"
                )
                assert mock_open.call_count == 0
                assert "执行队列" in res_msg["assistant_message"]["text"]

            with pool.connect() as conn:
                unfinished_turns = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT * FROM bot_group_turns WHERE finished = 0"
                    ).fetchall()
                ]
            services_stub = SimpleNamespace(
                db=pool,
                repos=SimpleNamespace(bot_group_repo=SimpleNamespace(unfinished=lambda: unfinished_turns)),
            )
            asyncio.run(recover_room_turns(services_stub, None))
            assert ai_team.has_active_task_lease(pool, gid) is False
            ov = ai_team.get_task_detail(pool, 1, group_id=gid)
            assert ov["group"]["pipeline_stage"] == "halted"
            assert any(str(m["slot"]).startswith("system:recovery:") for m in ov["group_messages"])
        finally:
            pool.close()


def test_reset_demo_data_preserves_real_web_threads(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OCTOP_DEMO_MODE", "1")
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "reset_threads.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            with pool.transaction() as conn:
                conn.execute(
                    """
                    INSERT INTO threads(
                      thread_id, agent_id, user_id, channel_type, session_key,
                      title, pinned, last_active, created_at, project_id, visibility
                    ) VALUES ('thread_real_prod_user_1', 'ai-planner', 1, 'web', 'web:1:real', '真实生产会话', 0, 1700000100, 1700000100, 'prod', 'private')
                    """
                )
                conn.execute(
                    """
                    INSERT INTO thread_messages(thread_id, seq, message_id, role, message_json, created_at)
                    VALUES ('thread_real_prod_user_1', 1, 'real_msg_1', 'user', '{"content":"真实记录"}', 1700000100)
                    """
                )
            ai_team.reset_demo_data(pool, force=False)
            with pool.connect() as conn:
                th = conn.execute("SELECT thread_id FROM threads WHERE thread_id = 'thread_real_prod_user_1'").fetchone()
                msg = conn.execute("SELECT message_id FROM thread_messages WHERE thread_id = 'thread_real_prod_user_1'").fetchone()
            assert th is not None and msg is not None
        finally:
            pool.close()


def test_default_my_ai_thread_is_private() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "priv_def.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            th = ai_team.create_my_ai_thread(pool, caller_user_id=1, title="默认隐私会话")
            assert th["visibility"] == "private"
        finally:
            pool.close()


def test_v30_archive_preserves_experiences_and_enforces_guards() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "archive_v30.db")
        try:
            run_migrations(pool)
            with pool.connect() as conn:
                ver = conn.execute("SELECT version FROM _schema_version").fetchone()[0]
                assert ver >= 30
                cols = {r[1] for r in conn.execute("PRAGMA table_info(bot_groups)").fetchall()}
                assert {"archived_at", "halt_reason"}.issubset(cols)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            users = {u["username"]: u for u in ai_team.list_demo_users(pool)}
            li_id = users["xiaoli"]["id"]
            zhang_id = users["xiaozhang_demo"]["id"]
            gid = "group_customer_a_spec"

            # Non-owner cannot archive
            _expect_error(
                lambda: ai_team.archive_task(pool, caller_user_id=zhang_id, group_id=gid, archived=True),
                expected_status=403,
            )

            # Active lease blocks archive
            req_id, tok = ai_team.acquire_task_lease(pool, gid, "run", {"caller_user_id": li_id})
            _expect_error(
                lambda: ai_team.archive_task(pool, caller_user_id=li_id, group_id=gid, archived=True),
                expected_status=409,
            )
            ai_team.release_task_lease(pool, gid, req_id, tok)

            # Soft archive hides from default list but preserves experiences & detail
            arch = ai_team.archive_task(pool, caller_user_id=li_id, group_id=gid, archived=True)
            assert arch["archived"] is True and arch["archived_at"] is not None
            default_list = ai_team.list_team_tasks(pool, li_id)
            assert all(t["group_id"] != gid for t in default_list["tasks"])
            all_list = ai_team.list_team_tasks(pool, li_id, include_archived=True)
            assert any(t["group_id"] == gid and t["archived_at"] is not None for t in all_list["tasks"])
            assert ai_team.get_task_detail(pool, li_id, gid)["group"]["group_id"] == gid
            exps = ai_team.list_team_experiences(pool, caller_user_id=li_id)
            assert any(e["source_group_id"] == gid for e in exps)

            # Unarchive restores visibility
            unarch = ai_team.archive_task(pool, caller_user_id=li_id, group_id=gid, archived=False)
            assert unarch["archived"] is False and unarch["archived_at"] is None
            assert any(t["group_id"] == gid for t in ai_team.list_team_tasks(pool, li_id)["tasks"])
        finally:
            pool.close()


def test_halted_classified_resume_atomic_reject_and_need_info_context() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pool = SqlitePool(pathlib.Path(tmp) / "resume_atomic.db")
        try:
            run_migrations(pool)
            ai_team.ensure_demo_seeded(pool, 1, "小李")
            users = {u["username"]: u for u in ai_team.list_demo_users(pool)}
            li_id = users["xiaoli"]["id"]
            gid = "group_customer_a_spec"

            # 1. Atomic reject guard: active lease prevents mutating revision_count or human_status
            with pool.connect() as conn:
                before = conn.execute(
                    "SELECT revision_count, current_version FROM bot_groups WHERE group_id = ?",
                    (gid,),
                ).fetchone()
                cur_v = int(before["current_version"])
                before_ver = conn.execute(
                    "SELECT human_status FROM deliverable_versions WHERE group_id = ? AND version = ?",
                    (gid, cur_v),
                ).fetchone()
            req_id, tok = ai_team.acquire_task_lease(pool, gid, "run", {"caller_user_id": li_id})
            _expect_error(
                lambda: ai_team.reject_deliverable_version(
                    pool,
                    caller_user_id=li_id,
                    caller_name="小李",
                    group_id=gid,
                    version=cur_v,
                    comment="并发退回测试",
                ),
                expected_status=409,
            )
            ai_team.release_task_lease(pool, gid, req_id, tok)
            with pool.connect() as conn:
                after = conn.execute(
                    "SELECT revision_count FROM bot_groups WHERE group_id = ?", (gid,)
                ).fetchone()
                after_ver = conn.execute(
                    "SELECT human_status FROM deliverable_versions WHERE group_id = ? AND version = ?",
                    (gid, cur_v),
                ).fetchone()
            assert int(after["revision_count"]) == int(before["revision_count"])
            assert after_ver["human_status"] == before_ver["human_status"]

            # 2. Classified halt resume gates (budget vs revision_limit)
            with pool.transaction() as conn:
                conn.execute(
                    "UPDATE bot_groups SET pipeline_stage = 'halted', halt_reason = 'budget', budget_used_cents = 2500, budget_limit_cents = 2500 WHERE group_id = ?",
                    (gid,),
                )
            _expect_error(
                lambda: ai_team.resume_halted_task(pool, caller_user_id=li_id, group_id=gid),
                expected_status=None,
            )
            ai_team.update_task_settings(pool, caller_user_id=li_id, group_id=gid, budget_limit_cents=5000)
            resumed = ai_team.resume_halted_task(pool, caller_user_id=li_id, group_id=gid)
            assert resumed["group"]["pipeline_stage"] == "awaiting_human"
            assert resumed["group"]["current_version"] > cur_v

            with pool.transaction() as conn:
                conn.execute(
                    "UPDATE bot_groups SET pipeline_stage = 'halted', halt_reason = 'revision_limit', revision_count = 2, max_revisions = 2 WHERE group_id = ?",
                    (gid,),
                )
            _expect_error(
                lambda: ai_team.resume_halted_task(pool, caller_user_id=li_id, group_id=gid),
                expected_status=None,
            )
            ai_team.update_task_settings(pool, caller_user_id=li_id, group_id=gid, max_revisions=4)
            resumed2 = ai_team.resume_halted_task(pool, caller_user_id=li_id, group_id=gid)
            assert resumed2["group"]["pipeline_stage"] == "awaiting_human"

            # 3. need_info advance preserves custom system_prompt and injects active citations
            with pool.transaction() as conn:
                conn.execute(
                    """
                    INSERT INTO agents(agent_id, user_id, name, description, system_prompt, enabled, is_shared, created_at, updated_at)
                    VALUES ('role_custom_sec', ?, '安全架构师', '自定义角色', 'SECRET_CUSTOM_ROLE_PROMPT', 1, 1, 1700000000, 1700000000)
                    """,
                    (li_id,),
                )
            ai_team.save_llm_config(
                pool,
                base_url="https://api.example.com/v1",
                model="test-model",
                api_key="sk-test-1234",
                enabled=True,
            )
            need_task = ai_team.create_task_and_run_pipeline(
                pool,
                caller_user_id=li_id,
                name="待补充上下文保留测试",
                project_id="customer-a",
                goal="",
                input_content="",
                member_agent_ids=["role_custom_sec"],
            )
            ni_gid = need_task["group"]["group_id"]
            assert need_task["group"]["pipeline_stage"] == "need_info"
            ai_team.attach_citation_to_group(pool, caller_user_id=li_id, group_id=ni_gid, msg_pk=402)

            captured_payloads: list[dict[str, object]] = []

            def _fake_urlopen(req, timeout=0, context=None):  # noqa: ANN001, ANN202
                captured_payloads.append(json.loads(req.data.decode("utf-8")))
                return _FakeResp({"choices": [{"message": {"content": "# 补全交付\n引用 #M-402"}}]})

            with patch("urllib.request.urlopen", side_effect=_fake_urlopen):
                adv = ai_team.post_task_message(
                    pool,
                    caller_user_id=li_id,
                    group_id=ni_gid,
                    text="补充周期要求：7天内交付",
                )
            assert adv["generated_version"] is not None
            assert len(captured_payloads) >= 2
            draft_msgs = captured_payloads[-1]["messages"]
            assert "SECRET_CUSTOM_ROLE_PROMPT" in str(draft_msgs[0]["content"])
            assert "#M-402" in str(draft_msgs[1]["content"])
        finally:
            pool.close()


if __name__ == "__main__":
    run_all_tests()
