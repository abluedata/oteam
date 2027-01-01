from __future__ import annotations

import hashlib
import json
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from octop.infra.bot_groups.ai_team_domain import drain_background_tasks, llm, sop_dispatch
from octop.infra.bot_groups.ai_team_domain import sop_runtime as runtime
from octop.infra.bot_groups.ai_team_domain import sop_store as store
from octop.infra.bot_groups.ai_team_domain.common import AiTeamInputError
from octop.infra.bot_groups.ai_team_domain.llm import LLMCallResult
from octop.infra.bot_groups.ai_team_domain.sop_checks import (
    REGISTERED_CHECKS,
    build_preview_artifact,
    execute_registered_check,
)
from octop.infra.bot_groups.ai_team_domain.task_workspace_sync import workspaces_base_dir
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.errors import ErrorCode, OctopError


@pytest.mark.parametrize("gate", ["python_expr_gate", "python_script_gate"])
def test_python_gates_read_process_exit_and_structured_output(gate: str) -> None:
    good = execute_registered_check(gate, {"actual": 8, "expected": 8})
    bad = execute_registered_check(gate, {"actual": 9, "expected": 8})
    assert good["passed"] and good["exit_code"] == 0
    assert not bad["passed"] and bad["exit_code"] == 1
    assert bad["stderr_excerpt"].strip() == "断言未通过"
    assert good["command_argv"] == bad["command_argv"]
    assert good["command_argv"][0] == sys.executable
    assert "-c" in good["command_argv"]
    assert json.loads(bad["stdout_excerpt"]) == bad["checks"]
    assert [c["item"] for c in bad["checks"] if not c["pass"]] == ["断言相等"]


@pytest.mark.parametrize(
    ("fmt", "content", "valid"),
    [
        ("json", '{"编号": "月度"}', True),
        ("json", '{"编号": }', False),
        ("json", '[{"编号": "A"}, {}]', False),
        ("csv", "编号,金额\nA,123\n", True),
        ("csv", "编号,金额\n,123\n", False),
    ],
)
def test_script_gate_validates_fields(fmt: str, content: str, valid: bool) -> None:
    result = execute_registered_check(
        "python_script_gate",
        {"format": fmt, "required_fields": ["编号"]},
        task_context={"content": content},
    )
    assert result["passed"] is valid
    assert result["exit_code"] == (0 if valid else 1)


def test_gate_uses_registered_program_and_untrusted_text_only_as_input() -> None:
    content = "raise SystemExit(99) # 回归"
    result = execute_registered_check(
        "python_script_gate", {"required_keywords": ["回归"]}, task_context={"content": content}
    )
    assert result["exit_code"] == 0
    assert content not in " ".join(result["command_argv"])
    with pytest.raises(AiTeamInputError):
        execute_registered_check("python_script_gate", {"script": content})
    with pytest.raises(AiTeamInputError):
        execute_registered_check("unknown", {})


@pytest.mark.parametrize(
    ("content", "failed_item"),
    [
        ("", "正文非空"),
        ("无标题正文", "标题完整"),
        ("# 报告\n## \n无内容", "标题完整"),
        ("# 报告\nTODO", "无占位符"),
        ("# 报告\n{{金额}}", "无占位符"),
        ("# 报告\n|编号|金额|\n|---|---|\n", "表格有数据行"),
        ("# 报告\n```python\n示例\n~~~", "代码块闭合"),
        ("# 报告\n未审查", "包含关键词「合规」"),
    ],
)
def test_quality_blocks_incomplete_documents(content: str, failed_item: str) -> None:
    result = execute_registered_check(
        "deliverable_quality", {"required_keywords": ["合规"]}, task_context={"content": content}
    )
    assert result["exit_code"] == 1 and not result["passed"]
    assert failed_item in [c["item"] for c in result["checks"] if not c["pass"]]


def test_quality_accepts_closed_fences_and_tables_with_data() -> None:
    result = execute_registered_check(
        "deliverable_quality",
        {"min_length": 15, "required_keywords": ["复核"], "forbidden_keywords": ["草案"]},
        task_context={"content": "# 复核\n|编号|金额|\n|---|---|\n|A|10|\n~~~\n备注\n~~~"},
    )
    assert result["exit_code"] == 0 and result["passed"]
    assert all(c["pass"] and c["expect"] and c["actual"] for c in result["checks"])


@pytest.mark.parametrize(
    "content",
    [
        "id,amount\nA,0.10\nB,0.20\n",
        '[{"id":"A","amount":0.1},{"id":"B","amount":0.2}]',
        {"rows": [{"id": "A", "amount": "0.1"}, {"id": "B", "amount": "0.2"}]},
    ],
)
def test_reconciliation_uses_decimal_and_inclusive_field_ranges(content: object) -> None:
    result = execute_registered_check(
        "data_reconcile",
        {"expected_rows": 2, "expected_total": "0.30", "field_ranges": {"amount": [0.1, 0.2]}},
        task_context={"content": content},
    )
    assert result["exit_code"] == 0 and result["passed"]
    assert len(result["checks"]) == 4


def test_reconciliation_reports_independent_mismatches() -> None:
    result = execute_registered_check(
        "data_reconcile",
        {
            "id_field": "编号",
            "amount_field": "月结",
            "expected_rows": 3,
            "expected_total": 100,
            "field_ranges": {"月结": {"min": 10}},
        },
        task_context={"rows": [{"编号": "A", "月结": 15}, {"编号": "A", "月结": -1}]},
    )
    assert result["exit_code"] == 1
    assert [c["item"] for c in result["checks"] if not c["pass"]] == [
        "明细行数",
        "ID 非空且不重复",
        "金额合计",
        "字段范围「月结」",
    ]
    assert result["checks"][2]["actual"] == "14"


@pytest.mark.parametrize(
    "content", ["{}", "[]", "[false]", "[", "id,amount\nA,NaN", "id,amount\n,42", "id,amount\nA,"]
)
def test_bad_reconciliation_input_never_passes(content: str) -> None:
    result = execute_registered_check("data_reconcile", {}, task_context={"content": content})
    assert result["exit_code"] == 1 and not result["passed"]


