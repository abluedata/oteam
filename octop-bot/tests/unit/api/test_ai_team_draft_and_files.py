"""Tests for AI Team live draft snapshot retention and secure task workspace file browsing."""

from __future__ import annotations

import json
import pathlib
from typing import Any

import pytest

from octop.infra.bot_groups.ai_team_domain import (
    TaskEventHub,
    create_deliverable_version,
    get_task_detail,
    list_task_files,
    read_task_file,
    task_event_hub,
)
from octop.infra.bot_groups.ai_team_domain.events import acquire_task_lease_in_conn
from octop.infra.bot_groups.ai_team_domain.external_runner import ExternalStageResult
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.db.repos.users import UserRepo
from octop.infra.errors import ErrorCode, OctopError


def _seed_task(
    pool: SqlitePool,
    *,
    group_id: str,
    user_id: int,
    stage: str = "executing",
    work_dir: pathlib.Path | None = None,
    memory: str = "",
) -> None:
    code_ctx: dict[str, Any] = {}
    if work_dir is not None:
        code_ctx["task_workspace"] = {
            "mode": "documents",
            "workspace_root": str(work_dir.parent),
            "work_dir": str(work_dir),
            "deliverable_path": str(work_dir / "deliverables" / "deliverable.md"),
        }
    with pool.transaction() as conn:
        conn.execute(
            "INSERT INTO bot_groups ("
            "group_id, user_id, creator_user_id, approver_user_id, admin_id, member_ids, "
            "reply_mode, name, group_kind, project_id, goal, memory, pipeline_stage, "
            "code_context_json, pipeline_roles_json, created_at"
            ') VALUES (?, ?, ?, ?, \'ai-planner\', \'["ai-planner","ai-executor","ai-checker"]\', '
            "'admin_first', ?, 'task', 'default', ?, ?, ?, ?, ?, 100)",
            (
                group_id,
                user_id,
                user_id,
                user_id,
                "功能架构梳理",
                '{"goal":"梳理核心模块","input_doc_name":"需求说明.md"}',
                memory,
                stage,
                json.dumps(code_ctx, ensure_ascii=False) if code_ctx else None,
                json.dumps(
                    [
                        {
                            "agent_id": "ai-planner",
                            "name": "规划 AI",
                            "role_slot": "planner",
                            "order": 1,
                        },
                        {
                            "agent_id": "ai-executor",
                            "name": "功能文档梳理专家",
                            "role_slot": "executor",
                            "order": 2,
                        },
                        {
                            "agent_id": "ai-checker",
                            "name": "检查 AI",
                            "role_slot": "checker",
                            "order": 3,
                        },
                    ],
                    ensure_ascii=False,
                ),
            ),
        )


def test_event_hub_retains_draft_across_checking_and_resets_on_selffix() -> None:
    hub = TaskEventHub()
    gid = "g_draft_cache"

    hub.publish(gid, "stage_changed", {"pipeline_stage": "executing"})
    hub.publish(
        gid,
        "draft_delta",
        {"delta": "# 标题\n\n第一段", "role_name": "功能文档梳理专家", "agent_id": "ai-executor"},
    )
    hub.publish(gid, "draft_delta", {"delta": "与第二段", "role_name": "功能文档梳理专家"})

    snap = hub.get_draft_snapshot(gid)
    assert snap is not None
    assert snap["text"] == "# 标题\n\n第一段与第二段"
    assert snap["complete"] is False

    # Transition to checking MUST keep the draft snapshot intact for live UI & reconnects
    hub.publish(gid, "stage_changed", {"pipeline_stage": "checking"})
    checking_snap = hub.get_draft_snapshot(gid)
    assert checking_snap is not None
    assert checking_snap["text"] == "# 标题\n\n第一段与第二段"
    assert checking_snap["complete"] is True
    assert checking_snap["stage"] == "checking"

    # If checking triggers a self-fix rewrite, new draft_delta replaces rather than concatenating
    hub.publish(gid, "draft_delta", {"delta": "# 修订版\n\n补齐内容"})
    fixed_snap = hub.get_draft_snapshot(gid)
    assert fixed_snap is not None
    assert fixed_snap["text"] == "# 修订版\n\n补齐内容"
    assert fixed_snap["complete"] is False

    # Persisting deliverable clears the in-flight draft cache
    hub.publish(gid, "deliverable_created", {"version": 1, "pipeline_stage": "awaiting_human"})
    assert hub.get_draft_snapshot(gid) is None


