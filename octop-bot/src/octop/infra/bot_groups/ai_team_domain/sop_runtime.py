"""Task-scoped SOP snapshots, node execution, receipts and approval gates."""

from __future__ import annotations

import asyncio
import json
import time
from contextlib import nullcontext
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.organization.transaction import RunPool
from octop.infra.utils.ulid import new_ulid

from .approval import validate_task_approval
from .common import AiTeamInputError, _json_object, _task_row, batch_person_names
from .deliverable_store import save_sop_delivery
from .events import PipelineRunHandle, task_event_hub
from .pipeline_guards import EXEC_STAGES, ModelExecutionError, check_pipeline_lease
from .sop_checks import execute_registered_check, sop_input_content, task_check_directory
from .sop_expert import run_sop_expert
from .sop_models import SopFlow, sop_progress, sop_signoff_node
from .sop_store import (
    assert_sop_task_unchanged,
    freeze_sop_version,
    read_sop_run,
    read_sop_run_row,
    require_sop_task,
    sop_conflict,
)
from .sop_store import (
    get_sop_artifact as get_sop_artifact,
)
from .sop_store import (
    get_task_sop_run as get_task_sop_run,
)
from .sop_store import (
    get_task_sop_summaries_batch as get_task_sop_summaries_batch,
)
from .sop_subflow import sub_decision_input, sub_decision_prompt, sub_decisions, subflow_result
from .task_settings import resolve_task_assignees

type Data = dict[str, Any]


def _insert(conn: Any, table: str, fields: Data) -> None:
    columns = ",".join(fields)
    marks = ",".join("?" for _ in fields)
    sql = f"INSERT INTO {table} ({columns}) VALUES ({marks})"
    if table == "task_sop_runs":
        sql += " ON CONFLICT(group_id) DO NOTHING"
    if not conn.execute(sql, tuple(fields.values())).rowcount:
        raise sop_conflict("任务已绑定 SOP")


def _read(conn: Any, group_id: str) -> Data:
    run = read_sop_run(conn, group_id)
    if not run:
        raise AiTeamInputError("任务未绑定 SOP")
    return run


def init_task_sop_run(
    db: DatabasePool,
    *,
    group_id: str,
    sop_id: str,
    caller_user_id: int,
    team_id: str | None = None,
    sop_version_id: str | None = None,
    conn: Any = None,
) -> Data:
    with db.transaction() if conn is None else nullcontext(conn) as tx:
        task = require_sop_task(tx, caller_user_id, group_id, team_id)
        version = freeze_sop_version(tx, task["user_group_id"], sop_id, sop_version_id)
        graph = version["graph"]
        flow = SopFlow(graph)
        status, active = sop_progress(graph, flow.states)
        limits = [e["max_traversals"] for e in graph["edges"] if e["type"] == "rework"]
        base = {"run_id": new_ulid(), "group_id": group_id, "created_at": int(time.time())}
        _insert(
            tx,
            "task_sop_runs",
            {
                **base,
                "sop_id": sop_id,
                "sop_version_id": version["version_id"],
                "sop_name": version["name"],
                "sop_version": version["version"],
                "graph_json": json.dumps(graph),
                "node_states_json": json.dumps(flow.states),
                "active_node_id": active,
                "max_rework_cycles": max(limits, default=3),
                "status": status,
                "updated_at": base["created_at"],
            },
        )
        _insert(
            tx,
            "sop_transitions",
            {
                **base,
                "transition_id": new_ulid(),
                "action": "start",
                "to_node_id": active,
                "actor_user_id": caller_user_id,
                "actor_name": batch_person_names(tx, {caller_user_id})[caller_user_id],
            },
        )
        tx.execute("UPDATE team_sops SET used_count=used_count+1 WHERE sop_id=?", (sop_id,))
        return _read(tx, group_id)


def evaluate_sop_signoff_gate(conn: Any, group_id: str) -> Data:
    run = read_sop_run(conn, group_id, detail=False)
    if not run:
        return {"allowed": True, "reason": "", "blocking_node_ids": []}
    return dict(run["signoff_gate"])


