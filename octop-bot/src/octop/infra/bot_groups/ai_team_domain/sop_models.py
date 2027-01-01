"""SOP canvas schema, structural checks and stock graphs."""

from __future__ import annotations

from collections.abc import Callable
from graphlib import CycleError, TopologicalSorter
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, JsonValue, ValidationError

from .common import AiTeamInputError
from .sop_checks import REGISTERED_CHECKS

SubflowResolver = Callable[[str, str], dict[str, Any] | None]


class SopNode(BaseModel):
    model_config = ConfigDict(strict=True, allow_inf_nan=False)

    id: str
    name: str = ""
    short_name: str = ""
    kind: Literal["agent", "check", "human", "preview", "sub"]
    role: str = ""
    agent_id: str = ""
    executor: str = ""
    rule: str = ""
    check_id: str = ""
    check_params: dict[str, JsonValue] = Field(default_factory=dict)
    decision_options: list[str] = Field(default_factory=list)
    sub_sop_id: str = ""
    sub_sop_version_id: str = ""
    preview_format: Literal["html", "markdown", "json"] = "html"
    x: int | float = 60
    y: int | float = 110


class SopEdge(BaseModel):
    model_config = ConfigDict(strict=True, serialize_by_alias=True)

    id: str
    source: str = Field(alias="from")
    to: str
    type: Literal["normal", "rework", "cond"] = "normal"
    label: str = ""
    condition: dict[str, JsonValue] | None = None
    max_traversals: int = 3


class SopGraph(BaseModel):
    model_config = ConfigDict(strict=True)

    schema_version: int = 1
    nodes: list[SopNode] = Field(default_factory=list)
    edges: list[SopEdge] = Field(default_factory=list)


def normalize_sop_graph(graph: object) -> dict[str, Any]:
    """Keep only graph fields, leaving incomplete topologies editable in drafts."""
    try:
        model = SopGraph.model_validate(graph)
    except ValidationError as exc:
        path = ".".join(map(str, exc.errors()[0]["loc"]))
        raise AiTeamInputError(f"画布字段格式错误：{path or 'graph'}") from exc
    result = model.model_dump(by_alias=True)
    for index, node in enumerate(result["nodes"]):
        node["name"] = node["name"] or node["id"]
        node["short_name"] = node["short_name"] or node["name"]
        if "x" not in model.nodes[index].model_fields_set:
            node["x"] = 48 + index * 328
    for edge in result["edges"]:
        condition = edge["condition"]
        if condition == {"op": "always", "value": ""}:
            condition.pop("value")
        if condition and condition.get("op") == "field_contains":
            condition.setdefault("field", "summary")
    return result


def _valid_condition(condition: object) -> bool:
    if not isinstance(condition, dict):
        return False
    op, value = condition.get("op"), condition.get("value")
    if op == "always":
        return condition.keys() == {"op"}
    if op == "field_contains":
        field = condition.get("field")
        return (
            condition.keys() == {"op", "field", "value"}
            and isinstance(field, str)
            and bool(field.strip())
            and isinstance(value, str)
            and bool(value)
        )
    if condition.keys() != {"op", "value"}:
        return False
    return (
        (op == "exit_code_eq" and type(value) is int)
        or (op == "all_checks_passed" and type(value) is bool)
        or (op == "decision_eq" and isinstance(value, str) and bool(value.strip()))
    )


def evaluate_condition(condition: dict[str, Any] | None, context: dict[str, Any]) -> bool:
    """Evaluate a validated operator against flat receipt/decision data only."""
    if not condition or not _valid_condition(condition):
        return False
    op, value = condition["op"], condition.get("value")
    if op == "always":
        return True
    if op == "exit_code_eq":
        return type(context.get("exit_code")) is int and context["exit_code"] == value
    if op == "decision_eq":
        return bool(context.get("decision") == value)
    if op == "field_contains":
        text = context.get(condition["field"])
        return isinstance(text, str) and isinstance(value, str) and value in text
    checks = context.get("checks")
    if isinstance(checks, list) and checks:
        passed = all(
            isinstance(item, dict) and item.get("pass", item.get("passed")) is True
            for item in checks
        )
        return passed is value
    return context.get("passed") is value


def _valid_id(value: str) -> bool:
    # Nested run paths join components using "::".
    return bool(value) and value == value.strip().strip(":") and "::" not in value


