"""Turn canvas editing instructions into reviewable, non-persisted graph edits."""

from __future__ import annotations

import re
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.utils.ulid import new_ulid

from .common import AiTeamInputError
from .sop_models import normalize_sop_graph, sop_recheck_path, sop_signoff_node
from .sop_store import get_sop_template, list_sop_templates, sop_conflict, validate_sop_template

Record = dict[str, Any]
_REWORK = re.compile(r"打回|退回|回退|返工|rework", re.I)
_INSERT = re.compile(r"添加|增加|新增|插入|加上?|补上?|add\b|insert\b", re.I)


def _placement(graph: Record, instruction: str) -> tuple[Record | None, bool, str]:
    """Find a named anchor, defaulting to just before the terminal sign-off."""
    nodes: list[Record] = graph["nodes"]
    final = sop_signoff_node(graph)
    anchor = next((node for node in nodes if node["id"] == final), None)
    before = anchor is not None
    if not anchor and nodes:
        sources = {e["from"] for e in graph["edges"] if e["type"] != "rework"}
        anchor = next((n for n in reversed(nodes) if n["id"] not in sources), nodes[-1])
    for node in reversed(nodes):
        aliases = [node["name"], node["short_name"], node["id"]]
        if node["id"] == final:
            aliases.extend(("签收", "验收"))
        aliases.extend(
            {"check": ["检查", "校验"], "agent": ["专家"], "preview": ["预览"]}.get(
                node["kind"], []
            )
        )
        names = "|".join(re.escape(name) for name in aliases if name)
        match = re.search(rf"(?:{names})(?:节点)?\s*之?(前|后)", instruction)
        if match:
            return node, match[1] == "前", instruction[: match.start()] + instruction[match.end() :]
    return anchor, before, instruction


def _new_nodes(text: str) -> list[Record]:
    """Recognize the canvas actions in the order requested, excluding rework targets."""
    if _REWORK.search(text) and not _INSERT.search(text):
        return []
    request = _REWORK.split(text, 1)[0].lower()
    proposals: list[tuple[int, Record]] = []

    def add(match: re.Match[str], kind: str, name: str, role: str, **fields: Any) -> None:
        proposals.append(
            (
                match.start(),
                {
                    "id": new_ulid(),
                    "kind": kind,
                    "name": name,
                    "role": role,
                    **fields,
                },
            )
        )

    for pattern, title, check_id in (
        (r"安全|漏洞|凭证|security", "安全审计", "security_audit_gate"),
        (r"对账|核账|reconcile", "明细对账", "data_reconcile"),
        (r"回归|python|脚本", "脚本校验", "python_script_gate"),
        (r"交付物质量|质量检查|quality", "交付物质量检查", "deliverable_quality"),
    ):
        if match := re.search(pattern, request):
            add(match, "check", title, "自动检查", check_id=check_id, executor=check_id)
    if not proposals and (match := re.search(r"检查|校验|check", request)):
        add(match, "check", "交付物质量检查", "自动检查", check_id="deliverable_quality")
    if match := re.search(r"预览|preview", request):
        fmt = "markdown" if "markdown" in request else "json" if "json" in request else "html"
        add(match, "preview", "预览构建", "预览构建", preview_format=fmt)
    if match := re.search(r"法务|财务|人工|卡点|审批|复核|拍板|签收|approval", request):
        role = match[0] if match[0] in ("法务", "财务") else "人工"
        add(match, "human", f"{role}复核", f"{role}审核人", decision_options=["确认通过"])
    if match := re.search(r"专家|agent", request):
        add(match, "agent", "专家执行", "工程专家", agent_id="ai-executor")
    return [node for _, node in sorted(proposals, key=lambda item: item[0])]


def _edge(start: str, end: str) -> Record:
    return {"id": new_ulid(), "from": start, "to": end, "type": "normal", "label": "通过流转"}


def _insert(graph: Record, anchor: Record | None, before: bool, additions: list[Record]) -> None:
    if not additions:
        return
    nodes, edges = graph["nodes"], graph["edges"]
    index = nodes.index(anchor) + int(not before) if anchor else 0
    x = max(40, anchor["x"] + (-260 * len(additions) if before else 260)) if anchor else 60
    y = anchor["y"] if anchor else 110
    for node in sorted(nodes, key=lambda n: n["y"]):
        if abs(node["y"] - y) < 158 and any(
            abs(node["x"] - (x + i * 260)) < 252 for i in range(len(additions))
        ):
            y = node["y"] + 190
    for i, node in enumerate(additions):
        node.update(x=x + i * 260, y=y)
    nodes[index:index] = additions
    first, last = additions[0]["id"], additions[-1]["id"]
    if anchor:
        key = anchor["id"]
        if before:
            for edge in edges:
                if edge["to"] == key and edge["type"] != "rework":
                    edge["to"] = first
            edges.append(_edge(last, key))
        else:
            outgoing = [e for e in edges if e["from"] == key and e["type"] != "rework"]
            if len(outgoing) > 1:
                raise AiTeamInputError("该节点有多条分支，请指定在哪个下游节点前插入")
            if outgoing:
                edges.append(_edge(last, outgoing[0]["to"]))
                # Keep branch conditions attached to the node producing the result.
                outgoing[0]["to"] = first
            else:
                edges.append(_edge(key, first))
    edges.extend(_edge(a["id"], b["id"]) for a, b in zip(additions, additions[1:], strict=False))


