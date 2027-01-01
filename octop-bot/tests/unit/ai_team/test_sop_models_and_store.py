"""SOP canvas contracts and team isolation against a migrated SQLite database."""

from __future__ import annotations

import copy
import hashlib
import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from octop.infra.bot_groups.ai_team_domain.common import AiTeamInputError
from octop.infra.bot_groups.ai_team_domain.sop_ai_edit import suggest_sop_canvas_edit
from octop.infra.bot_groups.ai_team_domain.sop_models import (
    SopFlow,
    SopGraph,
    evaluate_condition,
    normalize_sop_graph,
    validate_sop_graph,
)
from octop.infra.bot_groups.ai_team_domain.sop_runtime import (
    init_task_sop_run,
    signoff_task_sop_run,
)
from octop.infra.bot_groups.ai_team_domain.sop_store import (
    capture_sop_from_task,
    create_sop_template,
    delete_sop_template,
    get_sop_template,
    list_sop_templates,
    publish_sop_template,
    require_sop_task,
    resolve_sop_version,
    set_sop_template_enabled,
    update_sop_draft,
    validate_sop_template,
)
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.errors import ErrorCode, OctopError


@pytest.fixture
def db(tmp_path: Path) -> Iterator[SqlitePool]:
    pool = SqlitePool(tmp_path / "sop.sqlite")
    try:
        run_migrations(pool)
        with pool.transaction() as conn:
            conn.executemany(
                """INSERT INTO users(id, username, password_hash, role, created_at)
                   VALUES (?, ?, '', 'user', 1)""",
                [(i, f"member{i}") for i in range(1, 6)],
            )
            conn.executemany(
                """INSERT INTO user_group(user_group_id, name, created_at, updated_at)
                   VALUES (?, ?, 1, 1)""",
                [("red", "A"), ("blue", "B")],
            )
            conn.executemany(
                "INSERT INTO user_group_member(user_group_id, user_id, created_at) VALUES (?, ?, 1)",
                [("red", 1), ("red", 2), ("blue", 1), ("blue", 3)],
            )
        yield pool
    finally:
        pool.close()


def _graph() -> dict[str, Any]:
    return {
        "schema_version": 1,
        "nodes": [
            {"id": "n1", "kind": "agent", "name": "修复", "x": -80, "y": 30.5},
            {"id": "n2", "kind": "check", "name": "检查", "check_id": "deliverable_quality"},
            {"id": "n3", "kind": "human", "name": "人工签收"},
        ],
        "edges": [
            {"id": "e1", "from": "n1", "to": "n2"},
            {"id": "e2", "from": "n2", "to": "n3"},
        ],
    }


def _sub(sop_id: str, version_id: str = "") -> dict[str, Any]:
    return {
        "nodes": [
            {"id": "s", "kind": "sub", "sub_sop_id": sop_id, "sub_sop_version_id": version_id}
        ],
        "edges": [],
    }


def _task(db: SqlitePool, stage: str = "awaiting_human", team: str | None = "red") -> None:
    with db.transaction() as conn:
        conn.execute(
            """INSERT INTO bot_groups(group_id, user_id, creator_user_id, approver_user_id,
               name, admin_id, member_ids, reply_mode, goal, created_at, pipeline_stage, group_kind,
               user_group_id, pipeline_roles_json)
               VALUES ('task', 2, 1, 2, '私有输入标题', 'ai', '[]', 'admin_first', '私有输入目标', 1,
                       ?, 'task', ?, ?)""",
            (
                stage,
                team,
                json.dumps(
                    [{"name": "工程师", "agent_id": "agent", "system_prompt": "私有输入提示词"}]
                ),
            ),
        )