def _has_test_paths(params: dict[str, Any]) -> bool:
    paths = params.get("paths", params.get("test_paths"))
    if isinstance(paths, str):
        return bool(paths.strip())
    return (
        isinstance(paths, list)
        and bool(paths)
        and all(isinstance(path, str) and path.strip() for path in paths)
    )


def upstream_ids(parents: dict[str, set[str]], target: str) -> set[str]:
    visited: set[str] = set()
    pending = [target]
    while pending:
        for source in parents[pending.pop()] - visited:
            visited.add(source)
            pending.append(source)
    return visited


def validate_sop_graph(
    graph: object,
    *,
    subflow_resolver: SubflowResolver | None = None,
    root_sop_id: str | None = None,
) -> dict[str, Any]:
    errors: list[dict[str, Any]] = []

    def error(
        code: str, message: str, node_id: str | None = None, edge_id: str | None = None
    ) -> None:
        errors.append({"code": code, "message": message, "node_id": node_id, "edge_id": edge_id})

    def visit(raw: object, ancestors: tuple[str, ...], depth: int) -> None:
        try:
            data = normalize_sop_graph(raw)
        except AiTeamInputError as exc:
            error("invalid_graph", exc.message)
            return
        if data["schema_version"] != 1:
            error("schema_version", "画布版本不受支持")
        if not data["nodes"]:
            error("empty_graph", "画布至少需要一个节点")
        parents: dict[str, set[str]] = {}
        for node in data["nodes"]:
            key = node["id"]
            if not _valid_id(key):
                error("invalid_node_id", "节点编号无效", key)
            if key in parents:
                error("duplicate_node_id", "节点编号重复", key)
            parents[key] = set()
            if node["kind"] == "check" and node["check_id"] not in REGISTERED_CHECKS:
                error("unknown_check", "请选择已注册的检查程序", key)
            if (
                node["kind"] == "check"
                and node["check_id"] == "pytest_subset_gate"
                and not _has_test_paths(node["check_params"])
            ):
                error("missing_test_paths", "请指定测试路径", key)
            if node["kind"] != "sub":
                continue
            sid = node["sub_sop_id"]
            if sid in ancestors:
                error("subflow_cycle", "子流程不能直接或间接引用自身", key)
            elif depth >= 3:
                error("subflow_depth", "子流程最多嵌套三层", key)
            elif not sid or not subflow_resolver:
                error("subflow_missing", "请选择已发布的子流程", key)
            else:
                child = subflow_resolver(sid, node["sub_sop_version_id"])
                if child is None:
                    error("subflow_missing", "找不到已发布的子流程版本", key)
                else:
                    visit(child, (*ancestors, sid), depth + 1)

        seen: set[str] = set()
        reworks = []
        for edge in data["edges"]:
            eid, start, end = edge["id"], edge["from"], edge["to"]
            if not _valid_id(eid):
                error("invalid_edge_id", "连线编号无效", edge_id=eid)
            if eid in seen:
                error("duplicate_edge_id", "连线编号重复", edge_id=eid)
            seen.add(eid)
            if not 1 <= edge["max_traversals"] <= 10:
                error("max_traversals", "最大打回次数必须为 1 到 10", edge_id=eid)
            if (edge["type"] == "cond" or edge["condition"] is not None) and not _valid_condition(
                edge["condition"]
            ):
                error("invalid_condition", "请填写有效的结构化路由条件", edge_id=eid)
            if start not in parents or end not in parents:
                error("missing_endpoint", "连线端点不存在", edge_id=eid)
            elif edge["type"] == "rework":
                reworks.append(edge)
            else:
                parents[end].add(start)
        try:
            TopologicalSorter(parents).prepare()
        except CycleError as exc:
            error("cycle", "正常连线和条件连线不能形成环路", exc.args[1][0])
        for edge in reworks:
            if edge["from"] == edge["to"]:
                error("rework_self_loop", "不能打回当前节点", edge_id=edge["id"])
            elif edge["to"] not in upstream_ids(parents, edge["from"]):
                error("rework_not_upstream", "只能打回上游节点", edge_id=edge["id"])

    visit(graph, (root_sop_id,) if root_sop_id else (), 0)
    return {"valid": not errors, "errors": errors, "warnings": []}


