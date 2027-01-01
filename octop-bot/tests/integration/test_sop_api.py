"""Exercise the canvas, task snapshots and both approval paths over the HTTP API."""

from __future__ import annotations

import asyncio
import hashlib
import json
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import pytest

from octop.infra.bot_groups.ai_team_domain import (
    deliverables,
    drain_background_tasks,
    drain_execution_timers,
    pipeline,
)
from octop.infra.bot_groups.ai_team_domain.llm import LLMCallResult
from tests.support.app import octop_client, write_octop_config
from tests.support.auth import create_user, resolve_user_id

ROOT = "/api/octop-bot/ai-team"
type Data = dict[str, Any]


@dataclass
class Api:
    client: httpx.AsyncClient
    auth: dict[str, str]

    async def request(
        self, method: str, path: str, body: Data | None = None, *, status: int = 200
    ) -> Data:
        response = await self.client.request(method, ROOT + path, headers=self.auth, json=body)
        assert response.status_code == status, (method, path, response.text)
        return response.json()

    async def publish(
        self, graph: Data, name: str = "交付复核", team_id: str | None = None
    ) -> Data:
        return await self.request(
            "POST", "/sops", {"graph": graph, "name": name, "publish": True, "team_id": team_id}
        )

    async def task(self, template: Data, **kwargs: Any) -> str:
        # Supply v1 through the deliverables API so checks run on a stable version without an LLM.
        created = await self.request(
            "POST", "/tasks", {"name": "复核", "sop_template_id": template["sop_id"], **kwargs}
        )
        gid = created["group"]["group_id"]
        assert created["group"]["sop_summary"]["sop_id"] == template["sop_id"]
        assert template["sop_id"] in {item["sop_id"] for item in created["sop_templates"]}
        await drain_background_tasks()
        version = await self.request(
            "POST",
            f"/groups/{gid}/deliverables",
            {"title": "合同 <A>", "content_md": "# 审阅稿\n交付内容"},
        )
        assert version["version"] == 1 and version["pipeline_stage"] == "awaiting_human"
        return gid

    async def team(self, name: str, *user_ids: int) -> str:
        created = await self.client.post("/api/user-groups", headers=self.auth, json={"name": name})
        assert created.status_code == 201, created.text
        tid = created.json()["user_group_id"]
        members = await self.client.put(
            f"/api/user-groups/{tid}/members", headers=self.auth, json={"user_ids": user_ids}
        )
        assert members.status_code == 200, members.text
        return tid


@pytest.fixture
def api(env_admin_client: tuple[httpx.AsyncClient, dict[str, str]]) -> Api:
    return Api(*env_admin_client)


def _chain(*nodes: Data) -> Data:
    return {
        "schema_version": 1,
        "nodes": list(nodes),
        "edges": [
            {"id": f"e{i}", "from": n["id"], "to": nodes[i + 1]["id"], "type": "normal"}
            for i, n in enumerate(nodes[:-1])
        ],
    }


def _repair_graph() -> Data:
    graph = _chain(
        {"id": "author", "kind": "agent", "name": "撰稿", "role": "作者", "x": 22, "y": 67},
        {
            "id": "gate",
            "kind": "check",
            "name": "回归校验",
            "check_id": "python_script_gate",
            "check_params": {"required_keywords": ["已复验"]},
        },
        {"id": "sign", "kind": "human", "name": "签收"},
    )
    graph["edges"].append(
        {"id": "back", "from": "gate", "to": "author", "type": "rework", "max_traversals": 1}
    )
    return graph


async def test_openapi_lists_the_canvas_and_runtime_contract(tmp_octop_home: Path) -> None:
    write_octop_config(tmp_octop_home, enable_api_docs=True)
    async with octop_client(tmp_octop_home) as (client, _):
        response = await client.get("/api/openapi.json")
        assert response.status_code == 200, response.text
        spec = response.json()
    assert any(tag["name"] == "ai-team-sop" and tag["description"] for tag in spec["tags"])
    run = "/tasks/{group_id}/sop"
    signoff = spec["paths"][ROOT + run + "/signoff"]["post"]
    expected_fields = {"expected_deliverable_version", "expected_run_rev"}
    assert expected_fields <= {p["name"] for p in signoff["parameters"] if p["in"] == "query"}
    assert expected_fields <= spec["components"]["schemas"]["SopSignoffInput"]["properties"].keys()
    override = spec["components"]["schemas"]["SopOverrideInput"]
    assert expected_fields | {"expected_receipt_id", "reason"} <= set(override["required"])
    expected = {
        "/sops": {"get", "post"},
        "/sops/validate": {"post"},
        "/sops/from-task": {"post"},
        "/sops/{sop_id}": {"get", "put", "patch", "delete"},
        "/sops/{sop_id}/publish": {"post"},
        "/sops/{sop_id}/suggest": {"post"},
        run: {"get"},
        run + "/signoff": {"post"},
        run + "/artifacts/{artifact_id}": {"get"},
    }
    for action in ("execute", "rework", "rerun", "decision", "override", "expert"):
        expected[f"{run}/nodes/{{node_id}}/{action}"] = {"post"}
    ids = set()
    for path, methods in expected.items():
        operations = spec["paths"][ROOT + path]
        assert set(operations) == methods
        for operation in operations.values():
            assert "ai-team-sop" in operation["tags"] and operation["summary"]
            op_id = operation["operationId"]
            assert op_id.startswith("ai_team_sop_") and op_id not in ids
            ids.add(op_id)


