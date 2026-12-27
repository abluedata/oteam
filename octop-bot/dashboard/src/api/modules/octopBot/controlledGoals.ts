import type { ExternalAgentId } from "../externalAgents";
import { request } from "../../request";

export interface GoalIntent {
  goal: string;
  mode: "auto" | "fixed" | "hybrid";
  visibility: "workspace" | "task" | "private";
  agents: string[];
  prototype_first: boolean;
  build_contract?: boolean;
  decision: string;
  independent_review: boolean;
  allow_delegate: boolean;
  project_runner?: ExternalAgentId;
  independent_inputs: boolean;
  action_budget: number;
  source_ids: string[];
  source_permissions?: Record<string, "read" | "write">;
}

export interface TaskChatSource {
  source_id: string;
  agent_id: string;
  source_message_id?: string;
}

export interface NewGoal {
  chat_source?: TaskChatSource;
  command_id: string;
  team_id: string | null;
  project_id: string;
  intent: GoalIntent;
  decider_id: number;
  materials: string;
  criteria: string;
}

export interface GoalNode {
  node_id: string;
  kind: "Goal" | "Agent" | "Tool" | "Human" | "Condition" | "Workflow";
  action: string;
  agent: string;
  children: GoalNode[];
}

export interface ControlledGoal {
  group_id: string;
  workspace_id: string;
  team_id: string | null;
  project_id: string;
  owner_id: number;
  name: string;
  revoked: boolean;
  plan: {
    personal_chat?: boolean;
    workspace_grant?: { name: string };
    experts?: { agent_id: string; name: string }[];
    intent: Omit<GoalIntent, "visibility"> & {
      visibility: GoalIntent["visibility"] | null;
    };
    decider: number;
    agents: string[];
    nodes: GoalNode[];
    visibility: GoalIntent["visibility"];
    strategy: "single" | "explicit" | "partition" | "sequential";
  };
}

const goals = "/organization/goals";
const path = (id: string) => goals + "/" + encodeURIComponent(id);

export const controlledGoalsApi = {
  create: (goal: NewGoal) =>
    request<{ target_id: string }>(goals, {
      method: "POST",
      body: JSON.stringify(goal),
    }),
  read: (id: string) => request<ControlledGoal>(path(id)),
  revoke: (id: string) =>
    request<{ target_id: string }>(path(id) + "/revoke", { method: "POST" }),
};

export interface GoalInboxEntry {
  entry_id: string;
  router_id: string;
  kind: "personal" | "organization" | "agent";
  group_id: string;
  workspace_id: string;
  run_id: string;
  owner_id: number;
  assignee_id: number | null;
  agent_id: string;
  status: string;
  event: string;
  summary: string;
  revision: number;
  requirements_version: number;
  seq: number;
  can_act: boolean;
  updated_at: number;
  rule_ids: string[];
}

export interface GoalRun {
  target_type: "team_task";
  target_id: string;
  run_id: string;
  status: string;
  generation: number;
  steps: {
    step_id: string;
    node_id: string;
    status: string;
    operation_id?: string;
    evidence?: string;
  }[];
}

export interface Reconciliation {
  step_id: string;
  generation: number;
  outcome: "completed" | "cancelled" | "failed";
  evidence: string;
}

export const goalInboxApi = {
  list: (group_id: string) =>
    request<{ items: GoalInboxEntry[] }>(
      "/organization/inbox?" + new URLSearchParams({ group_id }),
      { cache: "no-store" },
    ),
  snapshot: (groupId: string, runId: string) =>
    request<GoalRun>(
      "/remote/runs/" +
        encodeURIComponent(runId) +
        "?" +
        new URLSearchParams({ target_type: "team_task", target_id: groupId }),
      { cache: "no-store" },
    ),
  reconcile: (runId: string, result: Reconciliation) =>
    request<GoalRun>(
      "/organization/runs/" + encodeURIComponent(runId) + "/reconcile",
      { method: "POST", body: JSON.stringify(result) },
    ),
};

export interface ContractBundle {
  prototype: {
    title: string;
    label: string;
    confirm: string;
    initial: string;
    result: string;
    denied: string;
    endpoint: string;
  };
  sha256: string;
  files: Record<string, string>;
  requirements_version: number;
}

export interface StudyRequest {
  mode: "ask" | "explain" | "followup";
  sha256: string;
  question?: string;
  answer?: string;
}

export interface RepoWriteRecord {
  write_id: string;
  group_id: string;
  run_id: string;
  step_id: string;
  source_id: string;
  agent_id: string;
  actor_user_id: number;
  rel_path: string;
  operation: "create" | "update" | "delete";
  before_sha256: string;
  after_sha256: string;
  bytes_written: number;
  created_at: number;
}

export interface WritePermissionRequest {
  request_id: string;
  group_id: string;
  run_id: string;
  source_id: string;
  source_name: string;
  agent_id: string;
  rel_path: string;
  reason: string;
  status: "pending" | "approved" | "rejected" | "revoked";
  decided_by: number | null;
  created_at: number;
  decided_at: number | null;
}

export interface RepoGrantItem {
  source_id: string;
  name: string;
  source_type: string;
  allowed_action: "read" | "write";
  revoked: boolean;
  revoked_at: number | null;
  write_count: number;
  writes: RepoWriteRecord[];
}

export interface RepoGrantsOverview {
  group_id: string;
  goal_revoked: boolean;
  repos: RepoGrantItem[];
  pending_requests: WritePermissionRequest[];
}

export interface RepoRevokeReceipt {
  group_id: string;
  source_id: string;
  allowed_action: "read" | "write";
  revoked: boolean;
  revoked_at: number | null;
  written_files: RepoWriteRecord[];
}

export const goalRepoGrantsApi = {
  list: (groupId: string) =>
    request<RepoGrantsOverview>(path(groupId) + "/resources", {
      cache: "no-store",
    }),
  revokeWrite: (groupId: string, sourceId: string, revokeRead = false) =>
    request<RepoRevokeReceipt>(
      path(groupId) +
        "/resources/" +
        encodeURIComponent(sourceId) +
        "/revoke-write",
      {
        method: "POST",
        body: JSON.stringify({ revoke_read: revokeRead }),
      },
    ),
  decideWriteRequest: (groupId: string, requestId: string, approve: boolean) =>
    request<WritePermissionRequest>(
      path(groupId) + "/write-requests/" + encodeURIComponent(requestId),
      {
        method: "POST",
        body: JSON.stringify({ approve }),
      },
    ),
};

export const goalContractApi = {
  read: (id: string) =>
    request<ContractBundle>(path(id) + "/contract", { cache: "no-store" }),
  study: (id: string, input: StudyRequest) =>
    request<{ text: string; sha256: string }>(path(id) + "/study", {
      method: "POST",
      body: JSON.stringify(input),
    }),
};