def assert_sop_signoff_allowed(conn: Any, group_id: str) -> None:
    gate = evaluate_sop_signoff_gate(conn, group_id)
    if not gate["allowed"]:
        raise AiTeamInputError(gate["reason"])


class SopExecution:
    """Run slow checks without holding a DB transaction. Commit against the observed state."""

    def __init__(
        self,
        db: DatabasePool,
        user: int,
        group: str,
        team: str | None,
        *,
        runtime: Any = None,
        caller_user: Any = None,
        lease: tuple[str, str] | None = None,
        handle: PipelineRunHandle | None = None,
        expected_run_rev: int | None = None,
    ):
        self.runtime, self.caller_user, self.lease = runtime, caller_user, lease
        self.handle = handle
        self.generated: list[tuple[Data, Data, str]] = []
        self.db, self.user, self.group, self.team = db, user, group, team
        self.records: list[tuple[str, Data]] = []
        with db.connect() as conn:
            # Read the revision before the workspace so a concurrent rebind cannot
            # pair an old working directory with the new revision at save time.
            row = read_sop_run_row(conn, group)
            self.task = require_sop_task(conn, user, group, team)
            self.actor = batch_person_names(conn, {user})[user]
            if expected_run_rev is not None and (not row or row["run_rev"] != expected_run_rev):
                raise sop_conflict("流程已更新，请刷新后重新确认")
            if not row or row["status"] == "signed_off":
                raise AiTeamInputError("该任务没有可操作的 SOP")
            self.row = dict(row)
            self.flow = SopFlow(json.loads(row["graph_json"]), json.loads(row["node_states_json"]))
            if self.task["archived_at"] is not None:
                raise AiTeamInputError("请先恢复已归档任务")
            if not lease and any(s["status"] == "running" for s in self.flow.states.values()):
                raise sop_conflict("当前节点正在执行，请等待完成")
            self.counts: dict[str, int] = json.loads(row["rework_counts_json"])
            source = conn.execute(
                "SELECT title, content_md FROM deliverable_versions WHERE group_id=? AND version=?",
                (group, self.task["current_version"]),
            ).fetchone()
            self.title = source["title"] if source else self.task["name"]
            self.content = source["content_md"] if source else (self.task["memory"] or "")
            latest = conn.execute(
                """SELECT r.node_id,r.attempt,r.artifact_content FROM sop_node_receipts r
                   JOIN (SELECT node_id, MAX(id) AS id FROM sop_node_receipts
                         WHERE run_id=? GROUP BY node_id) t ON t.id=r.id""",
                (row["run_id"],),
            ).fetchall()
            self.outputs = {r["node_id"]: r["artifact_content"] for r in latest}
            self.attempts = {r["node_id"]: r["attempt"] for r in latest}

    def log(
        self,
        action: str,
        key: str,
        reason: str = "",
        receipt: str = "",
        target: str = "",
        edge: str = "",
    ) -> None:
        self.records.append(
            (
                "sop_transitions",
                {
                    "transition_id": new_ulid(),
                    "action": action,
                    "actor_user_id": self.user,
                    "actor_name": self.actor,
                    "from_node_id": key,
                    "to_node_id": target,
                    "edge_id": edge,
                    "reason": reason,
                    "receipt_id": receipt,
                },
            )
        )

    def save(
        self,
        *,
        signoff: bool = False,
        transaction: RunPool | None = None,
        confirmed_high_risk: bool = False,
        execution_token: int | None = None,
        assignment: str | None = None,
    ) -> Data:
        status, active = sop_progress(self.flow.graph, self.flow.states)
        now = int(time.time())

        scoped = transaction or RunPool(self.db)
        with scoped.transaction() as conn:
            _task_row(conn, scoped, self.group, self.user, lock=True)
            if self.lease:
                check_pipeline_lease(conn, self.group, self.lease)
            task = require_sop_task(conn, self.user, self.group, self.team)
            assert_sop_task_unchanged(self.task, task)
            if task["pipeline_stage"] in EXEC_STAGES and (
                not signoff
                or execution_token is None
                or execution_token != _json_object(task["execution_json"]).get("run_token")
            ):
                raise AiTeamInputError("请先结束当前执行流程")
            if assignment is not None:
                resolve_task_assignees(
                    scoped, task, self.user, [assignment] if assignment else None
                )
            if signoff:
                assert_sop_signoff_allowed(conn, self.group)
                validate_task_approval(conn, task, confirmed_high_risk=confirmed_high_risk)
                status, active = "signed_off", ""
            updated = conn.execute(
                """UPDATE task_sop_runs SET node_states_json=?, rework_counts_json=?, active_node_id=?,
                   status=?, updated_at=? WHERE run_id=? AND node_states_json=? AND status=? AND rework_counts_json=?
                   AND (SELECT COUNT(*) FROM sop_transitions WHERE run_id=task_sop_runs.run_id)=?""",
                (
                    json.dumps(self.flow.states),
                    json.dumps(self.counts),
                    active,
                    status,
                    now,
                    self.row["run_id"],
                    self.row["node_states_json"],
                    self.row["status"],
                    self.row["rework_counts_json"],
                    self.row["run_rev"],
                ),
            )
            if not updated.rowcount:
                raise sop_conflict("流程已更新，请刷新后重试")
            save_sop_delivery(scoped, conn, self, status, now)
            for table, fields in self.records:
                _insert(
                    conn,
                    table,
                    {
                        **fields,
                        "run_id": self.row["run_id"],
                        "group_id": self.group,
                        "created_at": now,
                    },
                )
            snapshot = _read(conn, self.group)
        if self.generated:
            task_event_hub.publish(
                self.group,
                "deliverable_created",
                {"version": snapshot["deliverable_version"], "pipeline_stage": "awaiting_human"},
            )
        return snapshot

    @property
    def delivery_version(self) -> int:
        # save() checks the base version while holding the task lock, then inserts in order.
        return int(self.task["current_version"]) + len(self.generated)

    def stage_delivery(self, node: Data, state: Data, content: str) -> None:
        self.generated.append((node, state, content))
        self.content, self.title = content, self.task["name"]

    async def agent(self, node: Data, state: Data, submitted: str, context: str) -> Data:
        role = state["role"] or node["name"]
        content = submitted
        if not content:
            try:
                content = await run_sop_expert(
                    self.db,
                    group_id=self.group,
                    user_id=self.user,
                    node=node,
                    state=state,
                    context=context,
                    runtime=self.runtime,
                    caller_user=self.caller_user,
                    lease=self.lease,
                    handle=self.handle,
                )
            except (ModelExecutionError, AiTeamInputError) as exc:
                return {
                    "passed": False,
                    "summary": exc.message if isinstance(exc, AiTeamInputError) else str(exc),
                }
        if content.strip():
            self.stage_delivery(node, state, content)
        return {
            "passed": bool(content.strip()),
            "summary": f"{role}：{content[:160]}",
            "output": content,
        }

    def decide(self, flow: SopFlow, key: str, decision: str, note: str, content: str) -> None:
        result = flow.decision(key, decision)
        note = note.strip()
        if flow.requires_output(key):
            if not note:
                raise AiTeamInputError("请填写节点产出后再提交")
            output = note
        else:
            upstream = flow.input_content(key, self.outputs, content)
            output = "\n\n".join(filter(None, (upstream, note))) or decision
        self.record(flow, key, result, output, note)

    async def child(
        self, parent: SopFlow, node_id: str, content: str, payload: Data
    ) -> Data | None:
        spec, state = parent.graph["subflows"][node_id], parent.states[node_id]
        prefix = parent.prefix + node_id + "::"
        flow = SopFlow(spec["graph"], state.pop("sub_states", None), prefix)
        state.pop("sub_decisions", None)
        choices = sub_decisions(payload)
        pending: list[Data] = []
        while key := flow.next_automatic():
            if flow.nodes[key]["kind"] == "human":
                prompt = sub_decision_prompt(flow, key)
                if prefix + key not in choices:
                    pending = [prompt]
                    break
                decision, note = sub_decision_input(
                    prompt,
                    choices[prefix + key],
                    is_approver=self.user == self.task["approver_user_id"],
                )
                self.decide(flow, key, decision, note, content)
            else:
                try:
                    await self.perform(flow, key, {}, content, payload)
                except AiTeamInputError as exc:
                    self.record(flow, key, {"passed": False, "summary": exc.message}, content)
                pending = flow.states[key].get("sub_decisions", [])
            if pending or flow.states[key]["status"] == "failed":
                break
        result = subflow_result(flow, spec["name"], state, pending, self.delivery_version)
        if result is not None:
            result["output"] = flow.terminal_content(self.outputs, content)
        return result

    async def perform(
        self,
        flow: SopFlow,
        key: str,
        payload: Data,
        default: str,
        inputs: Data | None = None,
        *,
        feedback: str = "",
    ) -> None:
        node = flow.require_waiting(key)
        kind = node["kind"]
        submitted = sop_input_content(payload, {})
        upstream = flow.input_content(key, self.outputs, default)
        content = upstream or submitted or sop_input_content(node["check_params"], {})
        title = str(payload.get("title") or self.title)
        if kind in ("check", "preview", "sub"):
            if submitted.strip() and (
                kind == "sub" or feedback or not (self.delivery_version or upstream)
            ):
                self.stage_delivery(node, flow.states[key], submitted)
            if self.delivery_version:
                # A previous branch's output or a human note cannot replace the version under review.
                content = self.content
        if kind == "human":
            raise AiTeamInputError("人工节点需要提交决策或签收")
        if kind == "agent":
            result = await self.agent(node, flow.states[key], submitted, upstream + feedback)
        elif kind == "sub":
            child = await self.child(flow, key, content, inputs or payload)
            if child is None:
                return
            result = child
        else:
            check, params = node["check_id"], node["check_params"]
            if kind == "preview":
                check, params = "preview_build", {"preview_format": node["preview_format"]}
            result = await asyncio.to_thread(
                execute_registered_check,
                check,
                params,
                task_context={**payload, "content": content, "title": title},
                work_dir=task_check_directory(self.task) if check == "pytest_subset_gate" else None,
            )
        self.record(flow, key, result, content)

    def record(self, flow: SopFlow, key: str, result: Data, content: str, note: str = "") -> None:
        node, state = flow.nodes[key], flow.states[key]
        full = flow.prefix + key
        attempt = self.attempts.get(full, 0) + 1
        self.attempts[full] = attempt
        rid = new_ulid()
        # Only root node states persist. Include nested receipts in their parent's history.
        root = self.flow.states[full.partition("::")[0]]
        root.setdefault("receipt_versions", {})[rid] = self.delivery_version
        self.outputs[full] = result.get("output", content)
        state.update(
            status="done" if result["passed"] else "failed",
            attempt=attempt,
            exit_code=result.get("exit_code"),
            summary=result["summary"],
            last_receipt_id=rid,
            deliverable_version=self.delivery_version,
        )
        if "sub_run_summary" in result:
            state["sub_run_summary"] = result["sub_run_summary"]
        self.records.append(
            (
                "sop_node_receipts",
                {
                    "receipt_id": rid,
                    "node_id": full,
                    "node_kind": node["kind"],
                    "attempt": attempt,
                    "check_id": result.get("check_id", node["check_id"]),
                    "passed": int(result["passed"]),
                    "command_argv_json": json.dumps(result.get("command_argv", [])),
                    "checks_json": json.dumps(result.get("checks", [])),
                    "exit_code": state["exit_code"],
                    "summary": result["summary"],
                    "stdout_excerpt": result.get("stdout_excerpt", ""),
                    "stderr_excerpt": result.get("stderr_excerpt", ""),
                    "artifact_title": result.get("artifact", {}).get("title", self.title),
                    "artifact_content": self.outputs[full],
                },
            )
        )
        if artifact := result.get("artifact"):
            state["artifact_id"] = new_ulid()
            self.records.append(
                (
                    "sop_artifacts",
                    {
                        **artifact,
                        "kind": "preview",
                        "artifact_id": state["artifact_id"],
                        "node_id": full,
                        "receipt_id": rid,
                    },
                )
            )
        action = "decision" if node["kind"] == "human" else "execute"
        self.log(action, full, note or result["summary"], rid)
        for edge in flow.advance(key, result):
            self.log(
                "advance",
                full,
                receipt=rid,
                target=flow.prefix + edge["to"],
                edge=flow.prefix + edge["id"],
            )