def _rework(graph: Record, additions: list[Record], text: str) -> None:
    nodes, edges = graph["nodes"], graph["edges"]
    by_id = {n["id"]: n for n in nodes}
    source = next((n for n in reversed(additions) if n["kind"] == "check"), None)
    if not source:
        source = next((n for n in reversed(nodes) if n["kind"] == "check"), None)
    if not source or any(e["from"] not in by_id or e["to"] not in by_id for e in edges):
        raise AiTeamInputError("请先补全检查节点与上下游连线")
    sid = source["id"]
    existing = next((e for e in edges if e["type"] == "rework" and e["from"] == sid), None)
    count = re.search(r"(\d+)\s*次", text)
    if existing:
        if count:
            existing["max_traversals"] = int(count[1])
        return
    upstream = sop_recheck_path(graph, sid) - {sid}
    target = next(
        (n for n in reversed(nodes) if n["id"] in upstream and n["kind"] == "agent"), None
    )
    if not target:
        raise AiTeamInputError("请先在检查节点上游添加修复专家")
    edges.append(
        {
            **_edge(sid, target["id"]),
            "type": "rework",
            "label": "检查失败打回",
            "max_traversals": int(count[1]) if count else 3,
        }
    )


def _operations(original: Record, preview: Record) -> list[Record]:
    operations = []
    names = {n["id"]: n["name"] for n in preview["nodes"]}
    old_ids = {n["id"] for n in original["nodes"]}
    for i, node in enumerate(preview["nodes"]):
        if node["id"] not in old_ids:
            operations.append(
                {
                    "op": "add_node",
                    "node_id": node["id"],
                    "node": node,
                    "index": i,
                    "detail": f"新增节点「{node['name']}」",
                }
            )
    old_edges = {edge["id"]: edge for edge in original["edges"]}
    for edge in preview["edges"]:
        previous = old_edges.get(edge["id"])
        if previous == edge:
            continue
        action = "调整" if previous else "新增"
        route = "打回线" if edge["type"] == "rework" else "连线"
        start, end = edge["from"], edge["to"]
        operations.append(
            {
                "op": "update_edge" if previous else "add_edge",
                "edge_id": edge["id"],
                "edge": edge,
                "detail": f"{action}{route}「{names.get(start, start)} → {names.get(end, end)}」",
            }
        )
    return operations


def suggest_sop_canvas_edit(
    db: DatabasePool,
    caller_user_id: int,
    sop_id: str,
    *,
    instruction: str,
    base_revision: int,
    team_id: str | None = None,
) -> Record:
    template = get_sop_template(db, caller_user_id, sop_id, team_id=team_id)
    if template["draft_revision"] != base_revision:
        raise sop_conflict("草稿已更新，请刷新后重新生成画布建议")
    original = template["draft"]
    graph = normalize_sop_graph(original)
    anchor, before, request = _placement(graph, instruction.strip())
    if "子流程" in request:
        matches = [
            item
            for item in list_sop_templates(db, caller_user_id, team_id=team_id)
            if item["sop_id"] in request or item["name"] in request
        ]
        if len(matches) != 1 or not matches[0]["published_version_id"]:
            raise AiTeamInputError("请指定一个已发布的子流程名称或编号")
        sub = matches[0]
        additions = [
            {
                "id": new_ulid(),
                "kind": "sub",
                "name": sub["name"],
                "sub_sop_id": sub["sop_id"],
                "sub_sop_version_id": sub["published_version_id"],
            }
        ]
    else:
        additions = _new_nodes(request)
    _insert(graph, anchor, before, additions)
    if _REWORK.search(request):
        _rework(graph, additions, request)
    elif not additions:
        raise AiTeamInputError("请描述要新增的节点或调整的打回线")
    preview = normalize_sop_graph(graph)
    operations = _operations(original, preview)
    return {
        "base_revision": base_revision,
        "summary": f"建议修改 {len(operations)} 处，保留原节点和位置"
        if operations
        else "当前画布已满足要求",
        "operations": operations,
        "preview_graph": preview,
        "validation": validate_sop_template(
            db, caller_user_id, preview, sop_id=sop_id, team_id=team_id
        ),
    }