def test_model_round_trip_keeps_wire_keys_and_all_kinds() -> None:
    graph = _graph()
    graph["nodes"].extend([{"id": "p", "kind": "preview"}, *_sub("child")["nodes"]])
    wire = normalize_sop_graph(graph)
    assert set(wire) == {"schema_version", "nodes", "edges"}
    assert set(wire["nodes"][0]) == {
        "id",
        "kind",
        "name",
        "short_name",
        "role",
        "agent_id",
        "executor",
        "rule",
        "check_id",
        "check_params",
        "decision_options",
        "sub_sop_id",
        "sub_sop_version_id",
        "preview_format",
        "x",
        "y",
    }
    assert wire["nodes"][0]["x"] == -80
    assert wire["nodes"][0]["y"] == 30.5
    assert wire["edges"][0] == {
        "id": "e1",
        "from": "n1",
        "to": "n2",
        "type": "normal",
        "label": "",
        "condition": None,
        "max_traversals": 3,
    }
    assert SopGraph.model_validate(wire).model_dump(by_alias=True) == wire


@pytest.mark.parametrize(
    ("condition", "expected"),
    [
        ({"op": "always"}, True),
        ({"op": "exit_code_eq", "value": 0}, True),
        ({"op": "exit_code_eq", "value": False}, False),
        ({"op": "exit_code_eq", "value": 1}, False),
        ({"op": "all_checks_passed", "value": False}, True),
        ({"op": "all_checks_passed", "value": True}, False),
        ({"op": "decision_eq", "value": "批准方案 A"}, True),
        ({"op": "decision_eq", "value": "批准方案 B"}, False),
        ({"op": "field_contains", "field": "summary", "value": "回归"}, True),
        ({"op": "field_contains", "field": "missing", "value": "回归"}, False),
        ({"op": "always", "script": "arbitrary()"}, False),
        ({"op": "unknown"}, False),
    ],
)
def test_safe_conditions(condition: dict[str, Any], expected: bool) -> None:
    context = {
        "exit_code": 0,
        "checks": [{"pass": True}, {"pass": False}],
        "decision": "批准方案 A",
        "summary": "执行回归",
    }
    assert evaluate_condition(condition, context) is expected


@pytest.mark.parametrize(("decision", "expected"), [("通过", ["specific"]), ("退回", ["other"])])
def test_always_is_a_fallback_for_specific_conditions(decision: str, expected: list[str]) -> None:
    graph = _graph()
    graph["edges"] = [
        {"id": "other", "from": "n1", "to": "n2", "type": "cond", "condition": {"op": "always"}},
        {
            "id": "specific",
            "from": "n1",
            "to": "n3",
            "type": "cond",
            "condition": {"op": "decision_eq", "value": "通过"},
        },
    ]
    flow = SopFlow(normalize_sop_graph(graph))
    flow.states["n1"]["status"] = "done"
    flow.advance("n1", {"decision": decision})
    assert flow.states["n1"]["edges"] == expected
    assert sorted(flow.states[k]["status"] for k in ("n2", "n3")) == ["skipped", "waiting"]


def test_human_review_follows_each_traversed_input_once() -> None:
    graph = _graph()
    graph["nodes"][0].update(kind="human", decision_options=["提交", "重审"])
    graph["nodes"][1].update(kind="human")
    graph["edges"] = [
        {"id": "first", "from": "n1", "to": "n2", "type": "normal"},
        {"id": "second", "from": "n1", "to": "n2", "type": "normal"},
        {"id": "next", "from": "n2", "to": "n3", "type": "normal"},
    ]
    flow = SopFlow(normalize_sop_graph(graph))
    assert not flow.requires_output("n1")
    assert not flow.requires_output("n2")
    assert flow.input_node_ids("n2") == []
    flow.states["n1"]["status"] = "done"
    flow.advance("n1", {"decision": "提交"})
    assert flow.input_node_ids("n2") == ["n1"]