async def test_templates_validation_ai_edit_revision_and_publication(api: Api) -> None:
    assert (await api.client.get(f"{ROOT}/sops")).status_code == 401
    stock = (await api.request("GET", "/sops"))["items"]
    assert stock and all(t["published_version_id"] for t in stock)
    assert (await api.request("GET", "/overview"))["sop_templates"] == stock
    graph = _repair_graph()
    invalid = await api.request("POST", "/sops/validate", {"graph": {"nodes": [], "edges": []}})
    assert not invalid["valid"] and invalid["errors"][0]["code"] == "empty_graph"
    draft = await api.request("POST", "/sops", {"name": "研发", "graph": graph})
    assert not draft["published_version"] and draft["source_label"] == "画布新建"
    sid = draft["sop_id"]
    path = f"/sops/{sid}"
    assert await api.request("POST", "/sops/validate", {"graph": graph, "sop_id": sid}) == {
        "valid": True,
        "errors": [],
        "warnings": [],
    }
    original = await api.request("POST", f"{path}/publish")
    edit = {"instruction": "在签收前新增预览构建", "base_revision": draft["draft_revision"]}
    suggestion = await api.request("POST", f"{path}/suggest", edit)
    assert suggestion["base_revision"] == 1 and suggestion["validation"]["valid"]
    preview = suggestion["preview_graph"]
    assert [n["kind"] for n in preview["nodes"]] == ["agent", "check", "preview", "human"]
    assert [n for n in preview["nodes"] if n["kind"] != "preview"] == draft["draft"]["nodes"]
    operations = suggestion["operations"]
    assert {op["op"] for op in operations} == {"add_node", "add_edge", "update_edge"}
    assert all(op["detail"] for op in operations)
    assert await api.request("GET", path) == original

    update = {"graph": preview, "description": "新增预览", "expected_revision": 1}
    updated = await api.request("PUT", path, update)
    assert updated["draft_revision"] == 2 and updated["draft"] == preview
    assert updated["published_graph"] == original["draft"]
    stale = await api.request("PUT", path, update, status=409)
    assert stale["error"]["code"] == "CONFLICT"
    await api.request("POST", f"{path}/suggest", edit, status=409)
    latest = await api.request("POST", f"{path}/publish")
    assert [v["version"] for v in latest["versions"]] == [2, 1]
    assert latest["versions"][1] == original["versions"][0]

    assert not (await api.request("PATCH", path, {"enabled": False}))["enabled"]
    assert sid in {item["sop_id"] for item in (await api.request("GET", "/sops"))["items"]}
    enabled = await api.request("GET", "/sops?include_disabled=false")
    assert sid not in {t["sop_id"] for t in enabled["items"]}
    create = {"name": "复核", "sop_template_id": sid}
    await api.request("POST", "/tasks", create, status=400)
    assert (await api.request("PATCH", path, {"enabled": True}))["enabled"]
    await api.request("POST", "/tasks", {**create, "sop_version_id": "missing"}, status=400)
    await api.request(
        "POST",
        "/tasks",
        {"name": "复核", "sop_version_id": latest["published_version_id"]},
        status=400,
    )
    assert (await api.request("GET", "/tasks"))["tasks"] == []

    gid = await api.task(original, sop_version_id=original["published_version_id"])
    run = await api.request("GET", f"/tasks/{gid}/sop")
    assert run["sop_version"] == 1 and run["sop_version_id"] == original["published_version_id"]
    assert run["graph"] == original["draft"]
    assert (await api.request("GET", path))["used_count"] == 1
    assert await api.request("DELETE", path) == {"deleted": True, "sop_id": sid}
    await api.request("GET", path, status=404)
    assert await api.request("GET", f"/tasks/{gid}/sop") == run


async def test_publish_rejects_intervening_save_by_another_editor(api: Api) -> None:
    editor = Api(
        api.client,
        await create_user(api.client, api.auth, username="editor", permissions=["octop_bot"]),
    )
    owner_id = await resolve_user_id(api.client, api.auth, "admin")
    editor_id = await resolve_user_id(api.client, api.auth, "editor")
    team = await api.team("编辑组", owner_id, editor_id)
    template = await api.publish(_repair_graph(), team_id=team)
    path = f"/sops/{template['sop_id']}"
    first = await api.request(
        "PUT",
        path,
        {
            "team_id": team,
            "expected_revision": template["draft_revision"],
            "graph": _chain({"id": "a", "kind": "human"}),
        },
    )
    second = await editor.request(
        "PUT",
        path,
        {
            "team_id": team,
            "expected_revision": first["draft_revision"],
            "graph": _chain({"id": "b", "kind": "human"}),
        },
    )
    publish = f"{path}/publish?team_id={team}&expected_draft_revision="
    stale = await api.request("POST", publish + str(first["draft_revision"]), status=409)
    assert stale["error"]["code"] == "CONFLICT"
    assert await api.request("GET", f"{path}?team_id={team}") == second
    published = await editor.request("POST", publish + str(second["draft_revision"]))
    assert published["published_graph"] == second["draft"]
    assert published["versions"][0]["published_by"] == editor_id


async def _fail_gate(api: Api, gid: str) -> Data:
    nodes = f"/tasks/{gid}/sop/nodes"
    initial = await api.request("GET", f"/tasks/{gid}/sop")
    assert initial["node_states"]["author"]["status"] == "failed"
    assert initial["receipts_by_node"]["author"][0]["passed"] is False
    await api.request("POST", f"{nodes}/author/rerun", {"payload": {"content": "TODO"}})
    await drain_background_tasks()
    failed = await api.request("GET", f"/tasks/{gid}/sop")
    assert failed["status"] == "blocked" and not failed["signoff_gate"]["allowed"]
    assert "gate" in failed["signoff_gate"]["blocking_node_ids"]
    receipt = failed["receipts_by_node"]["gate"][-1]
    assert (
        failed["deliverable_version"] == failed["node_states"]["gate"]["deliverable_version"] == 2
    )
    assert receipt["artifact_content"] == "TODO"
    assert receipt["exit_code"] == 1 and receipt["passed"] is False
    assert receipt["command_argv"][0] == sys.executable and "-c" in receipt["command_argv"]
    assert json.loads(receipt["stdout_excerpt"]) == receipt["checks"]
    assert receipt["stderr_excerpt"] and any(not item["pass"] for item in receipt["checks"])
    return failed