@pytest.mark.parametrize(
    "content",
    ["-----BEGIN PRIVATE KEY-----", "token='example-value'", "DROP TABLE details", "bypass_auth"],
)
def test_audit_identifies_risk_without_echoing_secrets(content: str) -> None:
    result = execute_registered_check("security_audit_gate", {}, task_context={"content": content})
    assert result["exit_code"] == 1 and not result["passed"]
    assert content not in json.dumps(result, ensure_ascii=False)
    clean = execute_registered_check(
        "security_audit_gate", {}, task_context={"content": "普通说明"}
    )
    assert clean["passed"]


def test_pytest_gate_runs_only_the_selected_tests_in_the_approved_directory(tmp_path: Path) -> None:
    test_file = tmp_path / "test_example.py"
    test_file.write_text(
        "def test_yes():\n    assert 1 + 1 == 2\n\ndef test_no():\n    assert 1 + 1 == 3\n",
        encoding="utf-8",
    )
    for name, code in (("test_yes", 0), ("test_no", 1)):
        result = execute_registered_check(
            "pytest_subset_gate", {"paths": [f"{test_file.name}::{name}"]}, work_dir=tmp_path
        )
        assert result["command_argv"][:3] == [sys.executable, "-m", "pytest"]
        assert result["exit_code"] == code, result["stdout_excerpt"] + result["stderr_excerpt"]
        assert result["passed"] is (code == 0)
        assert ("1 passed" if code == 0 else "1 failed") in result["stdout_excerpt"]


def test_pytest_gate_refuses_options_untrusted_roots_and_path_escapes(tmp_path: Path) -> None:
    root = tmp_path / "workspace"
    root.mkdir()
    outside = tmp_path / "test_outside.py"
    outside.write_text("def test_yes(): pass", encoding="utf-8")
    for path in ("../test_outside.py", str(outside), "-V", "test.py;echo", "missing.py"):
        with pytest.raises(AiTeamInputError):
            execute_registered_check("pytest_subset_gate", {"paths": [path]}, work_dir=root)
    with pytest.raises(AiTeamInputError):
        execute_registered_check(
            "pytest_subset_gate",
            {"paths": [outside.name]},
            task_context={"work_dir": str(tmp_path)},
        )


def test_preview_escapes_html_and_hashes_the_standalone_utf8_bytes() -> None:
    assert "preview_build" in REGISTERED_CHECKS
    result = execute_registered_check(
        "preview_build",
        {"title": "合同 <2026>"},
        task_context={"content": "<script>示例</script>", "summary": "审查 & 摘要"},
    )
    artifact = result["artifact"]
    html = artifact["content_text"]
    assert result["passed"] and artifact["mime_type"] == "text/html"
    assert "<script>" not in html and "&lt;script&gt;示例" in html
    assert "<style>" in html and "合同 &lt;2026&gt;" in html and "审查 &amp; 摘要" in html
    assert artifact["size_bytes"] == len(html.encode())
    assert artifact["sha256"] == hashlib.sha256(html.encode()).hexdigest()
    md = build_preview_artifact("正文", title="复核", preview_format="markdown", summary="说明")
    assert md["mime_type"] == "text/markdown" and md["content_text"].startswith("# 复核\n\n> 说明")
    data = build_preview_artifact("正文", preview_format="json")
    assert json.loads(data["content_text"])["content"] == "正文"
    with pytest.raises(AiTeamInputError):
        build_preview_artifact("", preview_format="html")


type Data = dict[str, Any]


@pytest.fixture
def db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[SqlitePool]:
    monkeypatch.setenv("OCTOP_HOME", str(tmp_path))
    pool = SqlitePool(tmp_path / "sop.db")
    try:
        run_migrations(pool)
        with pool.transaction() as conn:
            conn.executemany(
                "INSERT INTO users(id, username, password_hash, role, created_at) VALUES (?, ?, '', 'user', 1)",
                [(1, "owner"), (2, "reviewer"), (3, "collaborator"), (4, "external")],
            )
            conn.executemany(
                "INSERT INTO user_group(user_group_id, name, created_at, updated_at) VALUES (?, ?, 1, 1)",
                [("team", "A"), ("other", "B")],
            )
            conn.executemany(
                "INSERT INTO user_group_member(user_group_id, user_id, created_at) VALUES (?, ?, 1)",
                [("team", 1), ("team", 2), ("team", 3), ("other", 1), ("other", 4)],
            )
            conn.executemany(
                """INSERT INTO bot_groups(group_id, user_id, creator_user_id, approver_user_id,
                   name, admin_id, member_ids, reply_mode, goal, created_at, group_kind, user_group_id)
                   VALUES (?, 3, 1, 2, '任务标题', 'ai', '[]', 'admin_first', '修复登录问题', 1, 'task', ?)""",
                [("task", "team"), ("spare", "team"), ("foreign", "other")],
            )
        yield pool
    finally:
        pool.close()


def _line(*nodes: Data) -> Data:
    return {
        "schema_version": 1,
        "nodes": list(nodes),
        "edges": [
            {"id": f"e{i}", "from": a["id"], "to": b["id"]}
            for i, (a, b) in enumerate(zip(nodes, nodes[1:], strict=False))
        ],
    }


def _repair(limit: int = 2) -> Data:
    graph = _line(
        {"id": "author", "kind": "agent", "role": "开发", "rule": "修复后提交回归证据"},
        {
            "id": "test",
            "kind": "check",
            "name": "回归",
            "check_id": "python_script_gate",
            "check_params": {"required_keywords": ["验证完毕"]},
        },
        {"id": "review", "kind": "human", "name": "签收"},
    )
    graph["edges"].append(
        {"id": "back", "from": "test", "to": "author", "type": "rework", "max_traversals": limit}
    )
    return graph