def test_rework_edge_selection_respects_source_and_each_limit() -> None:
    graph = _graph()
    graph["edges"].extend(
        [
            {"id": "first", "type": "rework", "from": "n3", "to": "n1", "max_traversals": 1},
            {"id": "second", "type": "rework", "from": "n3", "to": "n2"},
            {"id": "another", "type": "rework", "from": "n2", "to": "n1"},
        ]
    )
    flow = SopFlow(normalize_sop_graph(graph))
    flow.states["n3"]["status"] = "failed"
    assert flow.rework_edge("n3", {}, edge_id="second")["to"] == "n2"
    assert flow.rework_edge("n3", {"first": 1})["id"] == "second"
    with pytest.raises(AiTeamInputError, match="最大打回次数"):
        flow.rework_edge("n3", {"first": 1}, edge_id="first")
    for invalid in ("another", "e2", "unknown"):
        with pytest.raises(AiTeamInputError):
            flow.rework_edge("n3", {}, edge_id=invalid)


@pytest.mark.parametrize(
    ("name", "goal"), [("立即付款", "核对"), ("复核", '{"goal":"上线新版本"}')]
)
def test_high_risk_signoff_needs_confirmation_even_without_a_delivery(
    db: SqlitePool, name: str, goal: str
) -> None:
    _task(db)
    with db.transaction() as conn:
        conn.execute("UPDATE bot_groups SET name=?, goal=? WHERE group_id='task'", (name, goal))
    template = create_sop_template(
        db, 1, name="签收", graph={"nodes": [{"id": "sign", "kind": "human"}]}, publish=True
    )
    init_task_sop_run(db, group_id="task", sop_id=template["sop_id"], caller_user_id=1)
    with pytest.raises(AiTeamInputError, match="高风险"):
        signoff_task_sop_run(db, 2, "task")
    assert signoff_task_sop_run(db, 2, "task", confirmed_high_risk=True)["status"] == "signed_off"


def test_pytest_paths_required_on_publish_but_optional_in_drafts(db: SqlitePool) -> None:
    graph = _graph()
    gate = graph["nodes"][1]
    gate["check_id"] = "pytest_subset_gate"
    draft = create_sop_template(db, 1, name="回归", graph=graph)
    with pytest.raises(AiTeamInputError, match="测试路径"):
        publish_sop_template(db, 1, draft["sop_id"])
    for paths in ([], " ", [""], [None], ["test_ok.py", "  "]):
        gate["check_params"] = {"paths": paths}
        [issue] = validate_sop_graph(graph)["errors"]
        assert issue["node_id"] == "n2" and issue["code"] == "missing_test_paths"
    for params in ({"paths": ["test_ok.py::test_pass"]}, {"test_paths": "test_ok.py"}):
        gate["check_params"] = params
        assert validate_sop_graph(graph)["valid"]


@pytest.mark.parametrize(
    ("edge", "error"),
    [
        ({"id": "e1"}, "duplicate_edge_id"),
        ({"from": "absent"}, "missing_endpoint"),
        ({"to": "absent"}, "missing_endpoint"),
        ({"type": "normal"}, "cycle"),
        ({"type": "cond", "condition": {"op": "always"}}, "cycle"),
        ({"type": "cond", "condition": {"op": "execute"}}, "invalid_condition"),
        ({"type": "cond", "condition": {"op": "exit_code_eq", "value": "0"}}, "invalid_condition"),
        ({"type": "cond", "condition": None}, "invalid_condition"),
        ({"type": "rework", "to": "n3"}, "rework_self_loop"),
        ({"type": "rework", "from": "n1", "to": "n3"}, "rework_not_upstream"),
        ({"max_traversals": 0}, "max_traversals"),
        ({"max_traversals": 11}, "max_traversals"),
        ({"max_traversals": True}, "invalid_graph"),
    ],
)
def test_invalid_edges_report_structured_errors(edge: dict[str, Any], error: str) -> None:
    graph = _graph()
    graph["edges"].append({"id": "back", "from": "n3", "to": "n1", "type": "rework", **edge})
    result = validate_sop_graph(graph)
    assert not result["valid"]
    assert error in {e["code"] for e in result["errors"]}
    for issue in result["errors"]:
        assert set(issue) == {"code", "message", "node_id", "edge_id"}
        assert issue["message"]