async def _assert_blocked(api: Api, gid: str, reason: str) -> None:
    version = (await api.request("GET", f"/tasks/{gid}/sop"))["deliverable_version"]
    for path in (f"/groups/{gid}/deliverables/{version}/approve", f"/tasks/{gid}/sop/signoff"):
        denied = await api.request("POST", path, status=400)
        assert denied["error"]["message"] == reason
    task = await api.request("GET", f"/tasks/{gid}")
    assert task["group"]["pipeline_stage"] == "awaiting_human"
    assert task["deliverable_versions"][0]["human_status"] == "pending"


async def test_failed_process_blocks_both_paths_then_rework_signoff_and_capture(api: Api) -> None:
    template = await api.publish(_repair_graph())
    gid = await api.task(template)
    path = f"/tasks/{gid}/sop"
    expert = await api.request(
        "POST", f"{path}/nodes/author/expert", {"role_name": "交付专家", "agent_id": "ai-executor"}
    )
    assert expert["node_states"]["author"]["role"] == "交付专家"
    assert expert["node_states"]["author"]["agent_id"] == "ai-executor"
    failed = await _fail_gate(api, gid)
    assert (await api.request("GET", f"/tasks/{gid}"))["sop_run"] == failed
    reason = failed["signoff_gate"]["reason"]
    for view in ("/tasks", "/overview"):
        [item] = (await api.request("GET", view))["tasks"]
        summary = item["sop_summary"]
        assert summary["run_id"] == failed["run_id"]
        assert summary["blocked"] and summary["has_rework"] and summary["blocking_reason"] == reason
        assert summary["nodes"][1]["exit_code"] == 1
    await _assert_blocked(api, gid, reason)
    capture = {"group_id": gid, "name": "研发复验流程"}
    await api.request("POST", "/sops/from-task", capture, status=400)
    await api.request("POST", f"{path}/nodes/gate/rework", {"edge_id": "missing"}, status=400)
    fixed = await api.request(
        "POST",
        f"{path}/nodes/gate/rework",
        {
            "edge_id": "back",
            "reason": "补齐复验记录",
            "fix_payload": {"content": "已复验，内部记录 A-10"},
        },
    )
    first, second = fixed["receipts_by_node"]["gate"]
    assert first == failed["receipts_by_node"]["gate"][0]
    assert (first["deliverable_version"], second["deliverable_version"]) == (2, 3)
    assert second["attempt"] == 2 and second["exit_code"] == 0 and second["passed"]
    assert second["command_argv"] == first["command_argv"]
    assert all(item["pass"] for item in json.loads(second["stdout_excerpt"]))
    assert fixed["rework_counts"] == {"back": 1} and fixed["signoff_gate"]["allowed"]
    [rework] = [tr for tr in fixed["transitions"] if tr["action"] == "rework"]
    assert rework["receipt_id"] == first["receipt_id"] and rework["edge_id"] == "back"
    assert rework["reason"] == "补齐复验记录" and rework["to_node_id"] == "author"
    assert fixed["deliverable_version"] == fixed["node_states"]["gate"]["deliverable_version"] == 3
    assert fixed["node_states"]["author"]["deliverable_version"] == 3
    assert second["artifact_content"] == "已复验，内部记录 A-10"
    await api.request("POST", f"{path}/signoff?expected_deliverable_version=2", status=409)
    await api.request(
        "POST", f"{path}/signoff", {"expected_run_rev": failed["run_rev"]}, status=409
    )
    assert await api.request("GET", path) == fixed
    signed = await api.request(
        "POST",
        f"{path}/signoff",
        {"expected_deliverable_version": 3, "expected_run_rev": fixed["run_rev"]},
    )
    assert signed["status"] == "signed_off" and signed["node_states"]["sign"]["status"] == "done"
    assert signed["transitions"][-1]["action"] == "signoff"
    versions = (await api.request("GET", f"/tasks/{gid}"))["deliverable_versions"]
    [approved] = [v for v in versions if v["human_status"] == "approved"]
    assert approved["version"] == 3 and approved["content_md"] == second["artifact_content"]
    assert versions[1]["content_md"] == first["artifact_content"] == "TODO"
    saved = await api.request("POST", "/sops/from-task", capture)
    assert saved["name"] == capture["name"] and saved["source_label"] == "已签收任务沉淀"
    assert saved["sop_id"] != template["sop_id"] and saved["published_version"] == 0
    assert saved["draft"] == template["published_graph"]
    assert "A-10" not in json.dumps(saved)