def _publish(db: SqlitePool, graph: Data, name: str = "流程") -> Data:
    return store.create_sop_template(db, 1, name=name, graph=graph, team_id="team", publish=True)


def _start(db: SqlitePool, graph: Data, group: str = "task") -> Data:
    template = _publish(db, graph)
    return runtime.init_task_sop_run(
        db, group_id=group, caller_user_id=1, sop_id=template["sop_id"]
    )


async def _fail(db: SqlitePool, limit: int = 2) -> Data:
    _start(db, _repair(limit))
    await sop_dispatch.execute_sop_node(db, 1, "task", "author", payload={"content": "未修复"})
    run = await sop_dispatch.execute_sop_node(
        db, 1, "task", "test", payload={"passed": True, "exit_code": 0, "check_params": {}}
    )
    assert run["node_states"]["test"]["status"] == "failed"
    assert run["node_states"]["test"]["exit_code"] == 1
    return run


async def test_init_uses_creating_transaction_and_freezes_selected_publication(
    db: SqlitePool,
) -> None:
    draft = store.create_sop_template(db, 1, name="原流程", graph=_repair())
    sid = draft["sop_id"]

    def bind(**kwargs: Any) -> Data:
        return runtime.init_task_sop_run(
            db, group_id="task", caller_user_id=1, sop_id=sid, **kwargs
        )

    with pytest.raises(AiTeamInputError):
        bind()
    v1 = store.publish_sop_template(db, 1, sid)
    store.update_sop_draft(
        db, 1, sid, expected_revision=1, graph=_line({"id": "new", "kind": "human"})
    )
    store.publish_sop_template(db, 1, sid)
    store.set_sop_template_enabled(db, 1, sid, enabled=False)
    with pytest.raises(AiTeamInputError):
        bind()
    store.set_sop_template_enabled(db, 1, sid, enabled=True)
    with pytest.raises(RuntimeError, match="回滚"), db.transaction() as conn:
        assert bind(conn=conn)["sop_version"] == 2
        raise RuntimeError("回滚")
    assert runtime.get_task_sop_run(db, 1, "task") is None
    with db.connect() as conn:
        runtime.assert_sop_signoff_allowed(conn, "task")
        assert runtime.get_task_sop_summaries_batch(conn, []) == {}
    run = bind(sop_version_id=v1["published_version_id"])
    assert run["sop_version"] == 1 and run["graph"] == v1["published_graph"]
    assert run["active_node_id"] == "author" and run["node_states"]["author"]["status"] == "waiting"
    assert run["transitions"][0]["action"] == "start"
    assert not run["signoff_gate"]["allowed"]
    assert store.get_sop_template(db, 1, sid)["used_count"] == 1
    with pytest.raises(OctopError) as conflict:
        bind()
    assert conflict.value.status == 409
    store.delete_sop_template(db, 1, sid)
    assert runtime.get_task_sop_run(db, 2, "task") == run
    with pytest.raises(AiTeamInputError):
        await sop_dispatch.execute_sop_node(db, 1, "task", "test")
    with pytest.raises(AiTeamInputError):
        await sop_dispatch.rerun_sop_from_node(db, 1, "task", "review")


async def test_rework_keeps_failed_receipt_rechecks_and_signs_only_as_approver(
    db: SqlitePool,
) -> None:
    failed = await _fail(db)
    old = failed["receipts_by_node"]["test"][0]
    assert old["command_argv"][0] == sys.executable and old["attempt"] == 1
    assert not old["passed"] and old["exit_code"] == 1 and old["stderr_excerpt"]
    assert "test" in failed["signoff_gate"]["blocking_node_ids"]
    with db.connect() as conn:
        assert runtime.evaluate_sop_signoff_gate(conn, "task") == failed["signoff_gate"]
        with pytest.raises(AiTeamInputError, match="回归"):
            runtime.assert_sop_signoff_allowed(conn, "task")
        board = runtime.get_task_sop_summaries_batch(conn, ["task", "spare"])
        assert set(board) == {"task"}
        assert board["task"]["nodes"][1]["exit_code"] == 1
        assert board["task"]["blocked"] and board["task"]["blocking_reason"]
    with pytest.raises(AiTeamInputError):
        runtime.signoff_task_sop_run(db, 2, "task")
    fixed = await sop_dispatch.trigger_sop_rework(
        db, 1, "task", "test", reason="补回归说明", fix_payload={"output": "已修复，验证完毕"}
    )
    assert fixed["rework_counts"] == {"back": 1}
    assert fixed["receipts_by_node"]["test"][0] == old
    assert [(r["attempt"], r["exit_code"]) for r in fixed["receipts_by_node"]["test"]] == [
        (1, 1),
        (2, 0),
    ]
    assert fixed["status"] == "awaiting_human" and fixed["active_node_id"] == "review"
    rework = next(t for t in fixed["transitions"] if t["action"] == "rework")
    assert (rework["edge_id"], rework["receipt_id"], rework["reason"]) == (
        "back",
        old["receipt_id"],
        "补回归说明",
    )
    assert fixed["signoff_gate"]["allowed"]
    with pytest.raises(OctopError) as forbidden:
        runtime.signoff_task_sop_run(db, 1, "task")
    assert forbidden.value.code == ErrorCode.FORBIDDEN
    with pytest.raises(AiTeamInputError):
        runtime.submit_sop_human_decision(db, 1, "task", "review", decision="已签收")
    signed = runtime.signoff_task_sop_run(db, 2, "task")
    assert signed["status"] == "signed_off" and signed["node_states"]["review"]["status"] == "done"
    assert signed["transitions"][-1]["actor_user_id"] == 2
    assert signed["transitions"][-1]["action"] == "signoff"
    with pytest.raises(AiTeamInputError):
        await sop_dispatch.rerun_sop_from_node(db, 1, "task", "test")
    capture = store.capture_sop_from_task(db, 1, "task")
    assert capture["draft"] == signed["graph"] and capture["published_version"] == 0
    assert "已修复" not in json.dumps(capture, ensure_ascii=False)