def submit_sop_human_decision(
    db: DatabasePool,
    caller_user_id: int,
    group_id: str,
    node_id: str,
    *,
    decision: str,
    note: str = "",
    team_id: str | None = None,
) -> Data:
    run = SopExecution(db, caller_user_id, group_id, team_id)
    if node_id == sop_signoff_node(run.flow.graph, run.flow.states):
        raise AiTeamInputError("请由验收人执行签收")
    run.decide(run.flow, node_id, decision, note, run.content)
    return run.save()


def override_sop_node(
    db: DatabasePool,
    caller_user_id: int,
    group_id: str,
    node_id: str,
    *,
    reason: str,
    expected_receipt_id: str,
    expected_deliverable_version: int,
    expected_run_rev: int,
    action: str = "pass",
    team_id: str | None = None,
) -> Data:
    run = SopExecution(db, caller_user_id, group_id, team_id, expected_run_rev=expected_run_rev)
    if caller_user_id != (run.task["creator_user_id"] or run.task["user_id"]):
        raise OctopError(ErrorCode.FORBIDDEN, "仅任务负责人可以例外放行")
    if len("".join(reason.split())) < 4 or action not in ("pass", "skip"):
        raise AiTeamInputError("请选择有效的放行操作，并填写至少四字的理由")
    flow = run.flow
    flow.node(node_id)
    state = flow.states[node_id]
    if (
        state.get("last_receipt_id") != expected_receipt_id
        or state.get("deliverable_version") != expected_deliverable_version
        or run.delivery_version != expected_deliverable_version
    ):
        raise sop_conflict("失败回执或交付物已更新，请刷新后重新确认")
    if state["status"] != "failed":
        raise AiTeamInputError("仅失败节点可例外放行")
    state.update(
        status="overridden",
        override_reason=reason.strip(),
        override_by=caller_user_id,
        override_by_name=run.actor,
    )
    run.log(
        "override" if action == "pass" else "skip",
        node_id,
        reason.strip(),
        state["last_receipt_id"],
    )
    for edge in flow.advance(node_id, {**state, "passed": True}):
        run.log("advance", node_id, target=edge["to"], edge=edge["id"])
    return run.save()