async def test_new_deliverable_needs_fresh_evidence_after_explicit_signoff(api: Api) -> None:
    graph = _chain(
        {"id": "check", "kind": "check", "check_id": "python_script_gate"},
        {"id": "sign", "kind": "human"},
    )
    gid = await api.task(await api.publish(graph))
    path = f"/tasks/{gid}/sop"
    first_run = await api.request("GET", path)
    assert first_run["receipts_by_node"]["check"][0]["exit_code"] == 1
    await api.request("POST", f"{path}/nodes/check/rerun", {})
    old = await api.request("POST", f"{path}/signoff")
    assert old["status"] == "signed_off"
    version = await api.request(
        "POST", f"/groups/{gid}/deliverables", {"title": "修订版", "content_md": "更新后的交付内容"}
    )
    assert version["version"] == 2
    stale = await api.request("GET", path)
    assert stale["status"] != "signed_off" and not stale["signoff_gate"]["allowed"]
    await api.request("POST", f"{path}/signoff", status=400)
    await api.request("POST", f"/groups/{gid}/deliverables/2/approve", status=400)
    rerun = await api.request("POST", f"{path}/nodes/check/rerun", {})
    checks = rerun["receipts_by_node"]["check"]
    assert checks[:2] == old["receipts_by_node"]["check"]
    assert checks[2]["artifact_content"] == "更新后的交付内容" and checks[2]["attempt"] == 3
    assert rerun["signoff_gate"]["allowed"]
    signed = await api.request("POST", f"{path}/signoff")
    assert signed["status"] == "signed_off"
    assert sum(t["action"] == "signoff" for t in signed["transitions"]) == 2


@pytest.mark.parametrize(
    ("kind", "override"), [("check", False), ("preview", False), ("check", True)]
)
async def test_execute_stale_evidence_preserves_downstream_edit(
    api: Api, monkeypatch: pytest.MonkeyPatch, kind: str, override: bool
) -> None:
    calls = 0

    async def model(db: Any, messages: list[Data], **kwargs: Any) -> LLMCallResult:
        nonlocal calls
        calls += 1
        if override and calls == 1:
            return LLMCallResult("TODO", True, "live")
        return LLMCallResult(f"专家交付第{calls}版", True, "live")

    monkeypatch.setattr(pipeline, "call_llm_chat_async", model)
    graph = _chain(
        {"id": "draft", "kind": "agent"},
        {"id": "gate", "kind": kind, "check_id": "deliverable_quality" if kind == "check" else ""},
        {"id": "edit", "kind": "agent"},
        {"id": "sign", "kind": "human"},
    )
    template = await api.publish(graph)
    task = await api.request(
        "POST", "/tasks", {"name": "复验", "sop_template_id": template["sop_id"]}
    )
    path = f"/tasks/{task['group_id']}/sop"
    await drain_background_tasks()
    if override:
        failed = await api.request("GET", path)
        await api.request(
            "POST",
            f"{path}/nodes/gate/override",
            {"reason": "交给下游专家补齐", **_override_target(failed)},
        )
        await drain_background_tasks()
    stale = await api.request("GET", path)
    assert stale["signoff_gate"]["blocking_node_ids"] == ["gate"]
    assert stale["node_states"]["gate"]["deliverable_version"] == 1

    await api.request("POST", f"{path}/nodes/gate/execute", {})
    await drain_background_tasks()
    ready = await api.request("GET", path)
    assert calls == 2 and ready["deliverable_version"] == stale["deliverable_version"] == 2
    assert ready["receipts_by_node"]["edit"] == stale["receipts_by_node"]["edit"]
    assert [r["deliverable_version"] for r in ready["receipts_by_node"]["gate"]] == [1, 2]
    assert ready["receipts_by_node"]["gate"][-1]["artifact_content"] == "专家交付第2版"
    if override:
        [audit] = [t for t in ready["transitions"] if t["action"] == "override"]
        assert audit["receipt_id"] == ready["receipts_by_node"]["gate"][0]["receipt_id"]
        assert "override_reason" not in ready["node_states"]["gate"]
        assert ready["node_states"]["gate"]["status"] == "done"
    assert ready["signoff_gate"]["allowed"]
    assert (await api.request("POST", f"{path}/signoff"))["status"] == "signed_off"


async def test_approval_rechecks_gate_at_completion_then_signs_once(
    api: Api, monkeypatch: pytest.MonkeyPatch, env: tuple[httpx.AsyncClient, Any, dict[str, str]]
) -> None:
    monkeypatch.setattr(deliverables, "_EXEC_STEP_SECONDS", 0.01)
    gid = await api.task(await api.publish(_repair_graph()))
    path = f"/tasks/{gid}"
    nodes = f"{path}/sop/nodes"
    approve = f"/groups/{gid}/deliverables/2/approve"
    await api.request("POST", f"{nodes}/author/rerun", {"payload": {"content": "已复验"}})
    await drain_background_tasks()
    ready = await api.request("GET", f"{path}/sop")
    assert ready["signoff_gate"]["allowed"]
    changed = await api.request("POST", f"{nodes}/author/expert", {"role_name": "审稿专家"})
    assert changed["deliverable_version"] == ready["deliverable_version"] == 2
    assert changed["run_rev"] > ready["run_rev"]
    await api.request("POST", f"{path}/sop/signoff?expected_run_rev={ready['run_rev']}", status=409)
    assert (await api.request("POST", approve))["pipeline_stage"] == "exec_countdown"
    await api.request("POST", f"/groups/{gid}/deliverables/1/approve", status=400)
    await api.request("POST", f"{nodes}/author/rerun", {"payload": {"content": "新稿"}}, status=400)
    await api.request("POST", f"{nodes}/gate/rerun", {}, status=400)
    # Simulate a stale receipt discovered after countdown began, independently of the rerun guard.
    with env[1].services.db.transaction() as conn:
        row = conn.execute(
            "SELECT node_states_json FROM task_sop_runs WHERE group_id=?", (gid,)
        ).fetchone()
        states = json.loads(row["node_states_json"])
        states["gate"]["deliverable_version"] = 1
        conn.execute(
            "UPDATE task_sop_runs SET node_states_json=? WHERE group_id=?",
            (json.dumps(states), gid),
        )
    await api.request("POST", f"{path}/execution/start-now")
    await drain_execution_timers()
    pending = await api.request("GET", path)
    assert pending["group"]["pipeline_stage"] == "awaiting_human"
    assert pending["deliverable_versions"][0]["human_status"] == "pending"
    assert pending["sop_run"]["status"] != "signed_off"

    fresh = await api.request("POST", f"{nodes}/gate/rerun", {})
    assert fresh["signoff_gate"]["allowed"]
    await api.request("POST", approve)
    await api.request("POST", f"{path}/execution/start-now")
    await drain_execution_timers()
    task = await api.request("GET", path)
    assert task["group"]["pipeline_stage"] == "approved"
    assert task["deliverable_versions"][0]["human_status"] == "approved"
    assert (
        task["deliverable_versions"][0]["content_md"]
        == fresh["receipts_by_node"]["gate"][-1]["artifact_content"]
        == "已复验"
    )
    run = task["sop_run"]
    assert run["status"] == "signed_off" and run["node_states"]["sign"]["status"] == "done"
    [signoff] = [t for t in run["transitions"] if t["action"] == "signoff"]
    assert signoff["actor_user_id"] == task["group"]["approver_user_id"]
    assert (await api.request("GET", "/tasks"))["tasks"][0]["sop_summary"]["status"] == "signed_off"