async def test_rework_limit_is_per_edge_and_cannot_be_reset_by_rerun(db: SqlitePool) -> None:
    await _fail(db, limit=1)
    manual = await sop_dispatch.trigger_sop_rework(
        db, 1, "task", "test", fix_payload={"text": "仍未修复"}, auto_recheck=False
    )
    assert manual["node_states"]["test"]["status"] == "waiting"
    assert manual["node_states"]["test"].get("exit_code") is None
    assert len(manual["receipts_by_node"]["test"]) == 1
    assert not manual["signoff_gate"]["allowed"]
    second = await sop_dispatch.execute_sop_node(db, 1, "task", "test")
    assert second["status"] == "blocked" and second["node_states"]["test"]["attempt"] == 2
    third = await sop_dispatch.rerun_sop_from_node(db, 1, "task", "test")
    with pytest.raises(AiTeamInputError, match="次数"):
        await sop_dispatch.trigger_sop_rework(
            db, 1, "task", "test", fix_payload={"text": "验证完毕"}
        )
    assert runtime.get_task_sop_run(db, 1, "task") == third
    assert third["rework_counts"] == {"back": 1}


def _override_target(run: Data) -> Data:
    return {
        "expected_receipt_id": run["node_states"]["test"]["last_receipt_id"],
        "expected_deliverable_version": run["deliverable_version"],
        "expected_run_rev": run["run_rev"],
    }


@pytest.mark.parametrize("action", ["pass", "skip"])
async def test_override_preserves_exit_code_and_owner_audit(db: SqlitePool, action: str) -> None:
    failed = await _fail(db)
    target = _override_target(failed)
    for user in (2, 3):
        with pytest.raises(OctopError) as forbidden:
            runtime.override_sop_node(db, user, "task", "test", reason="已由独立团队复核", **target)
        assert forbidden.value.code == ErrorCode.FORBIDDEN
    for reason in ("", "   ", "已  复\n核"):
        with pytest.raises(AiTeamInputError):
            runtime.override_sop_node(db, 1, "task", "test", reason=reason, **target)
    passed = runtime.override_sop_node(
        db, 1, "task", "test", reason="已由独立团队复核", action=action, **target
    )
    assert passed["node_states"]["test"]["status"] == "overridden"
    assert passed["node_states"]["test"]["exit_code"] == 1 and passed["signoff_gate"]["allowed"]
    assert passed["receipts_by_node"] == failed["receipts_by_node"]
    record = next(t for t in passed["transitions"] if t["action"] in ("override", "skip"))
    assert record["actor_name"] == "owner" and record["reason"] == "已由独立团队复核"
    assert record["receipt_id"] == failed["node_states"]["test"]["last_receipt_id"]
    rerun = await sop_dispatch.rerun_sop_from_node(
        db, 1, "task", "author", payload={"content": "验证完毕"}
    )
    assert not rerun["signoff_gate"]["allowed"]
    assert "override_reason" not in rerun["node_states"]["test"]
    assert rerun["node_states"]["review"]["status"] == "todo"
    assert rerun["receipts_by_node"]["test"] == failed["receipts_by_node"]["test"]


async def test_creator_fallback_and_missing_approver(db: SqlitePool) -> None:
    target = _override_target(await _fail(db))
    with db.transaction() as conn:
        conn.execute(
            "UPDATE bot_groups SET creator_user_id=NULL, approver_user_id=NULL WHERE group_id='task'"
        )
    with pytest.raises(OctopError):
        runtime.override_sop_node(db, 1, "task", "test", reason="人工复核通过", **target)
    runtime.override_sop_node(db, 3, "task", "test", reason="人工复核通过", **target)
    with pytest.raises(OctopError) as forbidden:
        runtime.signoff_task_sop_run(db, 3, "task")
    assert forbidden.value.code == ErrorCode.FORBIDDEN


async def test_conditional_routing_merges_only_selected_branch_then_invalidates_on_rerun(
    db: SqlitePool,
) -> None:
    graph = {
        "nodes": [
            {"id": "sign", "kind": "human"},
            {"id": "decision", "kind": "human", "decision_options": ["通过", "复核"]},
            {"id": "a", "kind": "agent"},
            {"id": "b", "kind": "agent"},
            {"id": "join", "kind": "check", "check_id": "deliverable_quality"},
        ],
        "edges": [
            {
                "id": "yes",
                "from": "decision",
                "to": "a",
                "type": "cond",
                "condition": {"op": "decision_eq", "value": "通过"},
            },
            {"id": "otherwise", "from": "decision", "to": "b"},
            {"id": "from-a", "from": "a", "to": "join"},
            {"id": "from-b", "from": "b", "to": "join"},
            {
                "id": "last",
                "from": "join",
                "to": "sign",
                "type": "cond",
                "condition": {"op": "all_checks_passed", "value": True},
            },
        ],
    }
    initial = _start(db, graph)
    assert initial["active_node_id"] == "decision"
    with pytest.raises(AiTeamInputError):
        runtime.submit_sop_human_decision(db, 2, "task", "decision", decision="越过")
    with pytest.raises(AiTeamInputError):
        await sop_dispatch.execute_sop_node(db, 1, "task", "decision")
    a = runtime.submit_sop_human_decision(
        db, 2, "task", "decision", decision="通过", note="确认方案"
    )
    assert a["active_node_id"] == "a" and a["node_states"]["b"]["status"] == "skipped"
    assert a["transitions"][-1]["edge_id"] == "yes"
    assert a["transitions"][-2]["reason"] == "确认方案"
    with pytest.raises(AiTeamInputError):
        await sop_dispatch.execute_sop_node(db, 1, "task", "b")
    await sop_dispatch.execute_sop_node(db, 1, "task", "a", payload={"content": "# 甲\n第一版"})
    joined = await sop_dispatch.execute_sop_node(db, 1, "task", "join")
    assert joined["signoff_gate"]["allowed"] and joined["active_node_id"] == "sign"
    rerun = await sop_dispatch.rerun_sop_from_node(db, 1, "task", "decision")
    assert not rerun["signoff_gate"]["allowed"] and rerun["node_states"]["join"]["status"] == "todo"
    b = runtime.submit_sop_human_decision(db, 2, "task", "decision", decision="复核")
    assert b["active_node_id"] == "b" and b["node_states"]["a"]["status"] == "skipped"
    await sop_dispatch.execute_sop_node(db, 1, "task", "b", payload={"text": "第二版"})
    after = await sop_dispatch.execute_sop_node(db, 1, "task", "join")
    assert after["receipts_by_node"]["join"][-1]["artifact_content"] == "第二版"
    assert after["receipts_by_node"]["join"][-1]["attempt"] == 2


