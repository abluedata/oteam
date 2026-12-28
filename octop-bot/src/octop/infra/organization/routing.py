"""Compile short user intents into an immutable, auditable plan for one goal."""

from __future__ import annotations

import re
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from octop.infra.workspaces.delegation import WorkspaceGrant

from .personal_experts import ExpertRef, resolve_experts
from .personal_routing import MAX_PRIVATE_TEXT, External, TaskOptions, WorkspaceEngine


class Intent(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    goal: str = Field(min_length=1, max_length=4000)
    mode: Literal["auto", "fixed", "hybrid"] = "auto"
    agents: list[str] = Field(default_factory=list, max_length=12)
    prototype_first: bool = False
    # Exclude unused new constraints to preserve the intake digest of older requests.
    build_contract: bool = Field(default=False, exclude_if=lambda x: not x)
    required_tools: list[str] = Field(
        default_factory=list, max_length=12, exclude_if=lambda x: not x
    )
    independent_deliverables: list[str] = Field(
        default_factory=list, max_length=2, exclude_if=lambda x: not x
    )
    conflicting_writes: bool = Field(default=False, exclude_if=lambda x: not x)
    decision: str = Field(default="", max_length=1500)
    independent_review: bool = False
    project_runner: External | None = Field(default=None, exclude_if=lambda v: v is None)
    allow_delegate: bool = False
    independent_inputs: bool = False
    action_budget: int = Field(default=16, ge=1, le=64)
    visibility: Literal["private", "workspace", "task"] | None = None
    # The desktop may narrow access. All sources are resolved again server-side.
    source_ids: list[str] = Field(default_factory=list, max_length=8)
    source_permissions: dict[str, Literal["read", "write"]] = Field(
        default_factory=dict, exclude_if=lambda x: not x
    )
    require_evidence: bool = False

    @model_validator(mode="after")
    def valid(self) -> Self:
        if any(
            not key or len(key) > 120 or key not in self.source_ids
            for key in self.source_permissions
        ):
            raise ValueError("source permission must reference a bound source_id")
        if self.mode == "fixed" and not self.agents:
            raise ValueError("fixed workflow requires an agent")
        if any(
            not x or len(x) > 120
            for x in [
                *self.agents,
                *self.source_ids,
                *self.required_tools,
                *self.independent_deliverables,
            ]
        ):
            raise ValueError("invalid member or resource")
        if self.independent_deliverables and len(set(self.independent_deliverables)) != 2:
            raise ValueError("two distinct deliverables required")
        return self


class PrivateIntent(Intent):
    """Private chat accepts long text. The general organization API keeps its own limit."""

    goal: str = Field(min_length=1, max_length=MAX_PRIVATE_TEXT)


class Router(BaseModel):
    router_id: str
    kind: Literal["personal", "organization", "agent"]
    principal: str


class Node(BaseModel):
    node_id: str
    kind: Literal["Goal", "Agent", "Tool", "Human", "Condition", "Workflow"]
    action: str
    agent: str = ""
    children: list[Node] = Field(default_factory=list)


class ProjectEngine(WorkspaceEngine):
    """The exact active text engine and roles covered by a project-specific grant."""

    agents: tuple[str, ...]


class Plan(BaseModel):
    version: Literal[1] = 1
    personal_chat: bool = Field(default=False, exclude_if=lambda value: not value)
    parent_task_id: str = Field(default="", exclude_if=lambda v: not v)
    original_text: str = Field(default="", exclude_if=lambda v: not v)
    experts: list[ExpertRef] = Field(default_factory=list, exclude_if=lambda refs: not refs)
    chief_runner: External | None = Field(default=None, exclude_if=lambda v: v is None)
    execution: TaskOptions | None = Field(default=None, exclude_if=lambda v: v is None)
    project_engine: ProjectEngine | None = Field(default=None, exclude_if=lambda v: v is None)
    workspace_engine: WorkspaceEngine | None = Field(default=None, exclude_if=lambda v: v is None)
    workspace_grant: WorkspaceGrant | None = Field(default=None, exclude_if=lambda v: v is None)
    workspace_grants: list[WorkspaceGrant] = Field(default_factory=list, exclude_if=lambda v: not v)
    intent: Intent | PrivateIntent
    agents: list[str]
    decider: int
    routers: list[Router]
    nodes: list[Node]
    visibility: str
    context_limit: int
    estimate: int
    strategy: Literal["single", "explicit", "partition", "sequential"]
    reasons: list[str] = Field(default_factory=list)
    missing_tools: list[str] = Field(default_factory=list)

    @property
    def active_workspace_grants(self) -> list[WorkspaceGrant]:
        if self.workspace_grants:
            return list(self.workspace_grants)
        return [self.workspace_grant] if self.workspace_grant else []

    @property
    def external_runners(self) -> list[str]:
        """Accounts that may receive this plan's text, including later instructions."""
        if self.project_engine and self.project_engine.runner:
            return [self.project_engine.runner]
        if not self.execution:
            return []
        runners = [*self.execution.external, self.chief_runner, *(r.runner for r in self.experts)]
        return list(dict.fromkeys(r for r in runners if r))


def route(
    intent: Intent,
    *,
    owner: int,
    team: str | None,
    context_bytes: int,
    decider: int | None = None,
    context_limit: int = 32768,
    personal_chat: bool = False,
    execution: TaskOptions | None = None,
    experts: list[ExpertRef] | None = None,
) -> Plan:
    if experts and (not personal_chat or (execution and execution.external)):
        raise ValueError("expert selection requires private direct collaboration")
    if execution is not None and not personal_chat:
        raise ValueError("personal routing requires an assistant chat")
    if personal_chat and (
        team is not None
        or decider not in (None, owner)
        or intent != type(intent)(goal=intent.goal, visibility="private")
    ):
        raise ValueError("personal chat only supports private text tasks")
    # Deliberately conservative capacity estimate, not a billable token count.
    estimate = (len(intent.goal.encode()) + context_bytes + 1) // 2 + 4096
    tools = {"draft", "verify", "evidence"}
    if intent.independent_review:
        tools.add("review")
    if intent.source_ids:
        tools.add("read_metadata")
    if "write" in intent.source_permissions.values():
        tools.add("write_repo")
    if intent.build_contract:
        tools.add("contract")
    missing = sorted(set(intent.required_tools) - tools)
    # Two drafts, one synthesis, evidence and verification are all charged actions.
    budget = (
        5
        + int(intent.independent_review)
        + int(intent.prototype_first or intent.build_contract)
        + int(intent.build_contract)
    )
    pressure = estimate > context_limit
    reasons = {
        "explicit_agents": bool(intent.agents),
        "context_pressure": pressure,
        "independent_inputs": intent.independent_inputs,
        "independent_deliverables": bool(intent.independent_deliverables),
        "independent_review": intent.independent_review,
        "conflicting_writes": intent.conflicting_writes,
        "missing_tools": bool(missing),
        "action_budget": intent.action_budget < budget,
        "delegation_disabled": not intent.allow_delegate,
    }
    split = (
        intent.allow_delegate
        and not intent.agents
        and not intent.conflicting_writes
        and not missing
        and intent.action_budget >= budget
        and (
            (pressure and intent.independent_inputs)
            or bool(intent.independent_deliverables)
            and not pressure
        )
    )
    # A shared brief can be planned and drafted in sequence. Never split its
    # materials between roles without an explicit independent-input contract.
    sequential = (
        not personal_chat
        and intent.allow_delegate
        and not intent.agents
        and not intent.independent_inputs
        and not intent.independent_deliverables
        and not intent.conflicting_writes
        and not missing
        and not pressure
    )
    reasons["sequential_handoff"] = sequential
    agents = intent.agents or (
        ["ai-planner", "ai-executor"] if split or sequential else ["ai-executor"]
    )
    if personal_chat:
        execution = execution or TaskOptions()
        experts = resolve_experts(execution, experts or [])
        split = execution.collaboration == "team"
        if split:
            agents = ["ai-planner", "ai-executor", "ai-checker"]
            reasons["distinct_experts"] = bool(experts)
        elif experts:
            agents = [experts[0].agent_id]
            reasons["explicit_expert" if execution.assistant else "roster_default"] = True
        reasons["delegation_disabled"] = not split
        reasons["personal_decomposition"] = split
        reasons["adaptive_decomposition"] = split
    reasons["synthesis"] = split
    reasons["single_agent"] = not (
        split or sequential or intent.agents or intent.independent_review
    )
    lead = agents[0] if personal_chat else agents[-1]
    if intent.independent_review and "ai-checker" in agents:
        raise ValueError("independent reviewer unavailable")
    members = list(dict.fromkeys([*agents, *(["ai-checker"] if intent.independent_review else [])]))
    routers = [
        *(
            Router(router_id=f"personal:{uid}", kind="personal", principal=str(uid))
            for uid in dict.fromkeys((owner, decider or owner))
        ),
        Router(
            router_id=f"organization:{team or ('personal:' + str(owner))}",
            kind="organization",
            principal=team or str(owner),
        ),
        *(
            Router(router_id=f"agent:{team or owner}:{a}", kind="agent", principal=a)
            for a in members
        ),
    ]
    nodes = [Node(node_id="goal", kind="Goal", action="goal")]
    if intent.decision:
        nodes.append(Node(node_id="decision", kind="Human", action="decision"))
    if intent.prototype_first or intent.build_contract:
        nodes.extend(
            [
                Node(node_id="prototype-draft", kind="Agent", action="prototype_draft", agent=lead),
                Node(node_id="prototype", kind="Human", action="prototype"),
            ]
        )
    if intent.build_contract:
        nodes.extend(
            [
                Node(node_id="execution", kind="Human", action="execution"),
                Node(node_id="contract", kind="Tool", action="contract"),
            ]
        )
    if personal_chat and split:
        nodes.append(Node(node_id="decompose", kind="Agent", action="draft", agent=lead))
        # Jobs and synthesis are compiled from the validated, revision-bound reply.
        agents = []
    elif experts:
        agents = [experts[0].agent_id]
    for idx, agent in enumerate(agents):
        nodes.append(Node(node_id=f"draft-{idx}", kind="Agent", action="draft", agent=agent))
    if split and not personal_chat:
        nodes.append(Node(node_id="synthesis", kind="Agent", action="draft", agent=lead))
    if intent.independent_review:
        nodes.append(Node(node_id="review", kind="Agent", action="review", agent="ai-checker"))
    handover = [
        Node(node_id="evidence", kind="Tool", action="evidence"),
        Node(node_id="verify", kind="Condition", action="verify"),
    ]
    if not personal_chat:
        handover.append(Node(node_id="delivery", kind="Human", action="delivery"))
    nodes.append(Node(node_id="handover", kind="Workflow", action="handover", children=handover))
    required = sum(n.kind in {"Agent", "Tool", "Condition"} for n in (*nodes, *handover))
    if not personal_chat and intent.action_budget < required:
        raise ValueError("action budget cannot cover the selected team workflow")
    return Plan(
        personal_chat=personal_chat,
        execution=execution,
        experts=experts or [],
        intent=intent,
        agents=members,
        decider=decider or owner,
        routers=routers,
        nodes=nodes,
        visibility=(intent.visibility or "workspace") if team else "private",
        context_limit=context_limit,
        estimate=estimate,
        missing_tools=missing,
        reasons=[k for k, enabled in reasons.items() if enabled],
        strategy="explicit"
        if intent.agents
        else "partition"
        if split
        else "sequential"
        if sequential
        else "single",
    )


def flatten(plan: Plan) -> list[Node]:
    return [child for node in plan.nodes for child in (node.children or [node])]


def split_materials(materials: str) -> tuple[str, str]:
    """Balance whole Markdown sections, falling back to complete paragraphs outside code."""
    sections: list[tuple[int, int]] = []
    paragraphs: list[tuple[int, int]] = []
    offset = used = 0
    in_fence = ""
    blank = content = False
    for line in materials.splitlines(keepends=True):
        text = line.strip()
        if not in_fence and content and text:
            if re.match(r"^#{1,6}\s+", text):
                sections.append((offset, used))
            elif blank:
                paragraphs.append((offset, used))
        if in_fence:
            if text.startswith(in_fence) and not text.strip(in_fence[0]):
                in_fence = ""
        elif marker := re.match(r"^`{3,}|^~{3,}", text):
            in_fence = marker.group()
        blank = not text and not in_fence
        content = content or bool(text)
        offset += len(line)
        used += len(line.encode())
    if not sections and not paragraphs:
        raise ValueError("no safe section boundary")
    cut, _ = min(sections or paragraphs, key=lambda x: abs(2 * x[1] - used))
    return materials[:cut], materials[cut:]