async def test_personal_sop_can_be_signed_from_the_workspace_after_joining_a_team(api: Api) -> None:
    template = await api.publish(_chain({"id": "sign", "kind": "human"}))
    gid = await api.task(template)
    owner_id = await resolve_user_id(api.client, api.auth, "admin")
    team = await api.team("新团队", owner_id)
    overview = await api.request("GET", f"/overview?team_id={team}")
    [task] = overview["tasks"]
    assert task["group_id"] == gid and not task["user_group_id"]
    path = f"/tasks/{gid}/sop"
    run = await api.request("GET", f"{path}?team_id={team}")
    assert run["signoff_gate"]["allowed"]
    signed = await api.request(
        "POST",
        f"{path}/signoff?team_id={team}&expected_run_rev={run['run_rev']}"
        f"&expected_deliverable_version={run['deliverable_version']}",
    )
    assert signed["status"] == "signed_off"
    assert signed["transitions"][-1]["actor_user_id"] == owner_id


def _override_target(run: Data) -> Data:
    return {
        "expected_receipt_id": run["node_states"]["gate"]["last_receipt_id"],
        "expected_deliverable_version": run["deliverable_version"],
        "expected_run_rev": run["run_rev"],
    }


async def test_override_applies_only_to_the_failure_reviewed_by_the_owner(api: Api) -> None:
    graph = _chain(_repair_graph()["nodes"][1], {"id": "sign", "kind": "human"})
    gid = await api.task(await api.publish(graph))
    path = f"/tasks/{gid}/sop"
    gate = f"{path}/nodes/gate"
    failed = await api.request("POST", f"{gate}/rerun", {})
    assert failed["node_states"]["gate"]["status"] == "failed"
    original = _override_target(failed)
    reason = {"reason": "已逐项复核首版"}
    await api.request("POST", f"{gate}/override", reason, status=422)
    await api.request(
        "POST", f"/groups/{gid}/deliverables", {"title": "修订版", "content_md": "另一份交付物"}
    )
    stale = await api.request("GET", path)
    assert stale["deliverable_version"] == 2
    await api.request("POST", f"{gate}/override", reason | _override_target(stale), status=409)
    latest = await api.request("POST", f"{gate}/rerun", {})
    assert latest["node_states"]["gate"]["status"] == "failed"
    current = _override_target(latest)
    await api.request("POST", f"{gate}/override", reason | original, status=409)
    for key, old_value in original.items():
        assert current[key] != old_value
        await api.request(
            "POST", f"{gate}/override", reason | current | {key: old_value}, status=409
        )
    assert await api.request("GET", path) == latest
    accepted = await api.request(
        "POST", f"{gate}/override", current | {"reason": "已逐项复核修订版", "action": "skip"}
    )
    [audit] = [t for t in accepted["transitions"] if t["action"] == "skip"]
    assert audit["receipt_id"] == current["expected_receipt_id"]
    assert accepted["signoff_gate"]["allowed"]


async def test_override_owner_is_distinct_from_final_approver_and_rework_limit(api: Api) -> None:
    member = Api(
        api.client,
        await create_user(api.client, api.auth, username="reviewer", permissions=["octop_bot"]),
    )
    owner_id = await resolve_user_id(api.client, api.auth, "admin")
    approver_id = await resolve_user_id(api.client, api.auth, "reviewer")
    team = await api.team("交付组", owner_id, approver_id)
    template = await api.publish(_repair_graph(), team_id=team)
    gid = await api.task(template, team_id=team, approver_user_id=approver_id)
    path = f"/tasks/{gid}/sop"
    gate = f"{path}/nodes/gate"
    await _fail_gate(api, gid)
    manual = await api.request(
        "POST", f"{gate}/rework", {"fix_payload": {"content": "二稿"}, "auto_recheck": False}
    )
    assert manual["node_states"]["gate"]["status"] == "waiting"
    failed = await api.request(
        "POST", f"{gate}/execute", {"team_id": team, "payload": {"passed": True, "exit_code": 0}}
    )
    assert failed["receipts_by_node"]["gate"][-1]["exit_code"] == 1
    assert failed["rework_counts"] == {"back": 1}
    await api.request("POST", f"{gate}/rework", {"fix_payload": {"content": "已复验"}}, status=400)
    reason = {"reason": "负责人已逐条人工复核", "team_id": team, **_override_target(failed)}
    await member.request("POST", f"{gate}/override", reason, status=403)
    assert await api.request("GET", f"{path}?team_id={team}") == failed
    overridden = await api.request("POST", f"{gate}/override", reason)
    state = overridden["node_states"]["gate"]
    assert state["status"] == "overridden" and state["exit_code"] == 1
    assert state["override_by"] == owner_id and overridden["signoff_gate"]["allowed"]
    assert overridden["receipts_by_node"] == failed["receipts_by_node"]
    [audit] = [t for t in overridden["transitions"] if t["action"] == "override"]
    assert audit["reason"] == reason["reason"] and audit["actor_user_id"] == owner_id
    assert audit["receipt_id"] == failed["receipts_by_node"]["gate"][-1]["receipt_id"]
    await api.request("POST", f"{path}/signoff?team_id={team}", status=403)
    signed = await member.request("POST", f"{path}/signoff?team_id={team}")
    assert signed["status"] == "signed_off"
    assert signed["transitions"][-1]["actor_user_id"] == approver_id


