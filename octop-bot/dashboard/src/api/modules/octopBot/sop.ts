import { request } from "../../request";

const root = "/octop-bot/ai-team";

function jsonBody(method: string, payload: unknown): RequestInit {
  return { method, body: JSON.stringify(payload) };
}

export type SopNodeKind = "agent" | "check" | "human" | "preview" | "sub";
export type SopEdgeType = "normal" | "rework" | "cond";
export type SopNodeRuntimeStatus =
  | "todo"
  | "running"
  | "waiting"
  | "done"
  | "failed"
  | "overridden"
  | "skipped";

export interface SopEdgeCondition {
  op:
    | "always"
    | "exit_code_eq"
    | "all_checks_passed"
    | "decision_eq"
    | "field_contains";
  field?: string;
  value?: string | number | boolean;
}

export interface SopNode {
  id: string;
  name: string;
  short_name?: string;
  kind: SopNodeKind;
  role: string;
  agent_id?: string;
  executor?: string;
  rule?: string;
  check_id?: string;
  check_params?: Record<string, unknown>;
  decision_options?: string[];
  sub_sop_id?: string;
  sub_sop_version_id?: string;
  preview_format?: "html" | "markdown" | "json";
  x: number;
  y: number;
}

export interface SopEdge {
  id: string;
  from: string;
  to: string;
  type: SopEdgeType;
  label?: string;
  condition?: SopEdgeCondition | null;
  max_traversals?: number;
}

export interface SopGraph {
  schema_version: number;
  nodes: SopNode[];
  edges: SopEdge[];
}

export interface SopValidationIssue {
  code: string;
  message: string;
  node_id?: string | null;
  edge_id?: string | null;
}

export interface SopValidationResult {
  valid: boolean;
  errors: SopValidationIssue[];
  warnings: SopValidationIssue[];
}

export interface SopTemplateVersion {
  version_id: string;
  sop_id: string;
  version: number;
  graph: SopGraph;
  graph_hash: string;
  published_by: number;
  published_at: number;
}

export interface SopTemplate {
  sop_id: string;
  user_group_id?: string | null;
  name: string;
  description: string;
  draft: SopGraph;
  draft_revision: number;
  published_version: number;
  published_version_id?: string | null;
  published_graph?: SopGraph | null;
  enabled: boolean;
  used_count: number;
  source_label: string;
  created_by: number;
  created_at: number;
  updated_at: number;
  versions?: SopTemplateVersion[];
}

export interface SopCheckItem {
  item: string;
  expect: string;
  actual: string;
  pass: boolean;
  warn?: boolean;
}

export interface SopNodeReceipt {
  receipt_id: string;
  deliverable_version?: number | null;
  run_id: string;
  group_id: string;
  node_id: string;
  attempt: number;
  node_kind: SopNodeKind;
  check_id?: string;
  command_argv?: string[];
  exit_code?: number | null;
  passed: boolean;
  summary: string;
  checks: SopCheckItem[];
  stdout_excerpt?: string;
  stderr_excerpt?: string;
  artifact_title?: string;
  artifact_content?: string;
  created_at: number;
}

export interface SopSubDecision {
  node_id: string;
  name: string;
  rule: string;
  decision_options: string[];
  is_signoff: boolean;
  requires_output: boolean;
  input_node_ids: string[];
}

export interface SopNodeRuntimeState {
  node_id: string;
  status: SopNodeRuntimeStatus;
  attempt: number;
  role?: string;
  agent_id?: string;
  exit_code?: number | null;
  summary?: string;
  override_reason?: string;
  override_by?: number | null;
  override_by_name?: string;
  decision?: string;
  requires_output?: boolean;
  input_node_ids?: string[];
  last_receipt_id?: string | null;
  artifact_id?: string | null;
  sub_decisions?: SopSubDecision[];
  sub_run_summary?: {
    sop_name?: string;
    passed?: boolean;
    nodes?: Array<{
      id: string;
      name: string;
      status: string;
      exit_code?: number | null;
    }>;
  } | null;
}

export interface SopTransition {
  transition_id: string;
  run_id: string;
  group_id: string;
  edge_id?: string;
  from_node_id?: string;
  to_node_id?: string;
  action: string;
  actor_user_id?: number | null;
  actor_name: string;
  reason?: string;
  receipt_id?: string | null;
  created_at: number;
}

export interface SopArtifact {
  artifact_id: string;
  run_id: string;
  group_id: string;
  node_id: string;
  receipt_id?: string | null;
  kind: string;
  title: string;
  mime_type: string;
  content_text?: string;
  sha256: string;
  size_bytes: number;
  created_at: number;
}