def assign_sop_node_expert(
    db: DatabasePool,
    caller_user_id: int,
    group_id: str,
    node_id: str,
    *,
    role_name: str,
    agent_id: str = "",
    team_id: str | None = None,
) -> Data:
    run = SopExecution(db, caller_user_id, group_id, team_id)
    if run.flow.node(node_id)["kind"] != "agent" or not role_name.strip():
        raise AiTeamInputError("请选择专家节点并填写角色")
    run.flow.states[node_id].update(role=role_name.strip(), agent_id=agent_id.strip())
    run.log("assign", node_id, role_name.strip())
    return run.save(assignment=agent_id.strip())


def signoff_task_sop_run(
    db: DatabasePool,
    caller_user_id: int,
    group_id: str,
    *,
    team_id: str | None = None,
    confirmed_high_risk: bool = False,
    execution_token: int | None = None,
    expected_deliverable_version: int | None = None,
    expected_run_rev: int | None = None,
) -> Data:
    scoped = RunPool(db)
    with scoped.transaction() as conn:
        task = _task_row(conn, scoped, group_id, caller_user_id, lock=True)
        if caller_user_id != task["approver_user_id"]:
            raise OctopError(ErrorCode.FORBIDDEN, "仅任务验收人可以签收")
        if (
            expected_deliverable_version is not None
            and expected_deliverable_version != task["current_version"]
        ):
            raise sop_conflict("交付物已换版，请刷新后重新验收")
        run = SopExecution(
            scoped, caller_user_id, group_id, team_id, expected_run_rev=expected_run_rev
        )
        key = sop_signoff_node(run.flow.graph, run.flow.states)
        if key and run.flow.states[key]["status"] == "waiting":
            run.flow.states[key].update(status="done", deliverable_version=task["current_version"])
        run.log("signoff", key)
        return run.save(
            signoff=True,
            confirmed_high_risk=confirmed_high_risk,
            execution_token=execution_token,
            transaction=scoped,
        )
