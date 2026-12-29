import { request, requestBlob } from "../request";
import type { ExternalAgentId } from "./externalAgents";
import type { Pending } from "./remote/types";

export type TaskMessageSourceKind = "chat_thread" | "bot_group";

export interface LinkedTaskPending extends Pending {
  can_act: boolean;
}

export type PersonalRunner = ExternalAgentId;
export type WorkspaceMountMode = "read" | "write";
export interface DispatchProposalConfirmPayload {
  proposal_id: string;
  version: number;
  answers: Record<string, string>;
  workspace_modes: Record<string, WorkspaceMountMode>;
  task_workspace_ids?: string[];
}

export interface DispatchReviewRequest {
  source_id: string;
  proposal_id: string;
  version: number;
  action: "inspect" | "revise" | "stop";
  instruction?: string;
  assistant?: string;
  answers?: Record<string, string>;
}

export interface DispatchReviewResult {
  state: "pending" | "accepted" | "stopped";
  proposal_id: string;
  version: number;
  instruction: string;
  experts: { agent_id: string; name: string; runner?: string }[];
  questions: {
    id: string;
    label: string;
    options: string[];
    default: string;
  }[];
}

export interface WorkspaceBinding {
  workspace_id: string;
  alias?: string;
  mode?: WorkspaceMountMode;
}
export interface WorkspaceMountSummary {
  workspace_id: string;
  name: string;
  alias?: string;
  mode: WorkspaceMountMode;
  merged_count: number;
  conflicts?: string[];
}
export interface PersonalExecution {
  workspace_id?: string;
  workspace_bindings?: WorkspaceBinding[];
  mode: "auto" | "direct" | PersonalRunner;
  allowed_runners: PersonalRunner[];
  collaboration: "auto" | "single" | "team";
}

export interface PersonalStep {
  workspace_activity?: { count: number; last_tool: string };
  node: string;
  agent: string;
  expert_name?: string;
  executor_ack?: "responded" | "unconfirmed";
  role?: "executor" | "checker";
  status: string;
  runner: "" | "direct" | PersonalRunner;
  model: string;
  session_id?: string;
  effort?: string;
  assignment?: string;
  after?: number[];
  feedback?: string;
  error?: string;
}

export function hasExpertThread(
  step: PersonalStep,
): step is PersonalStep & { expert_name: string; session_id: string } {
  // Only named expert steps carry an Oteam thread. Never navigate to a raw ACP session.
  return Boolean(step.expert_name && step.session_id?.startsWith("thr_"));
}

export interface ReceiptQuote {
  message_id: string;
  link_id: number;
}

export interface LinkedTaskMessage {
  archived_at?: number | null;
  execution_steps?: PersonalStep[];
  parent_task_id?: string;
  request_text?: string;
  image_count?: number;
  text_filename?: string;
  question_text?: string;
  question_id?: string;
  question_expired?: boolean;
  interruption?: "requested" | "stopped" | "unconfirmed" | "not_running";
  delivery_status?: string;
  delivery_error?: string;
  selection_reason?: string;
  selected_expert_ids?: string[];
  selected_experts?: string[];
  workspace_name?: string;
  workspace_conflicts?: string[];
  workspace_mounts?: WorkspaceMountSummary[];
  external_runners?: PersonalRunner[];
  link_id: number;
  ordinary?: boolean;
  group_id: string;
  source_kind: TaskMessageSourceKind;
  source_id: string;
  source_message_id?: string | null;
  agent_id: string | null;
  title: string;
  workspace_id: string;
  project_id: string;
  status: string;
  generation: number;
  requirements_version: number;
  decider_id: number;
  revoked: boolean;
  run_id: string;
  can_stop: boolean;
  personal_chat?: boolean;
  can_guide?: boolean;
  guidance?: string | null;
  guidance_history?: string[];
  question_history?: string[];
  failure_reason?: string;
  result_excerpt?: string | null;
  strategy?: "single" | "explicit" | "partition" | "sequential";
  pending: LinkedTaskPending[];
  created_at: number;
}

