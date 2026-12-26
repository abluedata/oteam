import { request, requestBlob, requestRawResponse } from "../request";
import i18n from "../../i18n";

import type { ExternalAgentId } from "./externalAgents";

export type LocalSessionProvider = "oteam" | "claude_code" | ExternalAgentId;

export type LocalSessionStatus = "running" | "idle" | "stopped";

export interface LocalSessionEngineInfo {
  provider: LocalSessionProvider;
  label: string;
  available: boolean;
  can_create: boolean;
  can_resume: boolean;
  default_model: string;
  models: string[];
  efforts: string[];
}

export interface LocalSessionSummary {
  session_key: string;
  pending_session_key?: string | null;
  provider: LocalSessionProvider;
  provider_label: string;
  native_id: string;
  agent_id: string | null;
  thread_id: string | null;
  workspace_id: string;
  workspace_name: string;
  workspace_path: string;
  cwd: string;
  branch: string | null;
  title: string;
  preview: string;
  model: string;
  effort?: string;
  status: LocalSessionStatus;
  is_turn_active: boolean;
  live_draft_preview: string;
  updated_at: number | null;
  can_resume: boolean;
  can_cancel: boolean;
}

export interface LocalSessionWorkspaceGroup {
  workspace_id: string;
  workspace_name: string;
  workspace_path: string;
  branch: string | null;
  is_registered: boolean;
  can_write?: boolean;
  is_worktree: boolean;
  parent_workspace_id: string | null;
  running_count: number;
  session_count: number;
  sessions: LocalSessionSummary[];
}

export interface LocalSessionsOverview {
  initialized?: boolean;
  selected_providers?: LocalSessionProvider[];
  selected_workspace_ids?: string[];
  recent: LocalSessionSummary[];
  workspaces: LocalSessionWorkspaceGroup[];
  engines: LocalSessionEngineInfo[];
  total_sessions: number;
  running_sessions: number;
}

export interface LocalSessionInitProviderOption {
  provider: LocalSessionProvider;
  label: string;
  available: boolean;
  session_count: number;
}

export interface LocalSessionInitWorkspaceOption {
  workspace_id: string;
  workspace_name: string;
  workspace_path: string;
  branch: string | null;
  is_registered: boolean;
  is_worktree: boolean;
  parent_workspace_id: string | null;
  session_count: number;
  providers: LocalSessionProvider[];
}

export interface LocalSessionInitOptions {
  initialized: boolean;
  selected_providers: LocalSessionProvider[];
  selected_workspace_ids: string[];
  providers: LocalSessionInitProviderOption[];
  workspaces: LocalSessionInitWorkspaceOption[];
}

export interface LocalSessionInitState {
  initialized: boolean;
  selected_providers: LocalSessionProvider[];
  selected_workspace_ids: string[];
}

export interface SaveLocalSessionInitRequest {
  providers?: LocalSessionProvider[];
  workspace_ids?: string[];
  reset?: boolean;
}

export interface LocalSessionActivity {
  tool_name?: string;
  id: string;
  kind: "text" | "thinking" | "tool";
  text?: string;
  title?: string;
  category?: "command" | "file" | "web" | "tool";
  status?: "running" | "completed" | "failed" | "unknown";
  input?: string;
  output?: string;
  files?: string[];
  additions?: number;
  deletions?: number;
}

export interface LocalSessionMessage {
  message_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  provider?: LocalSessionProvider | null;
  images?: LocalSessionImage[];
  activities?: LocalSessionActivity[];
  thinking: string;
  tool_summary: string;
  model: string;
  effort?: string;
  created_at: number | null;
  duration_ms?: number | null;
  context_tokens?: number | null;
  context_window?: number | null;
  cumulative_tokens?: number | null;
  step_count?: number;
  command_count?: number;
  tool_count?: number;
}

export interface LocalSessionDetail {
  session: LocalSessionSummary;
  messages: LocalSessionMessage[];
  has_more: boolean;
}

export interface LocalSessionImage {
  name: string;
  mime_type: string;
  data: string;
}

export interface CreateLocalSessionRequest {
  provider: LocalSessionProvider;
  workspace_id: string;
  workspace_path?: string | null;
  prompt: string;
  images?: LocalSessionImage[];
  model?: string | null;
  effort?: string | null;
}

export interface SendLocalSessionRequest {
  session_key: string;
  provider?: LocalSessionProvider | null;
  prompt: string;
  images?: LocalSessionImage[];
  model?: string | null;
  effort?: string | null;
}

export interface LocalSessionTurnAccepted {
  session_key: string;
  turn_id: string;
  session: LocalSessionSummary;
}

