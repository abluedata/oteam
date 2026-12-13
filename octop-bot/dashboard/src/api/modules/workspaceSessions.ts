import { request, requestRawResponse } from "../request";

export type WorkspaceSessionSource = "managed" | "acp";
export type WorkspaceSessionStatus = "running" | "idle" | "stopped";

export interface WorkspaceSessionThread {
  thread_id: string;
  title: string;
  is_active: boolean;
  is_turn_active: boolean;
  updated_at: number | null;
}

export interface WorkspaceAgentSession {
  agent_id: string;
  name: string;
  engine: string;
  source: WorkspaceSessionSource;
  status: WorkspaceSessionStatus;
  active_thread_id: string | null;
  active_thread_title?: string;
  is_turn_active?: boolean;
  live_draft_preview?: string;
  recent_threads?: WorkspaceSessionThread[];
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
  cancel: (agentId: string, threadId?: string | null) =>
    request<WorkspaceAgentSession>(
      `/workspace-sessions/${encodeURIComponent(agentId)}/cancel`,
      {
        method: "POST",
        body: JSON.stringify(threadId ? { thread_id: threadId } : {}),
      },
    ),
  subscribe: (
    status: "all" | "running",
    handlers: {
      onSnapshot: (overview: WorkspaceSessionsOverview) => void;
      onError?: () => void;
    },
  ): (() => void) => {
    const controller = new AbortController();
    const path =
      status === "running"
        ? "/workspace-sessions/stream?status=running"
        : "/workspace-sessions/stream";
    void (async () => {
      try {
        const res = await requestRawResponse(path, {
          method: "GET",
          headers: { Accept: "text/event-stream" },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          if (!controller.signal.aborted) handlers.onError?.();
          return;
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!controller.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            const dataLines = frame
              .split(/\r?\n/)
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).trim());
            if (!dataLines.length) continue;
            try {
              const parsed = JSON.parse(
                dataLines.join("\n"),
              ) as WorkspaceSessionsOverview;
              handlers.onSnapshot(parsed);
            } catch {
              // ignore malformed SSE frame
            }
          }
        }
        if (!controller.signal.aborted) handlers.onError?.();
      } catch {
        if (!controller.signal.aborted) handlers.onError?.();
      }
    })();
    return () => controller.abort();
  },
};