def test_graph_requires_unique_nodes_and_validates_registered_checks() -> None:
    assert validate_sop_graph({"nodes": []})["errors"][0]["code"] == "empty_graph"
    graph = _graph()
    graph["nodes"].append(graph["nodes"][0])
    graph["nodes"][1]["check_id"] = "arbitrary"
    graph["schema_version"] = 2
    assert {e["code"] for e in validate_sop_graph(graph)["errors"]} == {
        "duplicate_node_id",
        "unknown_check",
        "schema_version",
    }
    with pytest.raises(AiTeamInputError):
        normalize_sop_graph({"nodes": [{"id": "node", "kind": "arbitrary"}]})


@pytest.mark.parametrize("limit", [1, 10])
def test_rework_may_return_to_indirect_conditional_ancestor(limit: int) -> None:
    graph = _graph()
    graph["edges"][0].update(type="cond", condition={"op": "exit_code_eq", "value": 0})
    graph["edges"].append(
        {"id": "back", "from": "n3", "to": "n1", "type": "rework", "max_traversals": limit}
    )
    assert validate_sop_graph(graph) == {"valid": True, "errors": [], "warnings": []}


def test_seeding_is_per_team_once_even_if_every_template_is_disabled(db: SqlitePool) -> None:
    stock = list_sop_templates(db, 1)
    assert [s["name"] for s in stock] == [
        "研发缺陷修复与自动回归",
        "月度明细程序对账校验",
        "合同条款复核与预览签收",
    ]
    assert list_sop_templates(db, 2, team_id="red") == stock
    assert {s["sop_id"] for s in stock}.isdisjoint(s["sop_id"] for s in list_sop_templates(db, 3))
    for item in stock:
        assert item["enabled"] and item["published_version"] == 1
        assert item["published_graph"] == item["draft"]
        assert validate_sop_graph(item["draft"])["valid"]
        set_sop_template_enabled(db, 1, item["sop_id"], enabled=False)
    assert list_sop_templates(db, 2, include_disabled=False) == []
    assert len(list_sop_templates(db, 1)) == 3
    sid = stock[0]["sop_id"]
    assert set_sop_template_enabled(db, 2, sid, enabled=True)["enabled"]
    assert [s["sop_id"] for s in list_sop_templates(db, 1, include_disabled=False)] == [sid]


def test_publish_versions_and_draft_compare_and_swap(db: SqlitePool) -> None:
    draft = create_sop_template(db, 1, name=" 研发 ", description="缺陷修复", graph=_graph())
    sid = draft["sop_id"]
    assert draft["name"] == "研发" and draft["draft_revision"] == 1
    assert draft["published_graph"] is None and draft["versions"] == []
    assert len(list_sop_templates(db, 2)) == 1
    v1 = publish_sop_template(db, 1, sid)
    graph = _graph()
    graph["nodes"][0]["name"] = "专家修复"
    edited = update_sop_draft(db, 2, sid, expected_revision=1, name="新版", graph=graph)
    assert edited["draft_revision"] == 2 and edited["description"] == "缺陷修复"
    assert edited["published_graph"] == v1["draft"] != edited["draft"]
    with pytest.raises(OctopError) as error:
        update_sop_draft(db, 1, sid, expected_revision=1, description="旧操作")
    assert error.value.status == 409
    assert error.value.to_envelope(locale="zh")["error"]["code"] == "CONFLICT"
    assert get_sop_template(db, 1, sid) == edited
    v2 = publish_sop_template(db, 2, sid)
    assert v2["published_version"] == 2
    latest, original = v2["versions"]
    assert original == v1["versions"][0]
    assert latest["version_id"] == v2["published_version_id"]
    assert latest["published_by"] == 2
    assert latest["graph_hash"] != original["graph_hash"]
    with db.connect() as conn:
        raw = conn.execute(
            "SELECT graph_json FROM team_sop_versions WHERE version_id = ?", (latest["version_id"],)
        ).fetchone()
        assert latest["graph_hash"] == hashlib.sha256(raw["graph_json"].encode()).hexdigest()
        assert resolve_sop_version(conn, "red", sid, original["version_id"])["graph"] == v1["draft"]
    assert delete_sop_template(db, 1, sid) == {"deleted": True, "sop_id": sid}
    with db.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM team_sop_versions").fetchone()[0] == 0
    with pytest.raises(OctopError) as missing:
        get_sop_template(db, 1, sid)
    assert missing.value.code == ErrorCode.NOT_FOUND