export interface LinkedTaskMessageList {
  items: LinkedTaskMessage[];
}

export interface LinkGoalMessageInput {
  group_id: string;
  source_kind: TaskMessageSourceKind;
  source_id: string;
  source_message_id?: string | null;
  agent_id?: string | null;
}

export interface ParallelReply {
  kind: "answer" | "clarify" | "accepted" | "proposal" | "inactive" | "steered";
  message_id: string;
  text?: string;
  tool?: string;
  receipt?: Record<string, unknown> | null;
}

export interface ParallelPreview {
  attachment?: {
    filename: string;
    workspace_path: string;
    media_type: string;
  } | null;
  message_id: string;
  text: string;
  timestamp: number;
  reply: ParallelReply | null;
}

export const organizationMessagesApi = {
  parallelPending: (
    source: string,
    signal: AbortSignal,
    checking: string[] = [],
  ) => {
    const query = new URLSearchParams({ source_id: source });
    for (const id of checking) query.append("checking", id);
    return request<ParallelPreview[]>(
      `/organization/chat-coordination/parallel?${query}`,
      { signal, cache: "no-store" },
    );
  },
  parallel: (body: {
    attachment?: { filename: string; workspace_path: string; sha256: string };
    source_id: string;
    command_id: string;
    text: string;
    read_only: boolean;
    model_ref?: string | null;
  }) =>
    request<ParallelReply>("/organization/chat-coordination/parallel", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  material: (
    source: string,
    task: string,
    index: number,
    signal: AbortSignal,
  ) =>
    requestBlob(
      "/organization/chat-coordination/" +
        encodeURIComponent(task) +
        "/materials/" +
        index +
        "?source_id=" +
        encodeURIComponent(source),
      { signal, cache: "no-store" },
    ),
  personalTasks: (includeArchived = false) =>
    request<LinkedTaskMessageList>(
      "/organization/personal-tasks" +
        (includeArchived ? "?include_archived=true" : ""),
      {
        cache: "no-store",
      },
    ),
  archiveTask: (body: {
    source_id: string;
    task_id: string;
    link_id: number;
    run_id: string;
    generation: number;
    requirements_version: number;
    archived: boolean;
  }) =>
    request<LinkedTaskMessageList>("/organization/chat-coordination/archive", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  continueTask: (body: {
    expected_action?: "append" | "reply" | "reopen";
    quote?: ReceiptQuote;
    source_id: string;
    task_id: string;
    expert_id: string;
    command_id: string;
    text: string;
    run_id: string;
    generation: number;
    requirements_version: number;
    question_id?: string;
    round_model?: { model: string; effort: string };
    attachments?: {
      workspace_path: string;
      media_type: string;
      upload_id: string;
    }[];
  }) =>
    request<LinkedTaskMessage>("/organization/chat-coordination/continue", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  reviewProposal: (body: DispatchReviewRequest) =>
    request<DispatchReviewResult>("/organization/chat-coordination/proposal", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  confirmProposal: (
    body: DispatchProposalConfirmPayload & { source_id: string },
  ) =>
    request<LinkedTaskMessage>("/organization/chat-coordination/confirm", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  coordinate: (body: {
    source_id: string;
    instruction: string;
    command_id: string;
    source_message_id?: string | null;
    execution?: PersonalExecution;
  }) =>
    request<LinkedTaskMessage>("/organization/chat-coordination", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  link: (body: LinkGoalMessageInput) =>
    request<LinkedTaskMessage>("/organization/message-links", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  list: (sourceKind: TaskMessageSourceKind, sourceId: string) => {
    const query = new URLSearchParams({
      source_kind: sourceKind,
      source_id: sourceId,
    });
    if (sourceKind === "chat_thread") query.set("include_archived", "true");
    return request<LinkedTaskMessageList>(
      `/organization/message-links?${query.toString()}`,
    );
  },
};