def test_unmatched_route_is_blocking_and_never_silently_skips_required_work(db: SqlitePool) -> None:
    graph = _line(
        {"id": "choose", "kind": "human", "decision_options": ["是", "否"]},
        {"id": "check", "kind": "check", "check_id": "deliverable_quality"},
    )
    graph["edges"][0].update(type="cond", condition={"op": "decision_eq", "value": "是"})
    _start(db, graph)
    run = runtime.submit_sop_human_decision(db, 1, "task", "choose", decision="否")
    assert run["status"] == "blocked" and not run["signoff_gate"]["allowed"]
    with pytest.raises(AiTeamInputError):
        runtime.signoff_task_sop_run(db, 2, "task")


async def test_parallel_join_waits_for_all_and_rework_replays_intermediate_nodes(
    db: SqlitePool,
) -> None:
    graph = _repair()
    graph["nodes"].extend(
        [{"id": "bridge", "kind": "preview"}, {"id": "parallel", "kind": "agent"}]
    )
    graph["edges"][0]["to"] = "bridge"
    graph["edges"].extend(
        [
            {"id": "bridge-test", "from": "bridge", "to": "test"},
            {"id": "parallel-test", "from": "parallel", "to": "test"},
        ]
    )
    _start(db, graph)
    await sop_dispatch.execute_sop_node(db, 1, "task", "author", payload={"text": "初稿"})
    await sop_dispatch.execute_sop_node(db, 1, "task", "bridge")
    with pytest.raises(AiTeamInputError):
        await sop_dispatch.execute_sop_node(db, 1, "task", "test")
    await sop_dispatch.execute_sop_node(db, 1, "task", "parallel", payload={"text": "独立报告"})
    await sop_dispatch.execute_sop_node(db, 1, "task", "test")
    fixed = await sop_dispatch.trigger_sop_rework(
        db, 1, "task", "test", fix_payload={"content": "验证完毕"}
    )
    assert fixed["signoff_gate"]["allowed"]
    assert fixed["node_states"]["parallel"]["attempt"] == 1
    assert fixed["node_states"]["parallel"]["deliverable_version"] == 2
    assert fixed["node_states"]["test"]["deliverable_version"] == fixed["deliverable_version"] == 3
    assert fixed["receipts_by_node"]["test"][-1]["artifact_content"] == "验证完毕"
    assert fixed["node_states"]["bridge"]["attempt"] == fixed["node_states"]["test"]["attempt"] == 2
    assert len(fixed["artifacts"]) == 2


@pytest.mark.parametrize(("revision", "valid"), [("TODO", False), ("终稿已核对", True)])
async def test_later_expert_cannot_upgrade_an_earlier_check(
    db: SqlitePool, monkeypatch: pytest.MonkeyPatch, revision: str, valid: bool
) -> None:
    _start(
        db,
        _line(
            {"id": "draft", "kind": "agent"},
            {"id": "quality", "kind": "check", "check_id": "deliverable_quality"},
            {"id": "edit", "kind": "agent"},
            {"id": "sign", "kind": "human"},
        ),
    )
    await sop_dispatch.execute_sop_node(db, 1, "task", "draft", payload={"content": "已核对"})
    checked = await sop_dispatch.execute_sop_node(db, 1, "task", "quality")
    assert checked["node_states"]["quality"]["status"] == "done"
    monkeypatch.setattr(
        llm, "call_llm_chat_detailed", lambda *a, **kw: LLMCallResult(revision, True, "live")
    )
    await sop_dispatch.execute_sop_node(db, 1, "task", "edit")
    await drain_background_tasks()
    current = runtime.get_task_sop_run(db, 2, "task")
    assert current and current["deliverable_version"] == 2
    assert current["node_states"]["draft"]["deliverable_version"] == 1
    assert current["node_states"]["quality"]["deliverable_version"] == 1
    assert current["receipts_by_node"]["quality"] == checked["receipts_by_node"]["quality"]
    assert current["signoff_gate"]["blocking_node_ids"] == ["quality"]
    with pytest.raises(AiTeamInputError, match="换版"):
        runtime.signoff_task_sop_run(db, 2, "task")
    retry = await sop_dispatch.execute_sop_node(db, 1, "task", "quality")
    receipt = retry["receipts_by_node"]["quality"][-1]
    assert receipt["passed"] is valid and receipt["artifact_content"] == revision
    assert receipt["deliverable_version"] == retry["deliverable_version"] == 2
    assert retry["signoff_gate"]["allowed"] is valid
    assert retry["node_states"]["edit"]["status"] == ("done" if valid else "todo")
    if valid:
        signed = runtime.signoff_task_sop_run(db, 2, "task")
        assert signed["status"] == "signed_off" and signed["deliverable_version"] == 2


async def test_first_manual_check_input_is_the_approved_version(db: SqlitePool) -> None:
    _start(db, _line({"id": "gate", "kind": "check", "check_id": "deliverable_quality"}))
    run = await sop_dispatch.execute_sop_node(
        db, 1, "task", "gate", payload={"content": "已复验，交付内容完整"}
    )
    assert run["deliverable_version"] == run["node_states"]["gate"]["deliverable_version"] == 1
    runtime.signoff_task_sop_run(db, 2, "task", expected_deliverable_version=1)
    with db.connect() as conn:
        approved = conn.execute(
            "SELECT content_md FROM deliverable_versions WHERE group_id='task' AND human_status='approved'"
        ).fetchone()
    assert approved["content_md"] == run["receipts_by_node"]["gate"][0]["artifact_content"]