def _stock_graph(
    expert: str, role: str, rule: str, check: str, check_id: str, *, preview: bool = False
) -> dict[str, Any]:
    nodes: list[dict[str, Any]] = [
        {
            "id": "n1",
            "kind": "agent",
            "name": expert,
            "role": role,
            "agent_id": "ai-executor",
            "executor": "隔离工作区",
            "rule": rule,
        },
        {
            "id": "n2",
            "kind": "check",
            "name": check,
            "role": "自动检查",
            "check_id": check_id,
            "check_params": {"required_keywords": ["回归"]}
            if check_id == "python_script_gate"
            else {},
        },
    ]
    if preview:
        nodes.append({"id": "n3", "kind": "preview", "name": "合同预览", "role": "预览构建"})
    nodes.append(
        {"id": f"n{len(nodes) + 1}", "kind": "human", "name": "人工签收", "role": "验收人"}
    )
    edges = [
        {"id": f"e{i}", "from": f"n{i}", "to": node["id"], "label": "通过流转"}
        for i, node in enumerate(nodes[1:], 1)
    ]
    edges.append(
        {"id": "back", "from": "n2", "to": "n1", "type": "rework", "label": "检查失败打回"}
    )
    return normalize_sop_graph({"nodes": nodes, "edges": edges})


def default_sop_templates() -> list[dict[str, Any]]:
    return [
        {
            "name": "研发缺陷修复与自动回归",
            "description": "专家提交修复说明与回归结果，脚本校验后交验收人签收。",
            "graph": _stock_graph(
                "专家修复实现",
                "工程专家",
                "修复缺陷并说明回归结果",
                "回归记录校验",
                "python_script_gate",
            ),
        },
        {
            "name": "月度明细程序对账校验",
            "description": "核对月度明细的编号、行数与金额，异常打回财务专家。",
            "graph": _stock_graph(
                "整理月度明细",
                "财务专家",
                "提交含 id 与 amount 列的明细",
                "明细对账",
                "data_reconcile",
            ),
        },
        {
            "name": "合同条款复核与预览签收",
            "description": "复核条款并检查交付质量，生成合同预览后签收。",
            "graph": _stock_graph(
                "复核合同条款",
                "法务专家",
                "提交含标题与完整条款的合同",
                "合同校验",
                "deliverable_quality",
                preview=True,
            ),
        },
    ]


def refresh_sop_states(graph: dict[str, Any], states: dict[str, Any], reset: str = "") -> None:
    """Activate a join only once every incoming branch is resolved."""
    nodes = {n["id"]: n for n in graph["nodes"]}
    incoming: dict[str, list[dict[str, Any]]] = {key: [] for key in nodes}
    for edge in graph["edges"]:
        if edge["type"] != "rework":
            incoming[edge["to"]].append(edge)
    parents = {key: {e["from"] for e in edges} for key, edges in incoming.items()}
    invalidated = {reset} if reset else set()
    for key in TopologicalSorter(parents).static_order():
        node = nodes[key]
        if parents[key] & invalidated:
            invalidated.add(key)
        old = states.get(key, {})
        if key not in invalidated and (
            old.get("status") in ("done", "failed", "overridden", "running")
            or old.get("sub_decisions")
        ):
            continue
        status = "waiting"
        if parents[key]:
            if any(
                states[p]["status"] in ("waiting", "todo", "running")
                or (states[p]["status"] == "failed" and not states[p].get("edges"))
                for p in parents[key]
            ):
                status = "todo"
            elif not any(e["id"] in states[e["from"]].get("edges", []) for e in incoming[key]):
                status = "skipped"
        states[key] = {
            "node_id": key,
            "status": status,
            "attempt": old.get("attempt", 0),
            "receipt_versions": old.get("receipt_versions", {}),
            "role": old.get("role", node["role"]),
            "agent_id": old.get("agent_id", node["agent_id"]),
        }


def route_sop_result(
    graph: dict[str, Any], state: dict[str, Any], result: dict[str, Any]
) -> list[dict[str, Any]]:
    edges = [e for e in graph["edges"] if e["from"] == state["node_id"] and e["type"] != "rework"]
    matches = [
        e for e in edges if e["type"] == "cond" and evaluate_condition(e["condition"], result)
    ]
    selected = [e for e in matches if e["condition"]["op"] != "always"] or matches
    if not selected and state["status"] != "failed":
        selected = [e for e in edges if e["type"] == "normal"]
    state["edges"] = [e["id"] for e in selected]
    state["unrouted"] = bool(edges and not selected and state["status"] != "failed")
    return selected


