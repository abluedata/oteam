import { request } from "../request";

export type WorkspaceSessionSource = "managed" | "acp";
export type WorkspaceSessionStatus = "running" | "idle" | "stopped";

export interface WorkspaceAgentSession {
  agent_id: string;
  name: string;
  engine: string;
  source: WorkspaceSessionSource;
  status: WorkspaceSessionStatus;
  active_thread_id: string | null;
  last_message_preview: string;
  updated_at: number | null;
}

export interface WorkspaceSessionGroup {
  workspace_id: string;
  workspace_name: string;
  workspace_path: string;
  branch: string | null;
  running_count: number;
  sessions: WorkspaceAgentSession[];
}

export interface WorkspaceSessionsOverview {
  workspaces: WorkspaceSessionGroup[];
  total_sessions: number;
  running_sessions: number;
}

export const workspaceSessionsApi = {
  list: (status: "all" | "running" = "all") =>
    request<WorkspaceSessionsOverview>(
      status === "running"
        ? "/workspace-sessions?status=running"
        : "/workspace-sessions",
    ),
  start: (agentId: string) =>
    request<WorkspaceAgentSession>(
      `/workspace-sessions/${encodeURIComponent(agentId)}/start`,
      { method: "POST" },
    ),
  stop: (agentId: string) =>
    request<WorkspaceAgentSession>(
      `/workspace-sessions/${encodeURIComponent(agentId)}/stop`,
      { method: "POST" },
    ),
};
