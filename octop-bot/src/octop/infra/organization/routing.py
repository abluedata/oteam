"""Compile short user intents into an immutable, auditable plan for one goal."""

from __future__ import annotations

from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator


class Intent(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    goal: str = Field(min_length=1, max_length=4000)
    mode: Literal["auto", "fixed", "hybrid"] = "auto"
    agents: list[str] = Field(default_factory=list, max_length=12)
    prototype_first: bool = False
    build_contract: bool = False
    decision: str = Field(default="", max_length=1500)
    independent_review: bool = False
    allow_delegate: bool = False
    independent_inputs: bool = False
    action_budget: int = Field(default=16, ge=1, le=64)
    visibility: Literal["private", "workspace", "task"] | None = None
    # The desktop may narrow access. All sources are resolved again server-side.
    source_ids: list[str] = Field(default_factory=list, max_length=8)
    require_evidence: bool = False

    @model_validator(mode="after")
    def valid(self) -> Self:
        if self.mode == "fixed" and not self.agents:
            raise ValueError("fixed workflow requires an agent")
        if any(not x or len(x) > 120 for x in [*self.agents, *self.source_ids]):
            raise ValueError("invalid member or resource")
        return self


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


class Plan(BaseModel):
    version: Literal[1] = 1
    intent: Intent
    agents: list[str]
    decider: int
    routers: list[Router]
    nodes: list[Node]
    visibility: str
    context_limit: int
    estimate: int
    strategy: Literal["single", "explicit", "partition"]


def route(
    intent: Intent,
    *,
    owner: int,
    team: str | None,
    context_bytes: int,
    decider: int | None = None,
    context_limit: int = 32768,
) -> Plan:
    # Deliberately conservative capacity estimate, not a billable token count.
    estimate = (len(intent.goal.encode()) + context_bytes + 1) // 2 + 4096
    split = (
        estimate > context_limit
        and intent.allow_delegate
        and intent.independent_inputs
        and not intent.agents
    )
    agents = intent.agents or (["ai-planner", "ai-executor"] if split else ["ai-executor"])
    lead = agents[-1]
    if intent.independent_review and "ai-checker" in agents:
        raise ValueError("independent reviewer unavailable")
    members = list(dict.fromkeys([*agents, *(["ai-checker"] if intent.independent_review else [])]))
    routers = [
        Router(router_id=f"personal:{owner}", kind="personal", principal=str(owner)),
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
    for idx, agent in enumerate(agents):
        nodes.append(Node(node_id=f"draft-{idx}", kind="Agent", action="draft", agent=agent))
    if intent.independent_review:
        nodes.append(Node(node_id="review", kind="Agent", action="review", agent="ai-checker"))
    nodes.append(
        Node(
            node_id="handover",
            kind="Workflow",
            action="handover",
            children=[
                Node(node_id="evidence", kind="Tool", action="evidence"),
                Node(node_id="verify", kind="Condition", action="verify"),
                Node(node_id="delivery", kind="Human", action="delivery"),
            ],
        )
    )
    return Plan(
        intent=intent,
        agents=members,
        decider=decider or owner,
        routers=routers,
        nodes=nodes,
        visibility=(intent.visibility or "workspace") if team else "private",
        context_limit=context_limit,
        estimate=estimate,
        strategy="explicit" if intent.agents else "partition" if split else "single",
    )


def flatten(plan: Plan) -> list[Node]:
    return [child for node in plan.nodes for child in (node.children or [node])]