async def test_nested_check_failure_blocks_parent_and_keeps_child_receipt(api: Api) -> None:
    check = _repair_graph()["nodes"][1]
    child = await api.publish(_chain(check), "子流程")
    sub = {"id": "sub", "kind": "sub", "name": "执行子流程", "sub_sop_id": child["sop_id"]}
    parent = await api.publish(_chain(sub, {"id": "sign", "kind": "human"}), "主流程")
    assert (
        parent["published_graph"]["nodes"][0]["sub_sop_version_id"] == child["published_version_id"]
    )
    gid = await api.task(parent)
    failed = await api.request("GET", f"/tasks/{gid}/sop")
    assert failed["status"] == "blocked" and failed["active_node_id"] == "sub"
    summary = failed["node_states"]["sub"]["sub_run_summary"]
    assert not summary["passed"] and summary["nodes"][0]["exit_code"] == 1
    assert failed["receipts_by_node"]["sub::gate"][0]["exit_code"] == 1
    assert "sub" in failed["signoff_gate"]["blocking_node_ids"]
    await _assert_blocked(api, gid, failed["signoff_gate"]["reason"])


async def test_conditional_decision_rerun_and_preview_artifact_isolation(api: Api) -> None:
    other = Api(
        api.client,
        await create_user(api.client, api.auth, username="outsider", permissions=["octop_bot"]),
    )
    admin_id = await resolve_user_id(api.client, api.auth, "admin")
    team = await api.team("合同组", admin_id)
    other_team = await api.team(
        "其他组", admin_id, await resolve_user_id(api.client, api.auth, "outsider")
    )
    graph = {
        "schema_version": 1,
        "nodes": [
            {"id": "choose", "kind": "human", "decision_options": ["生成预览", "直接审阅"]},
            {"id": "preview", "kind": "preview", "preview_format": "html"},
            {"id": "review", "kind": "agent"},
            {"id": "sign", "kind": "human"},
        ],
        "edges": [
            {
                "id": "build",
                "from": "choose",
                "to": "preview",
                "type": "cond",
                "condition": {"op": "decision_eq", "value": "生成预览"},
            },
            {"id": "fallback", "from": "choose", "to": "review", "type": "normal"},
            {"id": "built", "from": "preview", "to": "sign", "type": "normal"},
            {"id": "reviewed", "from": "review", "to": "sign", "type": "normal"},
        ],
    }
    template = await api.publish(graph, team_id=team)
    sid = template["sop_id"]
    gid = await api.task(template, team_id=team)
    path = f"/tasks/{gid}/sop"
    nodes = f"{path}/nodes"
    choose = f"{nodes}/choose/decision"
    route = await api.request(
        "POST", choose, {"decision": "生成预览", "note": "同意构建", "team_id": team}
    )
    assert (
        route["active_node_id"] == "preview"
        and route["node_states"]["review"]["status"] == "skipped"
    )
    assert route["transitions"][-1]["edge_id"] == "build"
    assert route["transitions"][-2]["reason"] == "同意构建"
    await drain_background_tasks()
    built = await api.request("GET", path)
    assert built["signoff_gate"]["allowed"]
    await api.request("GET", f"{path}?team_id={other_team}", status=403)
    await api.request("POST", f"{path}/signoff?team_id={other_team}", status=403)
    [meta] = built["artifacts"]
    aid = meta["artifact_id"]
    assert meta["receipt_id"] == built["receipts_by_node"]["preview"][0]["receipt_id"]
    artifact_path = f"{path}/artifacts/{aid}"
    artifact = await api.request("GET", f"{artifact_path}?team_id={team}")
    content = artifact["content_text"]
    assert artifact["mime_type"] == "text/html" and "合同 &lt;A&gt;" in content
    assert "交付内容" in content and len(content.encode()) == meta["size_bytes"]
    assert hashlib.sha256(content.encode()).hexdigest() == meta["sha256"] == artifact["sha256"]
    await api.request("POST", f"{nodes}/choose/rerun", {"team_id": team})
    other_branch = await api.request("POST", choose, {"decision": "直接审阅"})
    assert other_branch["node_states"]["preview"]["status"] == "skipped"
    assert (
        other_branch["active_node_id"] == "review" and not other_branch["signoff_gate"]["allowed"]
    )

    await drain_background_tasks()
    other_branch = await api.request("GET", path)
    assert other_branch["node_states"]["review"]["status"] == "failed"
    await other.request("GET", f"/sops?team_id={team}", status=403)
    await other.request("GET", f"/sops/{sid}?team_id={other_team}", status=404)
    await api.request("GET", f"/sops/{sid}?team_id={other_team}", status=404)
    await other.request("GET", path, status=403)
    await other.request("GET", artifact_path, status=403)
    await other.request(
        "POST", f"{nodes}/review/execute", {"payload": {"content": "越权"}}, status=403
    )
    await other.request("POST", "/sops/from-task", {"group_id": gid}, status=403)
    await api.request("GET", f"{artifact_path}?team_id={other_team}", status=403)
    await api.request("POST", f"{nodes}/review/rerun", {"team_id": other_team}, status=403)
    overview = await other.request("GET", f"/overview?team_id={other_team}")
    assert sid not in {t["sop_id"] for t in overview["sop_templates"]}
    assert gid not in {t["group_id"] for t in overview["tasks"]}
    assert (await api.request("GET", path)) == other_branch


