"""Project a nested SOP's next human input and preserve its progress between requests."""

from __future__ import annotations

from typing import Any

from octop.infra.errors import ErrorCode, OctopError

from .common import AiTeamInputError
from .sop_models import SopFlow, sop_gate, sop_node_summary, sop_signoff_node

type Data = dict[str, Any]


def sub_decision_prompt(flow: SopFlow, key: str) -> Data:
    node = flow.nodes[key]
    return {
        "node_id": flow.prefix + key,
        "name": node["name"],
        "rule": node["rule"],
        "decision_options": node["decision_options"],
        "is_signoff": key == sop_signoff_node(flow.graph, flow.states),
        "requires_output": flow.requires_output(key),
        "input_node_ids": flow.input_node_ids(key),
    }


def sub_decision_input(prompt: Data, choice: Any, *, is_approver: bool) -> tuple[str, str]:
    if prompt["is_signoff"] and not is_approver:
        raise OctopError(ErrorCode.FORBIDDEN, "仅任务验收人可签收子流程")
    decision = choice.get("decision") if isinstance(choice, dict) else choice
    note = choice.get("note", "") if isinstance(choice, dict) else ""
    options = prompt["decision_options"]
    if (
        not isinstance(decision, str)
        or not decision.strip()
        or (options and decision not in options)
        or not isinstance(note, str)
    ):
        raise AiTeamInputError("请输入有效的人工决策")
    if prompt["requires_output"] and not note.strip():
        raise AiTeamInputError("请填写节点产出后再提交")
    return decision, note.strip()


def sub_decisions(payload: Data) -> Data:
    choices = payload.get("decisions", {})
    if not isinstance(choices, dict):
        raise AiTeamInputError("子流程决策必须按节点编号提供")
    return choices


def subflow_result(
    flow: SopFlow, name: str, state: Data, pending: list[Data], version: int
) -> Data | None:
    passed = (
        all(s["status"] in ("done", "skipped") for s in flow.states.values())
        and sop_gate(flow.graph, flow.states, version)["allowed"]
    )
    summary = {
        "sop_name": name,
        "nodes": sop_node_summary(flow.graph, flow.states),
        "passed": passed,
    }
    if pending:
        # Persist the exact upstream state under review, including any nested suspension.
        state.update(
            sub_states=flow.states,
            sub_decisions=pending,
            sub_run_summary=summary,
            deliverable_version=version,
            summary="等待子流程人工处理",
        )
        return None
    return {
        "passed": passed,
        "summary": "子流程通过" if passed else "子流程未通过",
        "sub_run_summary": summary,
    }