export interface LocalSessionTurnEvent {
  type:
    | "delta"
    | "thinking"
    | "tool"
    | "activity"
    | "snapshot"
    | "status"
    | "done"
    | "error";
  started_at?: number;
  prompt?: string;
  activity?: LocalSessionActivity;
  activities?: LocalSessionActivity[];
  text?: string;
  summary?: string;
  message?: string;
  session_key?: string;
  cancelled?: boolean;
}

function subscribeSse<T>(
  path: string,
  handlers: {
    onData: (payload: T) => void;
    onError?: () => void;
    onClose?: () => void;
  },
): () => void {
  const controller = new AbortController();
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
            handlers.onData(JSON.parse(dataLines.join("\n")) as T);
          } catch {
            // ignore malformed frame
          }
        }
      }
      if (!controller.signal.aborted) handlers.onClose?.();
    } catch {
      if (!controller.signal.aborted) handlers.onError?.();
    }
  })();
  return () => controller.abort();
}

// Check on every image send: a development backend may outlive frontend HMR.
async function requireImageSupport(
  images?: LocalSessionImage[],
): Promise<void> {
  if (!images?.length) return;
  try {
    const support = await request<{ supported: boolean }>(
      "/local-sessions/image-support",
    );
    if (support.supported === true) return;
  } catch {
    // Old backends silently ignore unknown images fields. Never send text alone.
  }
  throw new Error(
    i18n.t(
      "workspaceSessions.imageBackendUnavailable",
      "Cannot confirm backend image support. Check your connection and restart Oteam before retrying. Your image draft has been kept.",
    ),
  );
}

export function localSessionMediaEndpoint(
  sessionKey: string,
  filePath: string,
) {
  return `/local-sessions/media?session_key=${encodeURIComponent(
    sessionKey,
  )}&path=${encodeURIComponent(filePath)}`;
}

export const localSessionsApi = {
  list: (params?: {
    status?: "all" | "running";
    refreshEngines?: boolean;
    provider?: string;
    q?: string;
  }) => {
    const sp = new URLSearchParams();
    if (params?.refreshEngines) sp.set("refresh_engines", "true");
    if (params?.status && params.status !== "all") {
      sp.set("status", params.status);
    }
    if (params?.provider && params.provider !== "all") {
      sp.set("provider", params.provider);
    }
    if (params?.q?.trim()) {
      sp.set("q", params.q.trim());
    }
    const qs = sp.toString();
    return request<LocalSessionsOverview>(
      qs ? `/local-sessions?${qs}` : "/local-sessions",
    );
  },

  subscribe: (
    status: "all" | "running",
    handlers: {
      onSnapshot: (overview: LocalSessionsOverview) => void;
      onError?: () => void;
    },
    options?: { skipInitial?: boolean },
  ) => {
    const sp = new URLSearchParams();
    if (status === "running") sp.set("status", "running");
    if (options?.skipInitial) sp.set("skip_initial", "true");
    const qs = sp.toString();
    return subscribeSse<LocalSessionsOverview>(
      qs ? `/local-sessions/stream?${qs}` : "/local-sessions/stream",
      {
        onData: handlers.onSnapshot,
        onError: handlers.onError,
        onClose: handlers.onError,
      },
    );
  },

  detail: (sessionKey: string) =>
    request<LocalSessionDetail>(
      `/local-sessions/detail?session_key=${encodeURIComponent(sessionKey)}`,
    ),

  fetchMediaBlob: (sessionKey: string, filePath: string) =>
    requestBlob(localSessionMediaEndpoint(sessionKey, filePath)),

  create: async (body: CreateLocalSessionRequest) => {
    await requireImageSupport(body.images);
    return request<LocalSessionTurnAccepted>("/local-sessions/create", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  send: async (body: SendLocalSessionRequest) => {
    await requireImageSupport(body.images);
    return request<LocalSessionTurnAccepted>("/local-sessions/send", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  subscribeTurn: (
    sessionKey: string,
    handlers: {
      onEvent: (event: LocalSessionTurnEvent) => void;
      onError?: () => void;
      onClose?: () => void;
    },
  ) =>
    subscribeSse<LocalSessionTurnEvent>(
      `/local-sessions/turn-stream?session_key=${encodeURIComponent(
        sessionKey,
      )}`,
      {
        onData: handlers.onEvent,
        onError: handlers.onError,
        onClose: handlers.onClose,
      },
    ),

  cancel: (sessionKey: string) =>
    request<LocalSessionSummary>("/local-sessions/cancel", {
      method: "POST",
      body: JSON.stringify({ session_key: sessionKey }),
    }),

  getInitOptions: () =>
    request<LocalSessionInitOptions>("/local-sessions/init-options"),

  saveInit: (body: SaveLocalSessionInitRequest) =>
    request<LocalSessionInitState>("/local-sessions/init", {
      method: "POST",
      body: JSON.stringify(body),
    }),
};
