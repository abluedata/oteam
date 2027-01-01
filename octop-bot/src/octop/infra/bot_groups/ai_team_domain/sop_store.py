"""Team-scoped SOP drafts, immutable publications and task snapshots."""

from __future__ import annotations

import hashlib
import json
import time
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.ulid import new_ulid

from .common import AiTeamInputError, assert_legacy_task
from .isolation import parse_pipeline_roles
from .sop_models import (
    SopFlow,
    default_sop_templates,
    normalize_sop_graph,
    sop_gate,
    sop_node_summary,
    sop_signoff_node,
    validate_sop_graph,
)

type Record = dict[str, Any]


def sop_conflict(message: str) -> OctopError:
    return OctopError(ErrorCode.CONFLICT, message)


def _scope(conn: Any, user: int, team: str | None) -> str:
    row = conn.execute(
        """SELECT g.user_group_id FROM user_group g
           JOIN user_group_member m ON m.user_group_id = g.user_group_id
           WHERE g.enabled = 1 AND m.user_id = ? AND (? = '' OR g.user_group_id = ?)
           ORDER BY g.name, g.user_group_id LIMIT 1""",
        (user, team or "", team or ""),
    ).fetchone()
    if row:
        return str(row["user_group_id"])
    if team:
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    return f"user:{user}"


def require_sop_task(
    conn: Any, caller_user_id: int, group_id: str, team_id: str | None = None
) -> Record:
    row = conn.execute(
        "SELECT * FROM bot_groups WHERE group_id = ? AND group_kind = 'task'", (group_id,)
    ).fetchone()
    assert_legacy_task(conn, row, caller_user_id)
    task = dict(row)
    team = task["user_group_id"]
    if team:
        if team_id and team_id != team:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        _scope(conn, caller_user_id, team)
    else:
        owner = task["creator_user_id"] or task["user_id"]
        if caller_user_id not in (owner, task["approver_user_id"]):
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        if team_id:
            # The active workspace can change without moving a personal task into that team.
            _scope(conn, caller_user_id, team_id)
        task["user_group_id"] = f"user:{owner}"
    return task


def assert_sop_task_unchanged(before: Record, locked: Record) -> None:
    if locked["archived_at"] is not None:
        raise sop_conflict("任务已归档，请先恢复后重试")
    for key in (
        "user_id",
        "creator_user_id",
        "approver_user_id",
        "user_group_id",
        "current_version",
        "code_source_id",
        "code_branch",
        "code_subdirectory",
    ):
        if before[key] != locked[key]:
            raise sop_conflict("任务已更新，请刷新后重试")


def _version(row: Any) -> Record:
    data = dict(row)
    del data["id"]
    data["graph"] = json.loads(data.pop("graph_json"))
    return data


def resolve_sop_version(
    conn: Any, user_group_id: str, sop_id: str, version_id: str | None = None
) -> Record:
    row = conn.execute(
        """SELECT v.*, s.name, s.enabled FROM team_sops s
           JOIN team_sop_versions v ON v.sop_id = s.sop_id
             AND v.version_id = COALESCE(?, s.published_version_id)
           WHERE s.user_group_id = ? AND s.sop_id = ?""",
        (version_id or None, user_group_id, sop_id),
    ).fetchone()
    if not row:
        raise AiTeamInputError("当前团队没有该 SOP 的已发布版本")
    return {**_version(row), "enabled": bool(row["enabled"])}


_TEMPLATES = """SELECT s.*, v.graph_json AS published_json
   FROM team_sops s LEFT JOIN team_sop_versions v ON v.version_id = s.published_version_id
   WHERE s.user_group_id = ?"""


def _template(row: Any) -> Record:
    if not row:
        raise OctopError.localized(ErrorCode.NOT_FOUND)
    data = dict(row)
    del data["id"]
    data["enabled"] = bool(data["enabled"])
    data["draft"] = json.loads(data.pop("draft_json"))
    data["published_graph"] = json.loads(data.pop("published_json") or "null")
    return data