async def test_stale_manual_submission_cannot_reopen_a_concurrently_signed_run(
    db: SqlitePool,
) -> None:
    _start(db, _line({"id": "author", "kind": "agent"}, {"id": "sign", "kind": "human"}))
    await sop_dispatch.execute_sop_node(db, 1, "task", "author", payload={"content": "审阅稿"})
    stale = runtime.SopExecution(db, 1, "task", None)
    stale.flow.reset("author")
    await stale.perform(stale.flow, "author", {"content": "迟到的改稿"}, stale.content)
    signed = runtime.signoff_task_sop_run(db, 2, "task")
    with pytest.raises(OctopError) as conflict:
        stale.save()
    assert conflict.value.status == 409
    assert runtime.get_task_sop_run(db, 2, "task") == signed


async def test_artifact_content_scoped_by_team_and_task_and_cascades(db: SqlitePool) -> None:
    _start(db, _line({"id": "p", "kind": "preview"}))
    run = await sop_dispatch.execute_sop_node(
        db, 1, "task", "p", payload={"text": "<内部合同>", "title": "合同审查"}
    )
    [meta] = run["artifacts"]
    assert "content_text" not in meta
    aid = run["node_states"]["p"]["artifact_id"]
    assert (
        aid == meta["artifact_id"]
        and meta["receipt_id"] == run["receipts_by_node"]["p"][0]["receipt_id"]
    )
    full = runtime.get_sop_artifact(db, 2, "task", aid, team_id="team")
    assert "&lt;内部合同&gt;" in full["content_text"] and full["title"] == "合同审查"
    assert hashlib.sha256(full["content_text"].encode()).hexdigest() == meta["sha256"]
    for user, group, team in [
        (4, "task", "team"),
        (1, "task", "other"),
        (1, "spare", "team"),
        (1, "foreign", "other"),
    ]:
        with pytest.raises(OctopError):
            runtime.get_sop_artifact(db, user, group, aid, team_id=team)
    with pytest.raises(OctopError):
        runtime.get_task_sop_run(db, 4, "task")
    with pytest.raises(OctopError):
        await sop_dispatch.rerun_sop_from_node(db, 1, "task", "p", team_id="other")
    with db.transaction() as conn:
        conn.execute("DELETE FROM bot_groups WHERE group_id='task'")
        for table in ("task_sop_runs", "sop_transitions", "sop_artifacts", "sop_node_receipts"):
            assert conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0
        assert not conn.execute("PRAGMA foreign_key_check").fetchall()


async def test_nested_failure_block_and_retry_survive_child_template_deletion(
    db: SqlitePool,
) -> None:
    leaf = _publish(
        db,
        _line(
            {
                "id": "check",
                "kind": "check",
                "check_id": "data_reconcile",
                "check_params": {"expected_rows": 1, "expected_total": 6},
            }
        ),
        "明细",
    )
    middle = _publish(
        db, _line({"id": "inner", "kind": "sub", "sub_sop_id": leaf["sop_id"]}), "子流程"
    )
    _start(
        db,
        _line(
            {"id": "outer", "kind": "sub", "sub_sop_id": middle["sop_id"]},
            {"id": "preview", "kind": "preview", "preview_format": "markdown"},
        ),
    )
    store.delete_sop_template(db, 1, leaf["sop_id"])
    store.delete_sop_template(db, 1, middle["sop_id"])
    failed = await sop_dispatch.execute_sop_node(
        db, 1, "task", "outer", payload={"csv": "id,amount\n1,7"}
    )
    assert failed["status"] == "blocked" and failed["active_node_id"] == "outer"
    summary = failed["node_states"]["outer"]["sub_run_summary"]
    assert not summary["passed"] and summary["nodes"][0]["status"] == "failed"
    assert (
        not failed["signoff_gate"]["allowed"]
        and failed["node_states"]["preview"]["status"] == "todo"
    )
    with pytest.raises(AiTeamInputError):
        runtime.signoff_task_sop_run(db, 2, "task")
    fixed = await sop_dispatch.rerun_sop_from_node(
        db, 1, "task", "outer", payload={"rows": [{"id": "A", "amount": 6}]}
    )
    assert fixed["node_states"]["outer"]["sub_run_summary"]["passed"]
    assert fixed["active_node_id"] == "preview"
    receipts = fixed["receipts_by_node"]["outer::inner::check"]
    assert [(r["attempt"], r["exit_code"]) for r in receipts] == [(1, 1), (2, 0)]
    assert [r["deliverable_version"] for r in receipts] == [1, 2]
    preview = await sop_dispatch.execute_sop_node(db, 1, "task", "preview")
    assert preview["artifacts"][0]["mime_type"] == "text/markdown"
    assert preview["signoff_gate"]["allowed"]


async def test_subflow_uses_real_node_output_for_parent_gate(
    db: SqlitePool, monkeypatch: pytest.MonkeyPatch
) -> None:
    def chat(_db: SqlitePool, messages: list[Data], **kwargs: Any) -> LLMCallResult:
        assert "工程师" in messages[0]["content"] and "修复登录问题" in messages[1]["content"]
        assert "原始说明" in messages[1]["content"]
        assert kwargs["record_usage"]["agent_id"] == "ai-executor"
        return LLMCallResult("回归验证完毕", True, "live")

    monkeypatch.setattr(llm, "call_llm_chat_detailed", chat)
    sub = _publish(
        db, _line({"id": "work", "kind": "agent", "role": "工程师", "agent_id": "ai-executor"})
    )
    graph = _repair()
    graph["nodes"][0] = {"id": "author", "kind": "sub", "sub_sop_id": sub["sop_id"]}
    _start(db, graph)
    result = await sop_dispatch.execute_sop_node(
        db, 1, "task", "author", payload={"content": "原始说明"}
    )
    assert result["receipts_by_node"]["author"][0]["artifact_content"] == "回归验证完毕"
    assert (await sop_dispatch.execute_sop_node(db, 1, "task", "test"))["signoff_gate"]["allowed"]