def sop_signoff_node(graph: dict[str, Any], states: dict[str, Any] | None = None) -> str:
    sources = {e["from"] for e in graph["edges"] if e["type"] != "rework"}
    return next(
        (
            n["id"]
            for n in reversed(graph["nodes"])
            if n["kind"] == "human"
            and not n["decision_options"]
            and n["id"] not in sources
            and (states is None or states[n["id"]]["status"] != "skipped")
        ),
        "",
    )


def sop_gate(graph: dict[str, Any], states: dict[str, Any], version: int) -> dict[str, Any]:
    final = sop_signoff_node(graph, states)
    routed = [e for e in graph["edges"] if e["id"] in states[e["from"]].get("edges", ())]
    inputs = {e["from"] for e in routed if e["to"] != final}
    # Direct expert contributions form one batch only while their current receipts
    # cover consecutive versions ending at the latest draft. An outside edit breaks it.
    contributors = {e["from"] for e in routed if e["to"] == final}
    drafts = {
        states[n["id"]].get("deliverable_version"): n["id"]
        for n in graph["nodes"]
        if n["kind"] == "agent" and n["id"] in contributors and states[n["id"]]["status"] == "done"
    }
    current = version
    while current in drafts:
        inputs.add(drafts[current])
        current -= 1
    stale = {
        n["id"]
        for n in graph["nodes"]
        if states[n["id"]].get("deliverable_version", version) != version
        and not (n["kind"] in ("agent", "human") and n["id"] in inputs)
    }
    blocking = [
        n["id"]
        for n in graph["nodes"]
        if (state := states[n["id"]]).get("unrouted")
        or n["id"] in stale
        or (
            state["status"] not in ("done", "overridden", "skipped")
            and not (n["id"] == final and state["status"] == "waiting")
        )
    ]
    reason = ""
    if blocking:
        names = [n["name"] for n in graph["nodes"] if n["id"] in blocking]
        reason = (
            "交付物已换版，需重新执行相关节点："
            if stale
            else "以下节点未通过或尚未完成，暂不能签收："
        ) + "、".join(names)
    return {"allowed": not blocking, "reason": reason, "blocking_node_ids": blocking}


def sop_node_summary(graph: dict[str, Any], states: dict[str, Any]) -> list[dict[str, Any]]:
    return [
        {
            "id": n["id"],
            "name": n["name"],
            "short_name": n["short_name"],
            "kind": n["kind"],
            "status": states[n["id"]]["status"],
            "exit_code": states[n["id"]].get("exit_code"),
        }
        for n in graph["nodes"]
    ]


def sop_progress(graph: dict[str, Any], states: dict[str, Any]) -> tuple[str, str]:
    for key, state in states.items():
        if state["status"] == "running":
            return "running", key
    for key, state in states.items():
        if state["status"] == "failed" or state.get("unrouted"):
            return "blocked", key
    final = sop_signoff_node(graph, states)
    for node in graph["nodes"]:
        key = node["id"]
        if key != final and states[key]["status"] == "waiting":
            manual = node["kind"] == "human" or states[key].get("sub_decisions")
            return ("awaiting_human" if manual else "running"), key
    return "awaiting_human", final if final and states[final]["status"] == "waiting" else ""


def sop_recheck_path(graph: dict[str, Any], target: str) -> set[str]:
    parents: dict[str, set[str]] = {n["id"]: set() for n in graph["nodes"]}
    for edge in graph["edges"]:
        if edge["type"] != "rework":
            parents[edge["to"]].add(edge["from"])
    return upstream_ids(parents, target) | {target}


