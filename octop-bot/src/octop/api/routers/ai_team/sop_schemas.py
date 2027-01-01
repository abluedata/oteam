"""HTTP contracts for team SOP drafts, published graphs and task runs."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

from octop.infra.bot_groups.ai_team_domain.sop_models import SopEdge, SopGraph, SopNode


class SopTeamInput(BaseModel):
    team_id: str | None = None


class SopCreateInput(SopTeamInput):
    name: str
    description: str = ""
    graph: dict[str, Any]
    source_label: str = "画布新建"
    publish: bool = False


class SopValidateInput(SopTeamInput):
    # Pass malformed graphs through so the validator can return per-node issues.
    graph: dict[str, Any]
    sop_id: str | None = None


class SopCaptureInput(SopTeamInput):
    group_id: str
    name: str | None = None


class SopUpdateInput(SopTeamInput):
    expected_revision: int
    name: str | None = None
    description: str | None = None
    graph: dict[str, Any] | None = None


class SopEnabledInput(SopTeamInput):
    enabled: bool


class SopSuggestInput(SopTeamInput):
    instruction: str
    base_revision: int


class SopExecuteInput(SopTeamInput):
    payload: dict[str, Any] = Field(default_factory=dict)


class SopReworkInput(SopTeamInput):
    edge_id: str | None = None
    reason: str = ""
    fix_payload: dict[str, Any] = Field(default_factory=dict)
    auto_recheck: bool = True


class SopDecisionInput(SopTeamInput):
    decision: str
    note: str = ""


class SopOverrideInput(SopTeamInput):
    reason: str
    expected_receipt_id: str
    expected_deliverable_version: int
    expected_run_rev: int
    action: Literal["pass", "skip"] = "pass"


class SopExpertInput(SopTeamInput):
    role_name: str
    agent_id: str = ""


class SopSignoffInput(SopTeamInput):
    confirmed_high_risk: bool = False
    expected_deliverable_version: int | None = None
    expected_run_rev: int | None = None


class SopValidationIssue(BaseModel):
    code: str
    message: str
    node_id: str | None = None
    edge_id: str | None = None


class SopValidationResult(BaseModel):
    valid: bool
    errors: list[SopValidationIssue]
    warnings: list[SopValidationIssue]


class SopTemplateVersion(BaseModel):
    version_id: str
    sop_id: str
    version: int
    graph: SopGraph
    graph_hash: str
    published_by: int
    published_at: int


class SopTemplate(BaseModel):
    sop_id: str
    user_group_id: str
    name: str
    description: str
    draft: SopGraph
    draft_revision: int
    published_version: int
    published_version_id: str
    published_graph: SopGraph | None
    enabled: bool
    used_count: int
    source_label: str
    created_by: int
    created_at: int
    updated_at: int
    versions: list[SopTemplateVersion] = Field(default_factory=list)


class SopTemplateList(BaseModel):
    items: list[SopTemplate]


class SopDeleteResult(BaseModel):
    deleted: bool
    sop_id: str


class SopEditOperation(BaseModel):
    op: str
    detail: str
    node_id: str | None = None
    edge_id: str | None = None
    node: SopNode | None = None
    edge: SopEdge | None = None
    index: int | None = None


class SopAiEditSuggestion(BaseModel):
    base_revision: int
    summary: str
    operations: list[SopEditOperation]
    preview_graph: SopGraph
    validation: SopValidationResult


class SopRunRecord(BaseModel):
    run_id: str
    group_id: str
    created_at: int


class SopCheckItem(BaseModel):
    item: str
    expect: str
    actual: str
    passed: bool = Field(alias="pass")
    warn: bool = False


class SopNodeReceipt(SopRunRecord):
    receipt_id: str
    deliverable_version: int | None = None
    node_id: str
    attempt: int
    node_kind: Literal["agent", "check", "human", "preview", "sub"]
    check_id: str
    command_argv: list[str]
    exit_code: int | None
    passed: bool
    summary: str
    checks: list[SopCheckItem]
    stdout_excerpt: str
    stderr_excerpt: str
    artifact_title: str
    artifact_content: str


class SopSubRunSummary(BaseModel):
    sop_name: str
    passed: bool
    nodes: list[dict[str, str | int | None]]


class SopSubDecision(BaseModel):
    node_id: str
    name: str
    rule: str
    decision_options: list[str]
    is_signoff: bool
    requires_output: bool
    input_node_ids: list[str]


class SopNodeRuntimeState(BaseModel):
    node_id: str
    requires_output: bool = False
    input_node_ids: list[str] = Field(default_factory=list)
    deliverable_version: int | None = None
    status: Literal["todo", "running", "waiting", "done", "failed", "overridden", "skipped"]
    attempt: int
    role: str
    agent_id: str
    exit_code: int | None = None
    summary: str | None = None
    override_reason: str | None = None
    override_by: int | None = None
    override_by_name: str | None = None
    decision: str | None = None
    last_receipt_id: str | None = None
    artifact_id: str | None = None
    sub_run_summary: SopSubRunSummary | None = None
    sub_decisions: list[SopSubDecision] = Field(default_factory=list)


class SopTransition(SopRunRecord):
    transition_id: str
    edge_id: str
    from_node_id: str
    to_node_id: str
    action: str
    actor_user_id: int
    actor_name: str
    reason: str
    receipt_id: str


class SopArtifact(SopRunRecord):
    artifact_id: str
    node_id: str
    receipt_id: str
    kind: str
    title: str
    mime_type: str
    content_text: str | None = None
    sha256: str
    size_bytes: int


class SopSignoffGate(BaseModel):
    allowed: bool
    reason: str
    blocking_node_ids: list[str]


class TaskSopRun(SopRunRecord):
    deliverable_version: int
    run_rev: int
    sop_id: str
    sop_version_id: str
    sop_name: str
    sop_version: int
    graph: SopGraph
    node_states: dict[str, SopNodeRuntimeState]
    rework_counts: dict[str, int]
    max_rework_cycles: int
    active_node_id: str | None
    status: Literal["running", "blocked", "awaiting_human", "signed_off"]
    receipts_by_node: dict[str, list[SopNodeReceipt]]
    transitions: list[SopTransition]
    artifacts: list[SopArtifact]
    signoff_node_id: str
    signoff_gate: SopSignoffGate
    updated_at: int
