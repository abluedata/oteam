import { request } from "../request";
import type { Pending } from "./remote/types";

export type TaskMessageSourceKind = "chat_thread" | "bot_group";

export interface LinkedTaskPending extends Pending {
  can_act: boolean;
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

export const organizationMessagesApi = {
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
};