async def test_nested_human_must_not_auto_pass(db: SqlitePool) -> None:
    child = _publish(db, _line({"id": "h", "kind": "human"}))
    _start(db, _line({"id": "sub", "kind": "sub", "sub_sop_id": child["sop_id"]}))
    assert not (await sop_dispatch.execute_sop_node(db, 1, "task", "sub"))["signoff_gate"][
        "allowed"
    ]
    payload = {"decisions": {"sub::h": "签收"}}
    with pytest.raises(OctopError) as denied:
        await sop_dispatch.rerun_sop_from_node(db, 1, "task", "sub", payload=payload)
    assert denied.value.code == ErrorCode.FORBIDDEN
    run = await sop_dispatch.rerun_sop_from_node(db, 2, "task", "sub", payload=payload)
    assert (
        run["signoff_gate"]["allowed"] and run["receipts_by_node"]["sub::h"][0]["summary"] == "签收"
    )


async def test_expert_assignment_and_concurrent_change_cannot_be_overwritten(
    db: SqlitePool, monkeypatch: pytest.MonkeyPatch
) -> None:
    _start(db, _repair())
    with pytest.raises(AiTeamInputError):
        runtime.assign_sop_node_expert(db, 1, "task", "test", role_name="审核")
    assigned = runtime.assign_sop_node_expert(
        db, 1, "task", "author", role_name="运维", agent_id="ai-executor"
    )
    assert assigned["node_states"]["author"]["role"] == "运维"
    assert assigned["graph"]["nodes"][0]["role"] == "开发"

    requests = []

    def chat(pool: SqlitePool, messages: list[Data], **kwargs: Any) -> LLMCallResult:
        requests.append(messages)
        return LLMCallResult("运维报告", True, "live")

    monkeypatch.setattr(llm, "call_llm_chat_detailed", chat)
    started = await sop_dispatch.execute_sop_node(db, 1, "task", "author")
    assert started["node_states"]["author"]["status"] == "running"
    with pytest.raises(OctopError) as busy:
        runtime.assign_sop_node_expert(db, 1, "task", "author", role_name="工程")
    assert busy.value.status == 409
    with pytest.raises(OctopError) as duplicate:
        await sop_dispatch.rerun_sop_from_node(db, 1, "task", "author")
    assert duplicate.value.status == 409
    await drain_background_tasks()
    current = runtime.get_task_sop_run(db, 1, "task")
    assert current and current["node_states"]["author"]["role"] == "运维"
    assert len(requests) == 1 and "运维" in requests[0][0]["content"]
    assert current["receipts_by_node"]["author"][0]["artifact_content"] == "运维报告"


async def test_pytest_uses_only_server_task_workspace(db: SqlitePool, tmp_path: Path) -> None:
    graph = _line(
        {
            "id": "test",
            "kind": "check",
            "check_id": "pytest_subset_gate",
            "check_params": {"paths": ["test_subset.py"]},
        }
    )
    _start(db, graph)
    path = workspaces_base_dir() / "3" / "task" / "repo"
    path.mkdir(parents=True)
    (path / "test_subset.py").write_text("def test_fails(): assert False", encoding="utf-8")
    (tmp_path / "test_subset.py").write_text("def test_passes(): pass", encoding="utf-8")

    def persist(directory: Path) -> None:
        with db.transaction() as conn:
            conn.execute(
                "UPDATE bot_groups SET code_context_json=? WHERE group_id='task'",
                (json.dumps({"task_workspace": {"work_dir": str(directory)}}),),
            )

    persist(tmp_path)
    with pytest.raises(AiTeamInputError):
        await sop_dispatch.execute_sop_node(db, 1, "task", "test", payload={"work_dir": str(path)})
    persist(path)
    checked = await sop_dispatch.execute_sop_node(
        db, 1, "task", "test", payload={"work_dir": str(tmp_path)}
    )
    assert checked["node_states"]["test"]["exit_code"] == 1 and checked["status"] == "blocked"
    assert "1 failed" in checked["receipts_by_node"]["test"][0]["stdout_excerpt"]


async def test_deliverable_replacement_requires_fresh_check_and_cannot_use_payload_as_pass(
    db: SqlitePool,
) -> None:
    def deliver(version: int, text: str) -> None:
        with db.transaction() as conn:
            conn.execute(
                """INSERT INTO deliverable_versions(group_id, version, title,content_md,content_hash,
                   author_agent_id,created_at) VALUES ('task',?,'正式交付',?,?,'ai-executor',1)""",
                (version, text, hashlib.sha256(text.encode()).hexdigest()),
            )
            conn.execute(
                "UPDATE bot_groups SET current_version=? WHERE group_id='task'", (version,)
            )

    deliver(1, "已复核，执行条款完整")
    _start(db, _line({"id": "quality", "kind": "check", "check_id": "deliverable_quality"}))
    done = await sop_dispatch.execute_sop_node(db, 1, "task", "quality")
    assert done["signoff_gate"]["allowed"]
    deliver(2, "TODO")
    updated = runtime.get_task_sop_run(db, 2, "task")
    assert updated and updated["signoff_gate"]["blocking_node_ids"] == ["quality"]
    with db.connect() as conn:
        assert runtime.evaluate_sop_signoff_gate(conn, "task") == updated["signoff_gate"]
        summary = runtime.get_task_sop_summaries_batch(conn, ["task"])["task"]
        assert (
            summary["blocked"] and summary["blocking_reason"] == updated["signoff_gate"]["reason"]
        )
    with pytest.raises(AiTeamInputError, match="换版"):
        runtime.signoff_task_sop_run(db, 2, "task")
    rerun = await sop_dispatch.execute_sop_node(
        db, 1, "task", "quality", payload={"content": "已完成"}
    )
    assert rerun["node_states"]["quality"]["status"] == "failed"
    assert rerun["receipts_by_node"]["quality"][-1]["artifact_content"] == "TODO"
    deliver(3, "终稿已通过复核")
    assert (await sop_dispatch.rerun_sop_from_node(db, 1, "task", "quality"))["signoff_gate"][
        "allowed"
    ]
    assert runtime.signoff_task_sop_run(db, 2, "task")["status"] == "signed_off"