def _get(conn: Any, team: str, sop_id: str, *, history: bool = False) -> Record:
    item = _template(conn.execute(_TEMPLATES + " AND s.sop_id = ?", (team, sop_id)).fetchone())
    if history:
        versions = conn.execute(
            "SELECT * FROM team_sop_versions WHERE sop_id = ? ORDER BY version DESC", (sop_id,)
        ).fetchall()
        item["versions"] = [_version(v) for v in versions]
    return item


def get_sop_template(
    db: DatabasePool, caller_user_id: int, sop_id: str, *, team_id: str | None = None
) -> Record:
    with db.connect() as conn:
        return _get(conn, _scope(conn, caller_user_id, team_id), sop_id, history=True)


def _validate(
    conn: Any, team: str, graph: Record, root: str | None, *, freeze: bool = False
) -> Record:
    resolved: dict[tuple[str, str], Record] = {}

    def resolve(sub_id: str, version_id: str) -> Record | None:
        key = (sub_id, version_id)
        if key not in resolved:
            try:
                resolved[key] = resolve_sop_version(conn, team, *key)
            except AiTeamInputError:
                return None
        return dict(resolved[key]["graph"])

    result = validate_sop_graph(graph, subflow_resolver=resolve, root_sop_id=root)
    if freeze:
        if not result["valid"]:
            raise AiTeamInputError(result["errors"][0]["message"])
        for node in graph["nodes"]:
            if node["kind"] == "sub":
                key = (node["sub_sop_id"], node["sub_sop_version_id"])
                node["sub_sop_version_id"] = resolved[key]["version_id"]
    return result


def validate_sop_template(
    db: DatabasePool,
    caller_user_id: int,
    graph: Record,
    *,
    sop_id: str | None = None,
    team_id: str | None = None,
) -> Record:
    with db.connect() as conn:
        return _validate(conn, _scope(conn, caller_user_id, team_id), graph, sop_id)


