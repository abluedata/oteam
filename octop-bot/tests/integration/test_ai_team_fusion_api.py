"""Full-stack HTTP coverage for Intelligent Organization v031 and native Octop Bot."""

from __future__ import annotations

import io
import json
import time

from octop.infra.bot_groups import ai_team_domain as ai_team
from octop.infra.bot_groups.ai_team_domain import deliverables
from tests.support.auth import auth_header, create_agent, create_user, resolve_user_id


async def test_ai_team_fusion_full_http_lifecycle(env_with_provider, monkeypatch) -> None:
    c, srv, admin_auth = env_with_provider
    db = srv.services.db

    # 1. All ai-team endpoints enforce JWT current_user (401 without token)
    assert (await c.get("/api/octop-bot/ai-team/overview")).status_code == 401
    assert (await c.get("/api/octop-bot/ai-team/my-teams")).status_code == 401
    assert (await c.get("/api/octop-bot/ai-team/roles")).status_code == 401
    assert (await c.get("/api/octop-bot/ai-team/users")).status_code == 401
    assert (await c.get("/api/octop-bot/ai-team/llm-config")).status_code == 401

    # 2. Admin creates Team A via native /api/user-groups and binds an invite code
    ug_a = await c.post(
        "/api/user-groups",
        headers=admin_auth,
        json={"name": "研发交付一组", "description": "主研发团队"},
    )
    assert ug_a.status_code == 201, ug_a.text
    team_a_id = ug_a.json()["user_group_id"]

    ug_b = await c.post(
        "/api/user-groups",
        headers=admin_auth,
        json={"name": "外部隔离二组", "description": "跨团队隔离对照"},
    )
    assert ug_b.status_code == 201, ug_b.text
    team_b_id = ug_b.json()["user_group_id"]

    admin_uid = await resolve_user_id(c, admin_auth, "admin")
    assert admin_uid is not None
    r_mem = await c.put(
        f"/api/user-groups/{team_a_id}/members",
        headers=admin_auth,
        json={"user_ids": [admin_uid]},
    )
    assert r_mem.status_code == 200

    inv = await c.post(
        "/api/users/invites",
        headers=admin_auth,
        json={"note": "加入一组", "expires_in_days": 7, "role": "user", "user_group_id": team_a_id},
    )
    assert inv.status_code == 201, inv.text
    assert inv.json()["user_group_id"] == team_a_id
    redeem = await c.post(
        "/api/auth/invite/redeem",
        json={
            "code": inv.json()["code"],
            "username": "teammate_b",
            "password": "InvitePass12",
            "display_name": "同事小陈",
        },
    )
    assert redeem.status_code == 200, redeem.text
    b_auth = {"Authorization": f"Bearer {redeem.json()['access_token']}"}

    # Outside user C belongs ONLY to team B
    await create_user(
        c,
        admin_auth,
        username="outsider_c",
        permissions=["experts", "tasks", "octop_bot"],
    )
    outsider_uid = await resolve_user_id(c, admin_auth, "outsider_c")
    assert outsider_uid is not None
    await c.put(
        f"/api/user-groups/{team_b_id}/members",
        headers=admin_auth,
        json={"user_ids": [outsider_uid]},
    )
    c_auth = await auth_header(c, username="outsider_c")

    # 3. Non-admin member cannot mutate LLM config or run seed-demo (403); prod seed-demo also blocked (403)
    assert (
        await c.put(
            "/api/octop-bot/ai-team/llm-config",
            headers=b_auth,
            json={"base_url": "https://x", "model": "m", "enabled": True},
        )
    ).status_code == 403
    assert (await c.post("/api/octop-bot/ai-team/seed-demo", headers=b_auth)).status_code == 403
    assert (await c.post("/api/octop-bot/ai-team/seed-demo", headers=admin_auth)).status_code == 403

    # Any signed-in member can read their own teams via /my-teams
    b_teams = await c.get("/api/octop-bot/ai-team/my-teams", headers=b_auth)
    assert b_teams.status_code == 200
    assert [t["team_id"] for t in b_teams.json()] == [team_a_id]

    # 4. Admin creates a custom shared AI role with custom system_prompt & updates it via /api/agents
    arch_id = await create_agent(c, admin_auth, name="架构评审专家")
    patched_agent = await c.patch(
        f"/api/agents/{arch_id}",
        headers=admin_auth,
        json={
            "description": "负责系统架构与安全评审",
            "system_prompt": "你是首席架构评审专家，输出高可用方案与可测试边界。",
            "is_shared": True,
        },
    )
    assert patched_agent.status_code == 200, patched_agent.text

    # Private Bot (marked via native PUT /api/octop-bot/bots/{id}/privacy) must be excluded from eligible roles
    priv_id = await create_agent(c, admin_auth, name="私人小秘")
    priv_set = await c.put(
        f"/api/octop-bot/bots/{priv_id}/privacy",
        headers=admin_auth,
        json={"private": True},
    )
    assert priv_set.status_code == 200, priv_set.text
    assert priv_set.json()["is_private"] is True
    roles_resp = await c.get(
        f"/api/octop-bot/ai-team/roles?team_id={team_a_id}", headers=admin_auth
    )
    assert roles_resp.status_code == 200
    role_map = {r["agent_id"]: r for r in roles_resp.json()}
    assert arch_id in role_map
    assert "首席架构评审专家" in role_map[arch_id]["system_prompt"]
    assert priv_id not in role_map

    # 5. Native BotChat LangChain wire message (role='human', msg_pk projected) -> Tier-2 requirement
    ts = int(time.time())
    with db.transaction() as conn:
        conn.execute(
            """
            INSERT INTO threads(
              thread_id, agent_id, user_id, channel_type, session_key,
              title, pinned, last_active, created_at, project_id, visibility
            ) VALUES ('th_native_chat_1', ?, ?, 'dashboard', 'dash:native:1',
                      '原生 BotChat 项目对话', 0, ?, ?, 'proj-x', 'private')
            """,
            (arch_id, admin_uid, ts, ts),
        )
        cur_m = conn.execute(
            """
            INSERT INTO thread_messages(thread_id, seq, message_id, role, message_json, created_at)
            VALUES ('th_native_chat_1', 1, 'native_msg_ulid_1', 'human', ?, ?)
            """,
            (
                json.dumps(
                    {
                        "type": "human",
                        "data": {"content": "原生约束：所有财务对账接口必须支持幂等和审计日志。"},
                    },
                    ensure_ascii=False,
                ),
                ts,
            ),
        )
        native_msg_pk = int(cur_m.lastrowid)

    # Confirm that native 'human' LangChain wire message as Tier-2 requirement!
    req_resp = await c.post(
        "/api/octop-bot/ai-team/requirements",
        headers=admin_auth,
        json={
            "thread_id": "th_native_chat_1",
            "msg_pk": native_msg_pk,
            "title": "对账幂等约束",
            "statement": "所有财务对账接口必须支持幂等和审计日志。",
            "project_id": "proj-x",
        },
    )
    assert req_resp.status_code == 200, req_resp.text
    assert req_resp.json()["req_id"] == f"M-{native_msg_pk}"

    # Verify history projection returns msg_pk and public_threads decodes LangChain wire text cleanly
    pub_resp = await c.get(
        f"/api/octop-bot/ai-team/public-threads?project_id=proj-x&team_id={team_a_id}",
        headers=b_auth,
    )
    assert pub_resp.status_code == 200
    assert len(pub_resp.json()) == 1
    assert pub_resp.json()[0]["observer_readonly"] is True
    assert "财务对账" in pub_resp.json()[0]["text"]

    async def native_stream(inbound):
        yield {"type": "token", "content": "# 财务对账系统方案"}
        yield {"type": "token", "content": "\n附上异常重试与审计验收。"}

    monkeypatch.setattr(srv.app_runtime.gateway.processor, "iter_turn_chunks", native_stream)
    monkeypatch.setattr(
        "urllib.request.urlopen",
        lambda *args, **kwargs: io.BytesIO(
            json.dumps(
                {"choices": [{"message": {"content": "# 财务对账交付\n追踪幂等与异常告警。"}}]}
            ).encode()
        ),
    )
    # 6. Admin creates custom-role task + edits task settings via PATCH /groups/{gid}
    task_resp = await c.post(
        "/api/octop-bot/ai-team/tasks",
        headers=admin_auth,
        json={
            "name": "财务对账系统架构设计",
            "project_id": "proj-x",
            "goal": "设计高可用对账系统并附带测试方案",
            "input_content": "日均 50 万笔订单对账。",
            "team_id": team_a_id,
            "member_agent_ids": [arch_id, "ai-checker"],
        },
    )
    assert task_resp.status_code == 200, task_resp.text
    t_bundle = task_resp.json()
    task_gid = t_bundle["group"]["group_id"]
    assert t_bundle["async_running"] and t_bundle["group"]["pipeline_stage"] == "planning"
    await ai_team.drain_background_tasks()
    assert [r["name"] for r in t_bundle["group"]["pipeline_roles"]] == [
        "架构评审专家",
        "检查 AI",
    ]
    detail_url = f"/api/octop-bot/ai-team/tasks/{task_gid}"
    task = (await c.get(detail_url, headers=admin_auth)).json()
    assert task["group"]["pipeline_stage"] == "awaiting_human"
    assert task["deliverable_versions"][0]["version"] == 1
    assert any(c["msg_pk"] == native_msg_pk for c in task["group_citations"])

    patch_task = await c.patch(
        f"/api/octop-bot/ai-team/groups/{task_gid}",
        headers=admin_auth,
        json={"name": "财务对账系统架构设计（已定名）"},
    )
    assert patch_task.status_code == 200
    assert patch_task.json()["group"]["name"] == "财务对账系统架构设计（已定名）"

    # 7. Teammate B can collaborate on task messages & access native group files/memory without 404,
    #    while only the approver can approve the current version.
    msg_b = await c.post(
        f"/api/octop-bot/ai-team/groups/{task_gid}/messages",
        headers=b_auth,
        json={"text": "@架构评审专家 请补充对账异常处理分支"},
    )
    assert msg_b.status_code == 200, msg_b.text
    assert msg_b.json()["async_running"]
    await ai_team.drain_background_tasks()

    history = (await c.get(detail_url, headers=admin_auth)).json()
    handoffs = [m for m in history["group_messages"] if m["slot"].endswith(":executor")]
    assert [m["handoff_version"] for m in handoffs] == [1, 2]

    files_b = await c.get(f"/api/octop-bot/groups/{task_gid}/files", headers=b_auth)
    assert files_b.status_code == 200
    mem_b = await c.get(f"/api/octop-bot/groups/{task_gid}/memory", headers=b_auth)
    assert mem_b.status_code == 200

    assert (
        await c.post(
            f"/api/octop-bot/ai-team/groups/{task_gid}/deliverables/1/approve",
            headers=b_auth,
        )
    ).status_code == 403
    assert (
        await c.get(
            f"/api/octop-bot/ai-team/overview?team_id={team_a_id}",
            headers=c_auth,
        )
    ).status_code == 403
    assert (
        await c.post(
            f"/api/octop-bot/ai-team/groups/{task_gid}/deliverables",
            headers=c_auth,
            json={"title": "越权伪造", "content_md": "# hack"},
        )
    ).status_code == 403

    # 8. Teammate rejection is accepted, and approval waits for confirmation.
    rej = await c.post(
        f"/api/octop-bot/ai-team/groups/{task_gid}/deliverables/2/reject",
        headers=b_auth,
        json={"comment": "请补全异常告警与重试机制"},
    )
    assert rej.status_code == 200, rej.text
    assert rej.json()["async_running"]
    await ai_team.drain_background_tasks()
    task = (await c.get(detail_url, headers=admin_auth)).json()
    assert task["deliverable_versions"][0]["version"] == 3
    assert task["deliverable_versions"][1]["human_status"] == "rejected"
    approve_url = f"/api/octop-bot/ai-team/groups/{task_gid}/deliverables/3/approve"
    blocked = await c.post(approve_url, headers=admin_auth)
    assert blocked.status_code == 400 and "同事小陈" in blocked.text
    confirm = await c.post(
        f"{detail_url}/collaborators", headers=b_auth, json={"action": "confirm"}
    )
    assert confirm.status_code == 200
    counted = await c.post(approve_url, headers=admin_auth)
    assert counted.status_code == 200 and counted.json()["pipeline_stage"] == "exec_countdown"
    cancelled = await c.post(f"{detail_url}/execution/cancel", headers=admin_auth)
    assert cancelled.status_code == 200 and cancelled.json()["pipeline_stage"] == "awaiting_human"
    assert cancelled.json()["execution"] is None
    monkeypatch.setattr(deliverables, "_EXEC_COUNTDOWN_SECONDS", 0.02)
    monkeypatch.setattr(deliverables, "_EXEC_STEP_SECONDS", 0.02)
    approved = await c.post(approve_url, headers=admin_auth)
    assert approved.status_code == 200, approved.text
    assert approved.json()["pipeline_stage"] == "exec_countdown"
    await ai_team.drain_execution_timers()
    assert (await c.get(detail_url, headers=admin_auth)).json()["group"][
        "pipeline_stage"
    ] == "approved"

    experience = await c.post(
        "/api/octop-bot/ai-team/experiences",
        headers=admin_auth,
        json={
            "title": "财务对账必含幂等与重试规范",
            "statement": "记录幂等冲突及重放结果",
            "source_group_id": task_gid,
        },
    )
    assert experience.status_code == 200, experience.text
    assert experience.json()["status"] == "published"
    assert experience.json()["author_user_id"] == admin_uid
    exp_id = experience.json()["exp_id"]
    disabled = await c.post(
        f"/api/octop-bot/ai-team/experiences/{exp_id}/disable", headers=admin_auth
    )
    assert disabled.status_code == 200 and disabled.json()["status"] == "disabled"

    # 9. Native free multi-bot chat room ('chat') stays isolated from ai-team deliverable tasks ('task')
    bot_private = await create_agent(c, admin_auth, name="自由群成员")
    free_grp = await c.post(
        "/api/octop-bot/groups",
        headers=admin_auth,
        json={
            "name": "自由讨论室",
            "admin_id": bot_private,
            "member_ids": [bot_private],
            "reply_mode": "admin_first",
        },
    )
    assert free_grp.status_code == 201, free_grp.text
    free_gid = free_grp.json()["group_id"]
    assert free_grp.json()["group_kind"] == "chat"

    native_list = await c.get("/api/octop-bot/groups", headers=admin_auth)
    assert native_list.status_code == 200
    native_ids = {g["group_id"] for g in native_list.json()}
    assert free_gid in native_ids
    assert task_gid not in native_ids

    ov_after = await c.get(
        f"/api/octop-bot/ai-team/overview?team_id={team_a_id}",
        headers=admin_auth,
    )
    assert ov_after.status_code == 200
    ai_task_ids = {t["group_id"] for t in ov_after.json()["tasks"]}
    assert task_gid in ai_task_ids
    assert free_gid not in ai_task_ids

    # Teammate B must still NOT access Admin's private free chat room (404)
    assert (await c.get(f"/api/octop-bot/groups/{free_gid}", headers=b_auth)).status_code == 404

    # P0 guards: team-B outsider must not see team-A custom role via /roles, nor bridge task/group writes
    preset_a = await c.patch(
        "/api/octop-bot/ai-team/roles/ai-planner",
        headers=admin_auth,
        json={
            "name": "团队A规划专家",
            "description": "团队A专属拆解规则",
            "system_prompt": "只输出团队A架构清单",
            "team_id": team_a_id,
        },
    )
    assert preset_a.status_code == 200, preset_a.text
    assert preset_a.json()["name"] == "团队A规划专家"
    roles_a_after = await c.get(f"/api/octop-bot/ai-team/roles?team_id={team_a_id}", headers=b_auth)
    assert roles_a_after.status_code == 200
    assert any(
        r["agent_id"] == "ai-planner" and r["name"] == "团队A规划专家" for r in roles_a_after.json()
    )

    roles_b = await c.get(f"/api/octop-bot/ai-team/roles?team_id={team_b_id}", headers=c_auth)
    assert roles_b.status_code == 200
    assert arch_id not in {r["agent_id"] for r in roles_b.json()}
    # Team B preset role must stay isolated from Team A customization
    assert any(r["agent_id"] == "ai-planner" and r["name"] == "规划 AI" for r in roles_b.json())

    # Approved task must reject modifying member_agent_ids
    approved_role_edit = await c.patch(
        f"/api/octop-bot/ai-team/groups/{task_gid}",
        headers=admin_auth,
        json={"member_agent_ids": ["ai-planner", "ai-executor"]},
    )
    assert approved_role_edit.status_code == 400
    assert "已完成" in approved_role_edit.text

    assert (
        await c.get(f"/api/octop-bot/ai-team/tasks/{task_gid}", headers=b_auth)
    ).status_code == 200
    assert (
        await c.get(f"/api/octop-bot/ai-team/tasks/{task_gid}", headers=c_auth)
    ).status_code == 403
    assert (
        await c.put(
            f"/api/octop-bot/groups/{task_gid}/memory",
            headers=b_auth,
            json={"text": "越权修改团队任务共享记忆"},
        )
    ).status_code == 403
    assert (
        await c.post(
            f"/api/octop-bot/groups/{task_gid}/messages",
            headers=b_auth,
            json={"request_id": "req-bypass-1", "text": "绕过任务协作接口直发自由群"},
        )
    ).status_code == 403

    # Check OCTOP_DEMO_MODE=1 allows explicit sandbox reset without touching free chat rooms
    monkeypatch.setenv("OCTOP_DEMO_MODE", "1")
    seed_ok = await c.post("/api/octop-bot/ai-team/seed-demo", headers=admin_auth)
    assert seed_ok.status_code == 200
    assert (await c.get(f"/api/octop-bot/groups/{free_gid}", headers=admin_auth)).status_code == 200