def test_publication_is_atomic_and_drafts_can_be_incomplete(db: SqlitePool) -> None:
    with pytest.raises(AiTeamInputError):
        create_sop_template(db, 1, name=" ", graph=_graph())
    with pytest.raises(AiTeamInputError):
        create_sop_template(db, 1, name="不能发布", graph={"nodes": []}, publish=True)
    with db.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM team_sops").fetchone()[0] == 0
    draft = create_sop_template(db, 1, name="空白", graph={"nodes": []})
    with pytest.raises(AiTeamInputError):
        publish_sop_template(db, 1, draft["sop_id"])
    assert get_sop_template(db, 1, draft["sop_id"]) == draft


def test_team_bridge_cannot_read_or_mutate_out_of_scope(db: SqlitePool) -> None:
    item = create_sop_template(db, 1, team_id="red", name="内部", graph=_graph(), publish=True)
    sid = item["sop_id"]
    with pytest.raises(OctopError) as forbidden:
        list_sop_templates(db, 3, team_id="red")
    assert forbidden.value.code == ErrorCode.FORBIDDEN
    for call in (
        lambda: get_sop_template(db, 1, sid, team_id="blue"),
        lambda: publish_sop_template(db, 3, sid),
        lambda: update_sop_draft(db, 3, sid, expected_revision=1, name="外部"),
        lambda: set_sop_template_enabled(db, 3, sid, enabled=False),
        lambda: delete_sop_template(db, 3, sid),
    ):
        with pytest.raises(OctopError) as missing:
            call()
        assert missing.value.code == ErrorCode.NOT_FOUND
    assert not validate_sop_template(db, 1, _sub(sid), team_id="blue")["valid"]
    assert get_sop_template(db, 2, sid) == item
    with db.transaction() as conn:
        conn.execute("UPDATE user_group SET enabled = 0 WHERE user_group_id = 'red'")
    with pytest.raises(OctopError):
        get_sop_template(db, 2, sid, team_id="red")


def test_personal_templates_are_isolated(db: SqlitePool) -> None:
    item = create_sop_template(db, 4, name="私有", graph=_graph())
    assert list_sop_templates(db, 4)[0]["sop_id"] == item["sop_id"]
    with pytest.raises(OctopError):
        get_sop_template(db, 5, item["sop_id"])
    with pytest.raises(OctopError):
        list_sop_templates(db, 5, team_id=item["user_group_id"])


def test_subflows_require_exact_published_versions_and_pin_child_on_publish(db: SqlitePool) -> None:
    child_id = create_sop_template(db, 1, name="子", graph=_graph())["sop_id"]
    for sid in ("absent", child_id):
        assert validate_sop_template(db, 1, _sub(sid))["errors"][0]["code"] == "subflow_missing"
    first = publish_sop_template(db, 1, child_id)
    assert not validate_sop_template(db, 1, _sub(child_id, "bad-version"))["valid"]
    parent = create_sop_template(db, 1, name="父", graph=_sub(child_id), publish=True)
    pinned = parent["published_graph"]["nodes"][0]
    assert pinned["sub_sop_version_id"] == first["published_version_id"]
    assert not parent["draft"]["nodes"][0]["sub_sop_version_id"]
    second = publish_sop_template(db, 1, child_id)
    assert second["published_version_id"] != first["published_version_id"]
    assert get_sop_template(db, 1, parent["sop_id"])["published_graph"]["nodes"][0] == pinned
    for sid in (child_id, parent["sop_id"]):
        result = validate_sop_template(db, 1, _sub(sid), sop_id=child_id)
        assert result["errors"][0]["code"] == "subflow_cycle"
    update_sop_draft(db, 1, child_id, expected_revision=1, graph=_sub(parent["sop_id"]))
    with pytest.raises(AiTeamInputError):
        publish_sop_template(db, 1, child_id)
    assert get_sop_template(db, 1, child_id)["published_version"] == 2