export interface SopSignoffGate {
  allowed: boolean;
  reason: string;
  blocking_node_ids: string[];
}

export interface SopSignoffVersions {
  expected_deliverable_version: number;
  expected_run_rev: number;
}

export interface SopOverrideTarget extends SopSignoffVersions {
  expected_receipt_id: string;
}

export interface TaskSopRun {
  run_id: string;
  run_rev: number;
  deliverable_version: number;
  group_id: string;
  sop_id: string;
  sop_version_id: string;
  sop_name: string;
  sop_version: number;
  graph: SopGraph;
  node_states: Record<string, SopNodeRuntimeState>;
  rework_counts: Record<string, number>;
  max_rework_cycles: number;
  active_node_id?: string | null;
  status: "running" | "blocked" | "awaiting_human" | "signed_off";
  receipts_by_node: Record<string, SopNodeReceipt[]>;
  transitions: SopTransition[];
  artifacts: SopArtifact[];
  signoff_node_id: string;
  signoff_gate: SopSignoffGate;
  created_at: number;
  updated_at: number;
}

export interface TaskSopSummary {
  run_id: string;
  sop_id: string;
  sop_name: string;
  sop_version: number;
  status: string;
  has_rework: boolean;
  blocked: boolean;
  blocking_reason: string;
  active_node_id?: string | null;
  nodes: Array<{
    id: string;
    name: string;
    short_name?: string;
    kind: SopNodeKind;
    status: SopNodeRuntimeStatus;
    exit_code?: number | null;
  }>;
}

export interface SopAiEditSuggestion {
  base_revision: number;
  summary: string;
  operations: Array<{
    op: string;
    detail: string;
    node_id?: string;
    edge_id?: string;
  }>;
  preview_graph: SopGraph;
  validation: SopValidationResult;
}

function teamQs(
  teamId?: string | null,
  extra?: Record<string, string>,
): string {
  const qs = new URLSearchParams(extra);
  if (teamId) qs.set("team_id", teamId);
  const s = qs.toString();
  return s ? "?" + s : "";
}