def _dump(graph: Record) -> str:
    return json.dumps(graph, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _publish(
    conn: Any, user: int, team: str, sop_id: str, *, expected_draft_revision: int | None = None
) -> None:
    item = _get(conn, team, sop_id)
    if expected_draft_revision is not None and expected_draft_revision != item["draft_revision"]:
        raise sop_conflict("SOP 已更新，请刷新后重新发布")
    graph = item["draft"]
    _validate(conn, team, graph, sop_id, freeze=True)
    blob = _dump(graph)
    version_id, version, now = new_ulid(), item["published_version"] + 1, int(time.time())
    updated = conn.execute(
        """UPDATE team_sops SET published_version = ?, published_version_id = ?, updated_at = ?
           WHERE sop_id = ? AND draft_revision = ? AND published_version = ?""",
        (version, version_id, now, sop_id, item["draft_revision"], item["published_version"]),
    )
    if not updated.rowcount:
        raise sop_conflict("SOP 已更新，请刷新后重新发布")
    conn.execute(
        """INSERT INTO team_sop_versions
           (version_id, sop_id, version, graph_json, graph_hash, published_by, published_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)""",
        (version_id, sop_id, version, blob, hashlib.sha256(blob.encode()).hexdigest(), user, now),
    )


def publish_sop_template(
    db: DatabasePool,
    caller_user_id: int,
    sop_id: str,
    *,
    team_id: str | None = None,
    expected_draft_revision: int | None = None,
) -> Record:
    with db.transaction() as conn:
        team = _scope(conn, caller_user_id, team_id)
        _publish(
            conn, caller_user_id, team, sop_id, expected_draft_revision=expected_draft_revision
        )
        return _get(conn, team, sop_id, history=True)


def _name(name: str) -> str:
    if not name.strip():
        raise AiTeamInputError("请填写 SOP 名称")
    return name.strip()


def _create(
    conn: Any,
    user: int,
    team: str,
    *,
    name: str,
    graph: Record,
    description: str = "",
    source_label: str,
    publish: bool,
    seed_id: str | None = None,
) -> str:
    sop_id, now = seed_id or new_ulid(), int(time.time())
    inserted = conn.execute(
        """INSERT INTO team_sops
           (sop_id, user_group_id, name, description, draft_json,
            source_label, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(sop_id) DO NOTHING""",
        (
            sop_id,
            team,
            _name(name),
            description,
            _dump(normalize_sop_graph(graph)),
            source_label,
            user,
            now,
            now,
        ),
    )
    if publish and inserted.rowcount:
        _publish(conn, user, team, sop_id)
    return sop_id


def list_sop_templates(
    db: DatabasePool,
    caller_user_id: int,
    *,
    team_id: str | None = None,
    include_disabled: bool = True,
) -> list[Record]:
    with db.transaction() as conn:
        team = _scope(conn, caller_user_id, team_id)
        if not conn.execute(
            "SELECT 1 FROM team_sops WHERE user_group_id = ? LIMIT 1", (team,)
        ).fetchone():
            for index, template in enumerate(default_sop_templates()):
                seed_id = hashlib.sha256(f"{team}:{index}".encode()).hexdigest()
                _create(
                    conn,
                    caller_user_id,
                    team,
                    source_label="团队预置",
                    publish=True,
                    seed_id=seed_id,
                    **template,
                )
        sql = _TEMPLATES + ("" if include_disabled else " AND s.enabled = 1")
        return [_template(r) for r in conn.execute(sql + " ORDER BY s.id", (team,)).fetchall()]


def create_sop_template(
    db: DatabasePool,
    caller_user_id: int,
    *,
    name: str,
    description: str = "",
    graph: Record,
    team_id: str | None = None,
    source_label: str = "画布新建",
    publish: bool = False,
) -> Record:
    with db.transaction() as conn:
        team = _scope(conn, caller_user_id, team_id)
        sop_id = _create(
            conn,
            caller_user_id,
            team,
            name=name,
            graph=graph,
            description=description,
            source_label=source_label,
            publish=publish,
        )
        return _get(conn, team, sop_id, history=True)


def update_sop_draft(
    db: DatabasePool,
    caller_user_id: int,
    sop_id: str,
    *,
    expected_revision: int,
    name: str | None = None,
    description: str | None = None,
    graph: Record | None = None,
    team_id: str | None = None,
) -> Record:
    with db.transaction() as conn:
        team = _scope(conn, caller_user_id, team_id)
        old = _get(conn, team, sop_id)
        if expected_revision != old["draft_revision"]:
            raise sop_conflict("SOP 草稿已更新，请刷新后重试")
        updated = conn.execute(
            """UPDATE team_sops SET name = ?, description = ?, draft_json = ?,
               updated_at = ?, draft_revision = draft_revision + 1
               WHERE sop_id = ? AND user_group_id = ? AND draft_revision = ?""",
            (
                _name(name) if name is not None else old["name"],
                description if description is not None else old["description"],
                _dump(normalize_sop_graph(graph) if graph is not None else old["draft"]),
                int(time.time()),
                sop_id,
                team,
                expected_revision,
            ),
        )
        if not updated.rowcount:
            raise sop_conflict("SOP 草稿已更新，请刷新后重试")
        return _get(conn, team, sop_id, history=True)


def set_sop_template_enabled(
    db: DatabasePool, caller_user_id: int, sop_id: str, *, enabled: bool, team_id: str | None = None
) -> Record:
    with db.transaction() as conn:
        team = _scope(conn, caller_user_id, team_id)
        conn.execute(
            "UPDATE team_sops SET enabled = ?, updated_at = ? WHERE user_group_id = ? AND sop_id = ?",
            (int(enabled), int(time.time()), team, sop_id),
        )
        return _get(conn, team, sop_id, history=True)


def delete_sop_template(
    db: DatabasePool, caller_user_id: int, sop_id: str, *, team_id: str | None = None
) -> Record:
    with db.transaction() as conn:
        team = _scope(conn, caller_user_id, team_id)
        deleted = conn.execute(
            "DELETE FROM team_sops WHERE user_group_id = ? AND sop_id = ?", (team, sop_id)
        )
        if not deleted.rowcount:
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        return {"deleted": True, "sop_id": sop_id}


def _pipeline_graph(task: Record) -> Record:
    nodes = [
        {"kind": "agent", "name": r["name"], "role": r["name"], "agent_id": r["agent_id"]}
        for r in parse_pipeline_roles(task)
    ]
    nodes.extend(
        [
            {"kind": "check", "name": "交付物质量检查", "check_id": "deliverable_quality"},
            {"kind": "human", "name": "验收签收"},
        ]
    )
    return {
        "schema_version": 1,
        "nodes": [dict(node, id=f"n{i}") for i, node in enumerate(nodes, 1)],
        "edges": [
            {"id": f"e{i}", "from": f"n{i}", "to": f"n{i + 1}"} for i in range(1, len(nodes))
        ],
    }


_REUSABLE_CHECK_PARAMS = frozenset(
    [
        "format",
        "min_length",
        "required_keywords",
        "forbidden_keywords",
        "required_fields",
        "expected_rows",
        "expected_total",
        "id_field",
        "amount_field",
        "field_ranges",
        "paths",
        "test_paths",
        "preview_format",
    ]
)


def capture_sop_from_task(
    db: DatabasePool,
    caller_user_id: int,
    group_id: str,
    *,
    name: str | None = None,
    team_id: str | None = None,
) -> Record:
    with db.transaction() as conn:
        task = require_sop_task(conn, caller_user_id, group_id, team_id)
        run = conn.execute(
            "SELECT graph_json, status FROM task_sop_runs WHERE group_id = ?", (group_id,)
        ).fetchone()
        if task["pipeline_stage"] != "approved" and not (run and run["status"] == "signed_off"):
            raise AiTeamInputError("仅已签收的任务可以沉淀为 SOP")
        if run:
            snapshot = json.loads(run["graph_json"])
            graph = {k: snapshot[k] for k in ("schema_version", "nodes", "edges")}
            for node in graph["nodes"]:
                node["check_params"] = {
                    k: v
                    for k, v in node.get("check_params", {}).items()
                    if k in _REUSABLE_CHECK_PARAMS
                }
        else:
            graph = _pipeline_graph(task)
        team = task["user_group_id"]
        sop_id = _create(
            conn,
            caller_user_id,
            team,
            name=name or "已签收任务流程",
            graph=graph,
            source_label="已签收任务沉淀",
            publish=False,
        )
        return _get(conn, team, sop_id, history=True)


_RUNS = """SELECT r.*, g.current_version AS deliverable_version,
           (SELECT COUNT(*) FROM sop_transitions t WHERE t.run_id = r.run_id) AS run_rev
           FROM task_sop_runs r
           JOIN bot_groups g ON g.group_id = r.group_id"""


def read_sop_run_row(conn: Any, group_id: str) -> Any:
    return conn.execute(_RUNS + " WHERE r.group_id=?", (group_id,)).fetchone()


def sop_run_record(row: Any, *, receipt_versions: dict[str, int] | None = None) -> Record:
    run = dict(row)
    run.pop("id", None)
    for field in ("graph", "node_states", "rework_counts"):
        run[field] = json.loads(run.pop(field + "_json"))
    run["graph"].pop("subflows", None)
    run["signoff_node_id"] = sop_signoff_node(run["graph"], run["node_states"])
    version = run["deliverable_version"]
    run["signoff_gate"] = sop_gate(run["graph"], run["node_states"], version)
    flow = SopFlow(run["graph"], run["node_states"])
    for key, node in flow.nodes.items():
        if node["kind"] == "human":
            flow.states[key].update(
                requires_output=flow.requires_output(key),
                input_node_ids=flow.input_node_ids(key),
            )
    for state in run["node_states"].values():
        versions = state.pop("receipt_versions", {})
        if receipt_versions is not None:
            receipt_versions.update(versions)
        if (
            state.get("deliverable_version", version) != version
            and state["node_id"] in run["signoff_gate"]["blocking_node_ids"]
            and run["status"] not in ("blocked", "signed_off")
        ):
            run.update(status="blocked", active_node_id=state["node_id"])
        if state.get("deliverable_version", version) != version or state["status"] != "waiting":
            state.pop("sub_decisions", None)
        for key in ("edges", "unrouted", "lease_request_id", "sub_states"):
            state.pop(key, None)
    return run


def read_sop_run(conn: Any, group_id: str, *, detail: bool = True) -> Record | None:
    row = read_sop_run_row(conn, group_id)
    if row is None:
        return None
    versions: dict[str, int] = {}
    run = sop_run_record(row, receipt_versions=versions if detail else None)
    if not detail:
        return run
    params = (run["run_id"],)
    receipts: dict[str, list[Record]] = {key: [] for key in run["node_states"]}
    for raw in conn.execute(
        "SELECT * FROM sop_node_receipts WHERE run_id=? ORDER BY id", params
    ).fetchall():
        record = dict(raw)
        record.pop("id")
        record["deliverable_version"] = versions.get(record["receipt_id"])
        record["passed"] = bool(record["passed"])
        record["command_argv"] = json.loads(record.pop("command_argv_json"))
        record["checks"] = json.loads(record.pop("checks_json"))
        receipts.setdefault(record["node_id"], []).append(record)
    run["receipts_by_node"] = receipts
    for key, query in (
        ("transitions", "SELECT * FROM sop_transitions WHERE run_id=? ORDER BY id"),
        (
            "artifacts",
            "SELECT artifact_id, run_id, group_id, node_id, receipt_id, kind, "
            "title, mime_type, sha256, size_bytes, created_at FROM sop_artifacts WHERE run_id=? ORDER BY id",
        ),
    ):
        run[key] = [dict(r) for r in conn.execute(query, params).fetchall()]
        for item in run[key]:
            item.pop("id", None)
    return run


def get_task_sop_summaries_batch(conn: Any, group_ids: list[str]) -> dict[str, Record]:
    output: dict[str, Record] = {}
    if not group_ids:
        return output
    placeholders = ",".join("?" for _ in group_ids)
    for row in conn.execute(
        _RUNS + f" WHERE r.group_id IN ({placeholders})", tuple(group_ids)
    ).fetchall():
        run = sop_run_record(row)
        blocked = run["status"] == "blocked"
        output[run["group_id"]] = {
            **{
                k: run[k]
                for k in ("run_id", "sop_id", "sop_name", "sop_version", "status", "active_node_id")
            },
            "has_rework": any(e["type"] == "rework" for e in run["graph"]["edges"]),
            "blocked": blocked,
            "blocking_reason": run["signoff_gate"]["reason"] if blocked else "",
            "nodes": sop_node_summary(run["graph"], run["node_states"]),
        }
    return output


def get_task_sop_run(
    db: DatabasePool, caller_user_id: int, group_id: str, *, team_id: str | None = None
) -> Record | None:
    with db.connect() as conn:
        require_sop_task(conn, caller_user_id, group_id, team_id)
        return read_sop_run(conn, group_id)


def get_sop_artifact(
    db: DatabasePool,
    caller_user_id: int,
    group_id: str,
    artifact_id: str,
    *,
    team_id: str | None = None,
) -> Record:
    with db.connect() as conn:
        require_sop_task(conn, caller_user_id, group_id, team_id)
        row = conn.execute(
            "SELECT * FROM sop_artifacts WHERE group_id=? AND artifact_id=?",
            (group_id, artifact_id),
        ).fetchone()
        if not row:
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        result = dict(row)
        del result["id"]
        return result


def freeze_sop_version(conn: Any, team: str, sop_id: str, version_id: str | None) -> Record:
    version = resolve_sop_version(conn, team, sop_id, version_id)
    if not version["enabled"]:
        raise AiTeamInputError("该 SOP 已停用")
    graph = version["graph"]
    children = {}
    for node in graph["nodes"]:
        if node["kind"] == "sub":
            child = freeze_sop_version(conn, team, node["sub_sop_id"], node["sub_sop_version_id"])
            children[node["id"]] = {"name": child["name"], "graph": child["graph"]}
    if children:
        graph["subflows"] = children
    return version