def test_subflow_depth_is_checked_recursively(db: SqlitePool) -> None:
    graph = _graph()
    for depth in range(4):
        assert validate_sop_template(db, 1, graph)["valid"]
        item = create_sop_template(db, 1, name=f"层{depth}", graph=graph, publish=True)
        graph = _sub(item["sop_id"])
    assert validate_sop_template(db, 1, graph)["errors"][0]["code"] == "subflow_depth"


def test_capture_requires_approved_task_in_exact_team_and_strips_inputs(db: SqlitePool) -> None:
    _task(db)
    with pytest.raises(AiTeamInputError):
        capture_sop_from_task(db, 1, "task")
    with db.transaction() as conn:
        conn.execute("UPDATE bot_groups SET pipeline_stage='approved' WHERE group_id='task'")
    for caller, team in ((3, None), (1, "blue")):
        with pytest.raises(OctopError) as forbidden:
            capture_sop_from_task(db, caller, "task", team_id=team)
        assert forbidden.value.code == ErrorCode.FORBIDDEN
    draft = capture_sop_from_task(db, 1, "task")
    assert not draft["published_version"]
    assert validate_sop_graph(draft["draft"])["valid"]
    assert [n["kind"] for n in draft["draft"]["nodes"]] == ["agent", "check", "human"]
    assert draft["draft"]["nodes"][0]["agent_id"] == "agent"
    assert "私有输入" not in json.dumps(draft, ensure_ascii=False)


def test_capture_signed_run_copies_only_reusable_graph_and_checks(db: SqlitePool) -> None:
    _task(db)
    graph = _graph()
    graph["nodes"][1]["check_params"] = {
        "required_keywords": ["合同"],
        "content": "私有输入",
        "rows": [{"id": "私有输入"}],
    }
    graph["nodes"][1]["override_reason"] = "私有输入例外"
    graph["subflows"] = {"s": {"name": "私有输入子图"}}
    with db.transaction() as conn:
        conn.execute(
            """INSERT INTO task_sop_runs(run_id, group_id, sop_id, sop_version_id, sop_name,
               sop_version, graph_json, node_states_json, status, created_at, updated_at)
               VALUES ('r', 'task', 's', 'v', '流程', 1, ?, ?, 'signed_off', 1, 1)""",
            (json.dumps(graph), json.dumps({"n1": {"summary": "私有输入日志"}})),
        )
    saved = capture_sop_from_task(db, 2, "task", name="合同审核")
    assert saved["name"] == "合同审核"
    assert saved["draft"]["nodes"][1]["check_params"] == {"required_keywords": ["合同"]}
    assert "私有输入" not in json.dumps(saved, ensure_ascii=False)
    assert saved["draft"]["edges"] == normalize_sop_graph(graph)["edges"]


def test_task_access_preserves_private_scope_and_existing_controlled_task_guard(
    db: SqlitePool,
) -> None:
    _task(db, team=None)
    with db.connect() as conn:
        for caller, team in ((3, None), (3, "blue"), (2, "blue")):
            with pytest.raises(OctopError) as denied:
                require_sop_task(conn, caller, "task", team)
            assert denied.value.code == ErrorCode.FORBIDDEN
        assert require_sop_task(conn, 1, "task")["user_group_id"] == "user:1"
        assert require_sop_task(conn, 1, "task", "red")["user_group_id"] == "user:1"
        assert require_sop_task(conn, 2, "task", "red")["user_group_id"] == "user:1"
        conn.execute("UPDATE bot_groups SET control_scope='task' WHERE group_id='task'")
        with pytest.raises(OctopError):
            require_sop_task(conn, 1, "task")