async def test_conditional_endpoints_sign_only_the_selected_terminal_human(db: SqlitePool) -> None:
    graph = _line(
        {"id": "check", "kind": "check", "check_id": "python_expr_gate"},
        {"id": "yes", "kind": "human"},
    )
    graph["nodes"].append({"id": "other", "kind": "human"})
    graph["edges"][0].update(type="cond", condition={"op": "exit_code_eq", "value": 0})
    graph["edges"].append({"id": "default", "from": "check", "to": "other"})
    _start(db, graph)
    run = await sop_dispatch.execute_sop_node(db, 1, "task", "check", payload={"text": "已完成"})
    assert run["node_states"]["other"]["status"] == "skipped"
    assert run["signoff_gate"]["allowed"] and run["active_node_id"] == "yes"
    signed = runtime.signoff_task_sop_run(db, 2, "task")
    assert signed["node_states"]["yes"]["status"] == "done"
    assert signed["node_states"]["other"]["status"] == "skipped"
    assert signed["transitions"][-1]["from_node_id"] == "yes"


async def test_failed_agent_is_blocking_and_not_a_fabricated_success(
    db: SqlitePool, monkeypatch: pytest.MonkeyPatch
) -> None:
    _start(db, _repair())
    monkeypatch.setattr(
        llm,
        "call_llm_chat_detailed",
        lambda *a, **kw: LLMCallResult(None, False, "error", "模型无响应"),
    )
    await sop_dispatch.execute_sop_node(db, 1, "task", "author")
    await drain_background_tasks()
    result = runtime.get_task_sop_run(db, 1, "task")
    assert result
    assert result["status"] == "blocked"
    assert result["node_states"]["test"]["status"] == "todo"
    receipt = result["receipts_by_node"]["author"][0]
    assert (
        not receipt["passed"]
        and receipt["exit_code"] is None
        and receipt["summary"] == "模型无响应"
    )


def test_reject_binding_template_from_different_team_and_unauthorised_read(db: SqlitePool) -> None:
    sid = _publish(db, _repair())["sop_id"]
    with pytest.raises(AiTeamInputError):
        runtime.init_task_sop_run(db, group_id="foreign", sop_id=sid, caller_user_id=1)
    with pytest.raises(OctopError) as rejected:
        runtime.init_task_sop_run(db, group_id="task", sop_id=sid, caller_user_id=4)
    assert rejected.value.code == ErrorCode.FORBIDDEN
    assert store.get_sop_template(db, 1, sid)["used_count"] == 0
    assert runtime.get_task_sop_run(db, 1, "foreign") is None


async def test_child_build_error_blocks_parent_without_inventing_process_exit(
    db: SqlitePool,
) -> None:
    missing_input = _publish(db, _line({"id": "build", "kind": "preview"}))
    _start(db, _line({"id": "child", "kind": "sub", "sub_sop_id": missing_input["sop_id"]}))
    blocked = await sop_dispatch.execute_sop_node(db, 1, "task", "child")
    assert blocked["node_states"]["child"]["status"] == "failed"
    assert not blocked["signoff_gate"]["allowed"]
    receipt = blocked["receipts_by_node"]["child::build"][0]
    assert not receipt["passed"] and receipt["exit_code"] is None
    assert not blocked["artifacts"]


async def test_rework_sends_failure_evidence_to_expert_and_checks_generated_repair(
    db: SqlitePool, monkeypatch: pytest.MonkeyPatch
) -> None:
    failed = await _fail(db)

    def repair(_db: SqlitePool, messages: list[Data], **kwargs: Any) -> LLMCallResult:
        context = messages[1]["content"]
        assert failed["node_states"]["test"]["summary"] in context
        assert "请补测试结论" in context and "未修复" in context
        return LLMCallResult("验证完毕，测试结论已附", True, "live")

    monkeypatch.setattr(llm, "call_llm_chat_detailed", repair)
    await sop_dispatch.trigger_sop_rework(db, 1, "task", "test", reason="请补测试结论")
    await drain_background_tasks()
    fixed = runtime.get_task_sop_run(db, 1, "task")
    assert fixed
    assert fixed["node_states"]["test"]["exit_code"] == 0
    assert fixed["receipts_by_node"]["author"][-1]["artifact_content"] == "验证完毕，测试结论已附"
    assert fixed["signoff_gate"]["allowed"]


@pytest.mark.parametrize("blocker", ["conflict", "collaborator", "request"])
def test_sop_direct_signoff_requires_collaboration_clearance(db: SqlitePool, blocker: str) -> None:
    _start(db, _line({"id": "final", "kind": "human"}))
    with db.transaction() as conn:
        if blocker == "conflict":
            conn.execute("UPDATE bot_groups SET conflict_json='{}' WHERE group_id='task'")
        elif blocker == "collaborator":
            conn.execute("UPDATE users SET permissions=? WHERE id=3", ('["octop_bot"]',))
            conn.execute(
                "INSERT INTO task_collaborators(group_id,user_id,created_at,updated_at) VALUES ('task',3,1,1)"
            )
        else:
            conn.execute(
                "INSERT INTO task_human_requests(request_id,group_id,from_user_id,target_user_id,question,created_at) VALUES ('q','task',1,3,'请确认',1)"
            )
    with pytest.raises(AiTeamInputError, match="冲突|确认或回复"):
        runtime.signoff_task_sop_run(db, 2, "task")
    current = runtime.get_task_sop_run(db, 2, "task")
    assert current and current["node_states"]["final"]["status"] == "waiting"
    assert not any(item["action"] == "signoff" for item in current["transitions"])