async def test_unbound_task_has_no_run_and_can_be_captured_after_approval(
    api: Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(deliverables, "_EXEC_STEP_SECONDS", 0.01)
    created = await api.request("POST", "/tasks", {"name": "独立交付"})
    gid = created["group"]["group_id"]
    path = f"/tasks/{gid}"
    assert (await api.request("GET", path))["sop_run"] is None
    assert await api.request("GET", f"{path}/sop") is None
    await api.request(
        "POST", f"/groups/{gid}/deliverables", {"title": "版本", "content_md": "正文"}
    )
    await api.request("POST", f"/groups/{gid}/deliverables/1/approve")
    await api.request("POST", f"{path}/execution/start-now")
    await drain_execution_timers()
    assert (await api.request("GET", path))["group"]["pipeline_stage"] == "approved"
    saved = await api.request("POST", "/sops/from-task", {"group_id": gid})
    assert [n["kind"] for n in saved["draft"]["nodes"]][-2:] == ["check", "human"]
    assert not saved["published_version"]


async def test_sop_human_intake_drives_only_selected_experts(
    api: Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[str] = []
    release = asyncio.Event()
    started = asyncio.Event()

    async def model(db: Any, messages: list[Data], **kwargs: Any) -> LLMCallResult:
        calls.append(str(messages))
        started.set()
        await release.wait()
        return LLMCallResult(f"专家交付第{len(calls)}版", True, "live")

    monkeypatch.setattr(pipeline, "call_llm_chat_async", model)
    graph = _chain(
        {"id": "need", "name": "需求产出", "kind": "human"},
        {"id": "confirm", "name": "开发者确认", "kind": "human"},
        {"id": "expert", "name": "专家执行", "kind": "agent", "rule": "实现已确认的功能"},
        {"id": "verify", "name": "需求产出者检验", "kind": "human"},
        {"id": "review", "name": "新专家节点", "kind": "agent"},
        {"id": "finish", "name": "合并至主分支", "kind": "agent"},
    )
    template = await api.publish(graph)
    created = await api.request(
        "POST",
        "/tasks",
        {
            "name": "新团队标准流程任务",
            "goal": "验证必须由所选流程驱动派发",
            "sop_template_id": template["sop_id"],
        },
    )
    gid = created["group_id"]
    task = f"/tasks/{gid}"
    nodes = f"{task}/sop/nodes"
    assert not created["async_running"]
    await drain_background_tasks()
    assert not calls
    assert created["group"]["pipeline_roles"] == []
    assert created["pipeline_stage"] == "awaiting_human"
    assert created["sop_run"]["active_node_id"] == "need"
    assert not created["group_messages"]
    assert created["sop_run"]["signoff_node_id"] == ""
    for endpoint, body in (
        (f"/groups/{gid}/messages", {"text": "发起修订"}),
        (f"{task}/retry", {}),
        (f"{task}/pause", {}),
    ):
        await api.request("POST", endpoint, body, status=400)
    assert not calls
    result = await api.request(
        "POST", f"{nodes}/need/decision", {"decision": "通过", "note": "新增导出清单"}
    )
    assert result["active_node_id"] == "confirm" and not calls
    try:
        running = await api.request("POST", f"{nodes}/confirm/decision", {"decision": "通过"})
        assert running["node_states"]["expert"]["status"] == "running"
        await asyncio.wait_for(started.wait(), 5)
        assert len(calls) == 1 and "新增导出清单" in calls[0] and "实现已确认的功能" in calls[0]
        await api.request("POST", f"{nodes}/expert/rerun", {}, status=409)
    finally:
        release.set()
    await drain_background_tasks()
    paused = await api.request("GET", task)
    assert paused["sop_run"]["active_node_id"] == "verify"
    assert paused["group"]["pipeline_stage"] == "awaiting_human"
    assert paused["deliverable_versions"][0]["content_md"] == "专家交付第1版"
    assert any(m["sender_name"] == "专家执行" for m in paused["group_messages"])
    await api.request(
        "POST", f"{nodes}/verify/decision", {"decision": "通过", "note": "确认可以继续"}
    )
    await drain_background_tasks()
    detail = await api.request("GET", task)
    assert len(calls) == 3 and "专家交付第1版" in calls[1] and "确认可以继续" in calls[1]
    assert "专家交付第2版" in calls[2]
    assert detail["sop_run"]["signoff_gate"]["allowed"]
    states = detail["sop_run"]["node_states"]
    assert [
        states[key]["deliverable_version"]
        for key in ("need", "expert", "verify", "review", "finish")
    ] == [0, 1, 1, 2, 3]
    assert [v["content_md"] for v in detail["deliverable_versions"]] == [
        f"专家交付第{i}版" for i in (3, 2, 1)
    ]
    assert (await api.request("POST", f"{task}/sop/signoff"))["status"] == "signed_off"
    final = await api.request("GET", task)
    assert (
        final["group"]["pipeline_stage"] == "approved"
        and final["deliverable_versions"][0]["human_status"] == "approved"
    )


async def test_sop_agent_runs_from_publish_and_retry_uses_same_path(
    api: Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = []

    async def model(db: Any, messages: list[Data], **kwargs: Any) -> LLMCallResult:
        calls.append(str(messages))
        if len(calls) == 1:
            return LLMCallResult(None, False, "error", "模型暂不可用")
        return LLMCallResult("已复验", True, "live")

    monkeypatch.setattr(pipeline, "call_llm_chat_async", model)
    template = await api.publish(_repair_graph())
    created = await api.request(
        "POST", "/tasks", {"name": "复核", "sop_template_id": template["sop_id"]}
    )
    path = f"/tasks/{created['group_id']}"
    assert created["async_running"] and created["pipeline_stage"] == "executing"
    assert created["sop_run"]["node_states"]["author"]["status"] == "running"
    await drain_background_tasks()
    failed = await api.request("GET", path)
    assert (
        len(calls) == 1 and failed["sop_run"]["node_states"]["author"]["summary"] == "模型暂不可用"
    )
    assert failed["sop_run"]["receipts_by_node"]["gate"] == []
    await api.request("POST", f"{path}/sop/nodes/author/rerun", {})
    await drain_background_tasks()
    ready = await api.request("GET", path)
    assert len(calls) == 2 and ready["sop_run"]["active_node_id"] == "sign"
    assert ready["sop_run"]["signoff_node_id"] == "sign"
    assert ready["sop_run"]["receipts_by_node"]["gate"][0]["exit_code"] == 0
    assert ready["sop_run"]["signoff_gate"]["allowed"]
    assert ready["group_messages"][-1]["handoff_version"] == 1
    await api.request("POST", f"/groups/{created['group_id']}/ask", {"text": "交付内容是什么？"})
    await drain_background_tasks()
    after = await api.request("GET", path)
    assert len(calls) == 3 and "作者" in calls[-1]
    assert after["sop_run"] == ready["sop_run"]


async def test_sop_direct_signoff_needs_explicit_risk_confirmation(api: Api) -> None:
    template = await api.publish(_chain({"id": "sign", "kind": "human"}))
    gid = await api.task(template, goal="上线新版本")
    path = f"/tasks/{gid}/sop/signoff"
    for url in (path, f"/groups/{gid}/deliverables/1/approve"):
        denied = await api.request("POST", url, status=400)
        assert "高风险" in denied["error"]["message"]
    approved = await api.request("POST", path + "?confirmed_high_risk=true")
    assert approved["status"] == "signed_off"


async def test_human_output_drives_both_review_branches_and_replaces_old_input(
    api: Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    prompts: list[str] = []

    async def model(db: Any, messages: list[Data], **kwargs: Any) -> LLMCallResult:
        prompts.append(str(messages))
        return LLMCallResult(f"分支结果{len(prompts)}", True, "live")

    monkeypatch.setattr(pipeline, "call_llm_chat_async", model)
    graph = _chain(
        {"id": "need", "kind": "human", "name": "需求产出"},
        {"id": "confirm", "kind": "human", "name": "开发者确认"},
        {"id": "first", "kind": "agent", "name": "专家执行"},
        {"id": "verify", "kind": "human", "name": "需求产出者检验"},
        {"id": "finish", "kind": "agent", "name": "最终处理"},
    )
    graph["nodes"].append({"id": "second", "kind": "agent", "name": "另一位专家"})
    graph["edges"].extend(
        [
            {"id": "fork", "from": "confirm", "to": "second"},
            {"id": "join", "from": "second", "to": "verify"},
        ]
    )
    template = await api.publish(graph)
    task = await api.request(
        "POST", "/tasks", {"name": "人工产出", "sop_template_id": template["sop_id"]}
    )
    path = f"/tasks/{task['group_id']}/sop"
    submit = f"{path}/nodes/need/decision"
    approve = {"decision": "通过"}
    for body in (approve, {**approve, "note": " \n\t　"}):
        await api.request("POST", submit, body, status=400)
    pending = await api.request("GET", path)
    assert pending == task["sop_run"]
    assert pending["node_states"]["need"]["requires_output"]
    assert not pending["node_states"]["confirm"].get("requires_output")
    original = "导出订单明细\n保留表头及中文字段。"
    confirm = await api.request("POST", submit, {**approve, "note": f"  {original}  "})
    assert confirm["active_node_id"] == "confirm" and not prompts
    assert confirm["node_states"]["confirm"]["input_node_ids"] == ["need"]
    assert confirm["receipts_by_node"]["need"][0]["artifact_content"] == original
    await api.request("POST", f"{path}/nodes/confirm/decision", approve)
    await drain_background_tasks()
    review = await api.request("GET", path)
    assert review["active_node_id"] == "verify" and len(prompts) == 2
    assert "分支结果1" not in prompts[1]
    assert all("导出订单明细" in p and "保留表头及中文字段" in p for p in prompts)
    assert review["node_states"]["verify"]["input_node_ids"] == ["first", "second"]
    await api.request("POST", f"{path}/nodes/verify/decision", approve)
    await drain_background_tasks()
    assert len(prompts) == 3 and all(f"分支结果{i}" in prompts[2] for i in (1, 2))
    rerun = await api.request("POST", f"{path}/nodes/need/rerun", {})
    assert not rerun["node_states"]["verify"].get("input_node_ids")
    assert not rerun["node_states"]["need"].get("last_receipt_id")
    revised = await api.request("POST", submit, {**approve, "note": "只导出本月订单"})
    assert [r["artifact_content"] for r in revised["receipts_by_node"]["need"]] == [
        original,
        "只导出本月订单",
    ]
    assert revised["active_node_id"] == "confirm" and len(prompts) == 3
    await api.request("POST", f"{path}/nodes/confirm/decision", approve)
    await drain_background_tasks()
    assert len(prompts) == 5
    for prompt in prompts[3:]:
        assert "只导出本月订单" in prompt
        assert "导出订单明细" not in prompt and "分支结果" not in prompt