def test_canvas_edit_can_be_replayed_without_moving_nodes_or_writing_draft(db: SqlitePool) -> None:
    original = create_sop_template(db, 1, name="回归流程", graph=_graph())
    sid = original["sop_id"]
    suggestion = suggest_sop_canvas_edit(
        db,
        2,
        sid,
        instruction="在签收前增加安全审计和预览节点，失败打回专家，最多 2 次",
        base_revision=1,
    )
    assert suggestion["validation"]["valid"] and suggestion["base_revision"] == 1
    preview = suggestion["preview_graph"]
    assert [n["kind"] for n in preview["nodes"]] == ["agent", "check", "check", "preview", "human"]
    audit = preview["nodes"][2]
    assert audit["check_id"] == "security_audit_gate"
    back = next(e for e in preview["edges"] if e["type"] == "rework")
    assert (back["from"], back["to"], back["max_traversals"]) == (audit["id"], "n1", 2)
    assert [node for node in preview["nodes"] if node["id"] in {"n1", "n2", "n3"}] == original[
        "draft"
    ]["nodes"]
    replayed = copy.deepcopy(original["draft"])
    for op in suggestion["operations"]:
        assert op["detail"]
        if op["op"] == "add_node":
            replayed["nodes"].insert(op["index"], op["node"])
        elif op["op"] == "add_edge":
            replayed["edges"].append(op["edge"])
        else:
            assert op["op"] == "update_edge" and op["edge_id"] == "e2"
            replayed["edges"][1] = op["edge"]
    assert replayed == preview
    assert get_sop_template(db, 2, sid) == original
    update_sop_draft(db, 1, sid, expected_revision=1, graph=preview)
    with pytest.raises(OctopError) as stale:
        suggest_sop_canvas_edit(db, 2, sid, instruction="加一个法务复核卡点", base_revision=1)
    assert stale.value.status == 409 and stale.value.code.value == "CONFLICT"


def test_incremental_rework_changes_only_the_selected_edge_and_validates_limit(
    db: SqlitePool,
) -> None:
    template = list_sop_templates(db, 2)[0]
    suggestion = suggest_sop_canvas_edit(
        db, 2, template["sop_id"], instruction="最多允许打回 11 次", base_revision=1
    )
    assert suggestion["preview_graph"]["nodes"] == template["draft"]["nodes"]
    [op] = suggestion["operations"]
    assert op["op"] == "update_edge"
    assert op["edge"]["max_traversals"] == 11
    assert not suggestion["validation"]["valid"]
    assert suggestion["validation"]["errors"][0]["code"] == "max_traversals"


def test_edit_suggests_published_child_only_from_same_team(db: SqlitePool) -> None:
    sid = create_sop_template(db, 1, name="主流程", graph=_graph())["sop_id"]
    child = create_sop_template(db, 1, name="内部复核", graph=_graph(), publish=True)
    create_sop_template(db, 3, name="外部复核", graph=_graph(), publish=True)
    edit = suggest_sop_canvas_edit(
        db, 2, sid, instruction="签收前插入子流程内部复核", base_revision=1
    )
    node = edit["preview_graph"]["nodes"][2]
    assert node["kind"] == "sub"
    assert node["sub_sop_id"] == child["sop_id"]
    assert node["sub_sop_version_id"] == child["published_version_id"]
    assert edit["validation"]["valid"]
    for instruction in ("插入子流程外部复核", "未定义的操作", ""):
        with pytest.raises(AiTeamInputError):
            suggest_sop_canvas_edit(db, 2, sid, instruction=instruction, base_revision=1)


def test_edit_keeps_conditions_on_their_original_source(db: SqlitePool) -> None:
    graph = _graph()
    graph["edges"][1].update(type="cond", condition={"op": "all_checks_passed", "value": True})
    item = create_sop_template(db, 1, name="按条件流转", graph=graph)
    edit = suggest_sop_canvas_edit(
        db, 1, item["sop_id"], instruction="在检查后加一个法务复核卡点", base_revision=1
    )
    preview = edit["preview_graph"]
    legal = preview["nodes"][2]
    assert legal["kind"] == "human" and legal["decision_options"]
    assert preview["edges"][1] == {**item["draft"]["edges"][1], "to": legal["id"]}
    assert edit["validation"]["valid"]