export const aiTeamSopApi = {
  listTemplates: (teamId?: string | null, includeDisabled = true) =>
    request<{ items: SopTemplate[] }>(
      `${root}/sops${teamQs(teamId, {
        include_disabled: includeDisabled ? "true" : "false",
      })}`,
    ),

  getTemplate: (sopId: string, teamId?: string | null) =>
    request<SopTemplate>(
      `${root}/sops/${encodeURIComponent(sopId)}${teamQs(teamId)}`,
    ),

  createTemplate: (payload: {
    name: string;
    description?: string;
    graph: SopGraph;
    team_id?: string | null;
    source_label?: string;
    publish?: boolean;
  }) => request<SopTemplate>(`${root}/sops`, jsonBody("POST", payload)),

  updateDraft: (
    sopId: string,
    payload: {
      expected_revision: number;
      name?: string;
      description?: string;
      graph?: SopGraph;
      team_id?: string | null;
    },
  ) =>
    request<SopTemplate>(
      `${root}/sops/${encodeURIComponent(sopId)}`,
      jsonBody("PUT", payload),
    ),

  validateGraph: (payload: {
    graph: SopGraph;
    sop_id?: string | null;
    team_id?: string | null;
  }) =>
    request<SopValidationResult>(
      `${root}/sops/validate`,
      jsonBody("POST", payload),
    ),

  publishTemplate: (
    sopId: string,
    expectedDraftRevision: number,
    teamId?: string | null,
  ) =>
    request<SopTemplate>(
      `${root}/sops/${encodeURIComponent(sopId)}/publish${teamQs(teamId, {
        expected_draft_revision: String(expectedDraftRevision),
      })}`,
      { method: "POST" },
    ),

  setEnabled: (sopId: string, enabled: boolean, teamId?: string | null) =>
    request<SopTemplate>(
      `${root}/sops/${encodeURIComponent(sopId)}`,
      jsonBody("PATCH", { enabled, team_id: teamId ?? null }),
    ),

  deleteTemplate: (sopId: string, teamId?: string | null) =>
    request<{ deleted: boolean; sop_id: string }>(
      `${root}/sops/${encodeURIComponent(sopId)}${teamQs(teamId)}`,
      { method: "DELETE" },
    ),

  captureFromTask: (payload: {
    group_id: string;
    name?: string;
    team_id?: string | null;
  }) =>
    request<SopTemplate>(`${root}/sops/from-task`, jsonBody("POST", payload)),

  suggestEdit: (
    sopId: string,
    payload: {
      instruction: string;
      base_revision: number;
      team_id?: string | null;
    },
  ) =>
    request<SopAiEditSuggestion>(
      `${root}/sops/${encodeURIComponent(sopId)}/suggest`,
      jsonBody("POST", payload),
    ),

  getTaskRun: (groupId: string, teamId?: string | null) =>
    request<TaskSopRun | null>(
      `${root}/tasks/${encodeURIComponent(groupId)}/sop${teamQs(teamId)}`,
    ),

  executeNode: (
    groupId: string,
    nodeId: string,
    payload?: Record<string, unknown>,
    teamId?: string | null,
  ) =>
    request<TaskSopRun>(
      `${root}/tasks/${encodeURIComponent(
        groupId,
      )}/sop/nodes/${encodeURIComponent(nodeId)}/execute`,
      jsonBody("POST", { payload: payload ?? {}, team_id: teamId ?? null }),
    ),

  triggerRework: (
    groupId: string,
    nodeId: string,
    opts: {
      edge_id: string;
      reason?: string;
      fix_payload?: Record<string, unknown>;
      auto_recheck?: boolean;
      team_id?: string | null;
    },
  ) =>
    request<TaskSopRun>(
      `${root}/tasks/${encodeURIComponent(
        groupId,
      )}/sop/nodes/${encodeURIComponent(nodeId)}/rework`,
      jsonBody("POST", {
        edge_id: opts.edge_id,
        reason: opts.reason ?? "",
        fix_payload: opts.fix_payload ?? {},
        auto_recheck: opts.auto_recheck ?? true,
        team_id: opts.team_id ?? null,
      }),
    ),

  rerunFromNode: (
    groupId: string,
    nodeId: string,
    payload?: Record<string, unknown>,
    teamId?: string | null,
  ) =>
    request<TaskSopRun>(
      `${root}/tasks/${encodeURIComponent(
        groupId,
      )}/sop/nodes/${encodeURIComponent(nodeId)}/rerun`,
      jsonBody("POST", { payload: payload ?? {}, team_id: teamId ?? null }),
    ),

  submitDecision: (
    groupId: string,
    nodeId: string,
    decision: string,
    note = "",
    teamId?: string | null,
  ) =>
    request<TaskSopRun>(
      `${root}/tasks/${encodeURIComponent(
        groupId,
      )}/sop/nodes/${encodeURIComponent(nodeId)}/decision`,
      jsonBody("POST", { decision, note, team_id: teamId ?? null }),
    ),

  overrideNode: (
    groupId: string,
    nodeId: string,
    reason: string,
    target: SopOverrideTarget,
    action: "pass" | "skip" = "pass",
    teamId?: string | null,
  ) =>
    request<TaskSopRun>(
      `${root}/tasks/${encodeURIComponent(
        groupId,
      )}/sop/nodes/${encodeURIComponent(nodeId)}/override`,
      jsonBody("POST", { reason, action, ...target, team_id: teamId ?? null }),
    ),

  assignExpert: (
    groupId: string,
    nodeId: string,
    roleName: string,
    agentId = "",
    teamId?: string | null,
  ) =>
    request<TaskSopRun>(
      `${root}/tasks/${encodeURIComponent(
        groupId,
      )}/sop/nodes/${encodeURIComponent(nodeId)}/expert`,
      jsonBody("POST", {
        role_name: roleName,
        agent_id: agentId,
        team_id: teamId ?? null,
      }),
    ),

  signoffRun: (
    groupId: string,
    teamId: string | null,
    confirmedHighRisk: boolean,
    versions: SopSignoffVersions,
  ) =>
    request<TaskSopRun>(
      `${root}/tasks/${encodeURIComponent(groupId)}/sop/signoff${teamQs(
        teamId,
        {
          ...(confirmedHighRisk ? { confirmed_high_risk: "true" } : {}),
          expected_deliverable_version: String(
            versions.expected_deliverable_version,
          ),
          expected_run_rev: String(versions.expected_run_rev),
        },
      )}`,
      { method: "POST" },
    ),

  getArtifact: (groupId: string, artifactId: string, teamId?: string | null) =>
    request<SopArtifact>(
      `${root}/tasks/${encodeURIComponent(
        groupId,
      )}/sop/artifacts/${encodeURIComponent(artifactId)}${teamQs(teamId)}`,
    ),
};