class SopFlow:
    """Single graph execution state, also used for each nested graph."""

    def __init__(
        self, graph: dict[str, Any], states: dict[str, Any] | None = None, prefix: str = ""
    ):
        self.graph, self.prefix = graph, prefix
        self.nodes: dict[str, dict[str, Any]] = {n["id"]: n for n in graph["nodes"]}
        self.states = states if states is not None else {}
        if not self.states:
            refresh_sop_states(graph, self.states)

    def node(self, key: str) -> dict[str, Any]:
        if key not in self.nodes:
            raise AiTeamInputError("找不到该 SOP 节点")
        return self.nodes[key]

    def require_waiting(self, key: str) -> dict[str, Any]:
        node = self.node(key)
        if self.states[key]["status"] != "waiting":
            raise AiTeamInputError("该节点尚未就绪或已执行，请检查上游节点")
        return node

    def reset(self, key: str) -> None:
        self.node(key)
        if self.states[key]["status"] in ("todo", "skipped"):
            raise AiTeamInputError("不能重跑尚未到达的节点")
        refresh_sop_states(self.graph, self.states, key)

    def prepare_repeat(self, key: str, version: int) -> bool:
        node = self.node(key)
        state = self.states[key]
        if (
            state["status"] in ("done", "overridden")
            and node["kind"] in ("check", "preview")
            and state.get("deliverable_version", version) != version
        ):
            # Preserve edges so advance() invalidates downstream work only on a route change.
            retained = ("node_id", "attempt", "role", "agent_id", "receipt_versions", "edges")
            self.states[key] = {k: state[k] for k in retained if k in state}
            self.states[key]["status"] = "waiting"
        elif state["status"] == "done" or (
            state.get("sub_decisions") and state["deliverable_version"] != version
        ):
            self.reset(key)
        else:
            return False
        return True

    def next_automatic(self, path: set[str] | None = None) -> str | None:
        for key, state in self.states.items():
            if (
                (path is None or key in path)
                and state["status"] == "waiting"
                and (
                    self.prefix
                    or (self.nodes[key]["kind"] != "human" and not state.get("sub_decisions"))
                )
            ):
                return str(key)
        return None

    def requires_output(self, key: str) -> bool:
        node = self.node(key)
        if node["kind"] != "human" or node["decision_options"]:
            return False
        forward = [edge for edge in self.graph["edges"] if edge["type"] != "rework"]
        return any(e["from"] == key for e in forward) and not any(e["to"] == key for e in forward)

    def input_node_ids(self, key: str) -> list[str]:
        # Follow only traversed edges. An unrelated parallel branch has its own output.
        sources = (
            self.prefix + e["from"]
            for e in self.graph["edges"]
            if e["to"] == key and e["id"] in self.states[e["from"]].get("edges", ())
        )
        return list(dict.fromkeys(sources))

    def input_content(self, key: str, outputs: dict[str, str], default: str) -> str:
        texts = dict.fromkeys(outputs[s] for s in self.input_node_ids(key) if outputs.get(s))
        return "\n\n".join(texts) if texts else default

    def advance(self, key: str, result: dict[str, Any]) -> list[dict[str, Any]]:
        state = self.states[key]
        previous = state.get("edges")
        selected = route_sop_result(self.graph, state, result)
        if previous is not None and previous != state["edges"]:
            refresh_sop_states(self.graph, self.states, reset=key)
            self.states[key] = state
        refresh_sop_states(self.graph, self.states)
        return selected

    def terminal_content(self, outputs: dict[str, str], default: str) -> str:
        texts = dict.fromkeys(
            outputs[self.prefix + key]
            for key, state in self.states.items()
            if state["status"] == "done" and not state.get("edges")
        )
        return "\n\n".join(texts) if texts else default

    def rework_edge(
        self, key: str, counts: dict[str, int], *, edge_id: str | None = None
    ) -> dict[str, Any]:
        self.node(key)
        if self.states[key]["status"] != "failed":
            raise AiTeamInputError("仅失败节点可以打回")
        candidates = [
            e
            for e in self.graph["edges"]
            if e["type"] == "rework"
            and e["from"] == key
            and (edge_id is None or e["id"] == edge_id)
        ]
        if not candidates:
            raise AiTeamInputError("该节点未配置指定的打回连线")
        for edge in candidates:
            if counts.get(edge["id"], 0) < edge["max_traversals"]:
                return dict(edge)
        raise AiTeamInputError("该连线已达到最大打回次数")

    def decision(self, key: str, decision: str) -> dict[str, Any]:
        node = self.require_waiting(key)
        options = node["decision_options"]
        if node["kind"] != "human" or not decision.strip() or (options and decision not in options):
            raise AiTeamInputError("请输入有效的人工决策")
        self.states[key]["decision"] = decision
        return {"passed": True, "summary": decision, "decision": decision}