@pytest.mark.asyncio
async def test_pipeline_hydrates_acp_disk_deliverable_and_exposes_live_draft_in_checking(
    tmp_path: pathlib.Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from octop.infra.agents.settings import execution_engine as ee
    from octop.infra.bot_groups.ai_team_domain import pipeline

    monkeypatch.setenv("OCTOP_HOME", str(tmp_path / "octop_home"))
    pool = SqlitePool(tmp_path / "draft_pipeline.db")
    try:
        run_migrations(pool)
        uid = UserRepo(pool).create(username="owner", password_hash="x", role="admin")
        ee.set_external_execution_engine(SettingsRepo(pool), "antigravity", activated_by=uid)
        _seed_task(pool, group_id="g_acp_doc", user_id=uid, stage="planning")
        with pool.transaction() as conn:
            lease = acquire_task_lease_in_conn(conn, pool.dialect, "g_acp_doc", "draft")

        seen_checking_draft: list[str] = []
        detail_during_checking: list[dict[str, Any]] = []
        disk_markdown = "# 功能文档梳理\n\n## 核心模块\n完整正文直接写入了 deliverable.md。"

        async def fake_external_runner(
            *,
            runner: str,
            stage: str,
            cwd: pathlib.Path,
            prompt: str,
            **_kwargs: Any,
        ) -> ExternalStageResult:
            _ = runner
            if stage == "planning":
                return ExternalStageResult(text="## 规划大纲\n- 核心模块", ok=True)
            if stage == "executing":
                # Simulate an ACP agent writing directly to deliverables/deliverable.md with no chat delta
                target = cwd / "deliverables" / "deliverable.md"
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(disk_markdown, encoding="utf-8")
                return ExternalStageResult(text="已完成工作区执行。", ok=True)
            if stage == "checking":
                seen_checking_draft.append(prompt)
                detail_during_checking.append(get_task_detail(pool, uid, "g_acp_doc"))
                return ExternalStageResult(
                    text='{"verdict":"passed","fixed_gap":"","attention":"请核对模块清单"}',
                    ok=True,
                )
            return ExternalStageResult(text="", ok=False)

        monkeypatch.setattr(pipeline, "run_external_agent_stage", fake_external_runner)

        await pipeline._run_pipeline(
            pool,
            "g_acp_doc",
            lease=lease,
            note="",
            caller_user_id=uid,
            runtime=None,
            caller_user=None,
            reviewer_id=None,
        )

        # Checker must receive the real disk deliverable body, not "已完成工作区执行。"
        assert seen_checking_draft
        assert "完整正文直接写入了 deliverable.md" in seen_checking_draft[0]

        # During checking, get_task_detail must expose live_draft with the full body
        assert detail_during_checking
        live = detail_during_checking[0].get("live_draft")
        assert live is not None
        assert "完整正文直接写入了 deliverable.md" in live["text"]
        assert live["complete"] is True

        # Final persisted version contains the full markdown and clears live_draft
        final_detail = get_task_detail(pool, uid, "g_acp_doc")
        assert final_detail["group"]["pipeline_stage"] == "awaiting_human"
        assert final_detail["live_draft"] is None
        assert (
            "完整正文直接写入了 deliverable.md"
            in final_detail["deliverable_versions"][0]["content_md"]
        )
        assert task_event_hub.get_draft_snapshot("g_acp_doc") is None
    finally:
        task_event_hub.clear_draft_snapshot("g_acp_doc")
        pool.close()


def test_task_files_browse_open_virtual_deliverables_and_block_escapes(
    tmp_path: pathlib.Path,
) -> None:
    pool = SqlitePool(tmp_path / "task_files.db")
    try:
        run_migrations(pool)
        users = UserRepo(pool)
        uid = users.create(username="alice", password_hash="x", role="admin")
        outsider = users.create(username="bob", password_hash="x", role="member")

        # 1. Task with physical workspace files
        ws_dir = tmp_path / "ws" / "documents"
        (ws_dir / "deliverables").mkdir(parents=True, exist_ok=True)
        (ws_dir / "deliverables" / "deliverable.md").write_text(
            "# 正式文档\n正文内容", encoding="utf-8", newline="\n"
        )
        (ws_dir / ".env").write_text("SECRET=1", encoding="utf-8")
        outside_file = tmp_path / "secret.txt"
        outside_file.write_text("top-secret", encoding="utf-8")

        _seed_task(pool, group_id="g_phys", user_id=uid, stage="awaiting_human", work_dir=ws_dir)

        root_listing = list_task_files(pool, uid, "g_phys", octop_home=tmp_path)
        assert [e["name"] for e in root_listing["entries"]] == ["deliverables"]

        sub_listing = list_task_files(pool, uid, "g_phys", path="deliverables", octop_home=tmp_path)
        assert [e["path"] for e in sub_listing["entries"]] == ["deliverables/deliverable.md"]

        name, data, rel = read_task_file(
            pool, uid, "g_phys", path="deliverables/deliverable.md", octop_home=tmp_path
        )
        assert name == "deliverable.md"
        assert rel == "deliverables/deliverable.md"
        assert data.decode("utf-8") == "# 正式文档\n正文内容"

        # file:// URI with line anchor strictly inside workspace succeeds
        uri = (ws_dir / "deliverables" / "deliverable.md").as_uri() + "#L1-L2"
        uri_name, uri_data, _ = read_task_file(pool, uid, "g_phys", path=uri, octop_home=tmp_path)
        assert uri_name == "deliverable.md"
        assert uri_data == data

        # Directory URI / absolute path resolves cleanly in list_task_files and reports is_dir in read_task_file
        dir_uri_listing = list_task_files(
            pool,
            uid,
            "g_phys",
            path=(ws_dir / "deliverables").as_uri() + "/",
            octop_home=tmp_path,
        )
        assert dir_uri_listing["path"] == "deliverables"
        assert [e["path"] for e in dir_uri_listing["entries"]] == ["deliverables/deliverable.md"]

        with pytest.raises(OctopError) as dir_exc:
            read_task_file(
                pool,
                uid,
                "g_phys",
                path=str(ws_dir / "deliverables"),
                octop_home=tmp_path,
            )
        assert dir_exc.value.details.get("is_dir") is True
        assert dir_exc.value.details.get("rel_path") == "deliverables"

        # Security blocks: traversal, hidden dotfiles, ./ dotfile prefix, outside absolute, cross-user
        for bad_path in (
            "../secret.txt",
            ".env",
            "./.env",
            str(outside_file),
            outside_file.as_uri(),
        ):
            with pytest.raises(OctopError) as exc_info:
                read_task_file(pool, uid, "g_phys", path=bad_path, octop_home=tmp_path)
            assert exc_info.value.code == ErrorCode.FORBIDDEN

        with pytest.raises(OctopError) as exc_out:
            list_task_files(pool, outsider, "g_phys", octop_home=tmp_path)
        assert exc_out.value.code == ErrorCode.FORBIDDEN

        # 2. Pure DB task without physical workspace still lists and opens virtual deliverables & inbound
        _seed_task(
            pool,
            group_id="g_virt",
            user_id=uid,
            stage="awaiting_human",
            work_dir=None,
            memory="原始输入需求内容",
        )
        create_deliverable_version(
            pool,
            group_id="g_virt",
            title="功能架构梳理",
            content_md="# 虚拟交付物\n\n支持在线打开查看。",
        )
        v_root = list_task_files(pool, uid, "g_virt", octop_home=tmp_path)
        assert {e["name"] for e in v_root["entries"]} == {"deliverables", "inbound"}

        v_deliv = list_task_files(pool, uid, "g_virt", path="deliverables", octop_home=tmp_path)
        assert {e["path"] for e in v_deliv["entries"]} == {
            "deliverables/deliverable.md",
            "deliverables/v1.md",
        }
        v_name, v_bytes, _ = read_task_file(
            pool, uid, "g_virt", path="deliverables/deliverable.md", octop_home=tmp_path
        )
        assert v_name == "deliverable.md"
        assert "虚拟交付物" in v_bytes.decode("utf-8")
    finally:
        pool.close()
