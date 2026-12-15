import { request } from "../request";
import type { Pending } from "./remote/types";

export type TaskMessageSourceKind = "chat_thread" | "bot_group";

export interface LinkedTaskPending extends Pending {
  can_act: boolean;
}

export interface DispatchedSessionAgent {
  agent_id: string;
  name: string;
  engine: string;
  workspace_id: string;
  workspace_name: string;
  status: "running" | "idle" | "stopped";
  active_thread_id: string | null;
  live_preview: string;
  reused_session: boolean;
}

export interface LinkedTaskMessage {
  link_id: number;
  group_id: string;
  source_kind: TaskMessageSourceKind;
  source_id: string;
  agent_id: string | null;
  title: string;
  workspace_id: string;
  project_id: string;
  status: string;
  generation: number;
  requirements_version: number;
  decider_id: number;
  revoked: boolean;
  run_id?: string;
  result_excerpt?: string | null;
  strategy?: "single" | "explicit" | "partition";
  dispatched_agents?: DispatchedSessionAgent[];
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
  agent_id?: string | null;
}

export interface DispatchGoalSessionInput {
  agent_id?: string | null;
  instruction?: string | null;
  source_kind?: TaskMessageSourceKind | null;
  source_id?: string | null;
}

export const organizationMessagesApi = {
  coordinate: (body: {
    source_id: string;
    instruction: string;
    command_id: string;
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
    return request<LinkedTaskMessageList>(
      `/organization/message-links?${query.toString()}`,
    );
  },
  dispatch: (groupId: string, body: DispatchGoalSessionInput = {}) =>
    request<LinkedTaskMessage>(
      `/organization/message-links/${encodeURIComponent(groupId)}/dispatch`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    ),
};
