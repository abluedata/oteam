import type {
  CreateLocalSessionRequest,
  LocalSessionDetail,
  LocalSessionEngineInfo,
  LocalSessionMessage,
  LocalSessionProvider,
  LocalSessionsOverview,
  LocalSessionSummary,
  LocalSessionTurnAccepted,
  SendLocalSessionRequest,
} from "@dashboard/api/modules/localSessions";
import type {
  RepoGrantItem,
  RepoGrantsOverview,
  RepoRevokeReceipt,
  RepoWriteRecord,
  WritePermissionRequest,
} from "@dashboard/api/modules/octopBot/controlledGoals";
import type {
  StandaloneWorkspaceFilesResponse,
  StandaloneWorkspaceGitDiff,
  StandaloneWorkspaceGitStatus,
  StandaloneWorkspaceItem,
  StandaloneWorkspaceListResponse,
} from "@dashboard/api/modules/workspaces";
import { normalizeServerUrl } from "../storage/serverConfig";
import { responseError } from "@dashboard/api/responseError";
import {
  appTimeoutMs,
  createWorkspaceAppsApi,
  type WorkspaceAppsApi,
} from "@dashboard/api/modules/workspaceApps";

export type {
  CreateLocalSessionRequest,
  LocalSessionDetail,
  LocalSessionEngineInfo,
  LocalSessionMessage,
  LocalSessionProvider,
  LocalSessionsOverview,
  LocalSessionSummary,
  LocalSessionTurnAccepted,
  RepoGrantItem,
  RepoGrantsOverview,
  RepoRevokeReceipt,
  RepoWriteRecord,
  SendLocalSessionRequest,
  StandaloneWorkspaceFilesResponse,
  StandaloneWorkspaceGitDiff,
  StandaloneWorkspaceGitStatus,
  StandaloneWorkspaceItem,
  StandaloneWorkspaceListResponse,
  WritePermissionRequest,
};

export interface MobilePublishGoalPayload {
  goal: string;
  sourceIds: string[];
  sourcePermissions: Record<string, "read" | "write">;
  visibility: "private" | "workspace";
  prototypeFirst: boolean;
}

export interface MobileV1Api {
  apps: WorkspaceAppsApi;
  listLocalSessions: (
    status?: "all" | "running",
  ) => Promise<LocalSessionsOverview>;
  getLocalSessionDetail: (sessionKey: string) => Promise<LocalSessionDetail>;
  sendLocalSession: (
    body: SendLocalSessionRequest,
  ) => Promise<LocalSessionTurnAccepted>;
  createLocalSession: (
    body: CreateLocalSessionRequest,
  ) => Promise<LocalSessionTurnAccepted>;
  cancelLocalSession: (sessionKey: string) => Promise<LocalSessionSummary>;
  listWorkspaces: () => Promise<StandaloneWorkspaceListResponse>;
  listWorkspaceFiles: (
    workspaceId: string,
    path?: string,
    query?: string,
  ) => Promise<StandaloneWorkspaceFilesResponse>;
  readWorkspaceFileText: (
    workspaceId: string,
    path: string,
  ) => Promise<{ text: string; binary: boolean }>;
  getWorkspaceGitStatus: (
    workspaceId: string,
  ) => Promise<StandaloneWorkspaceGitStatus>;
  getWorkspaceGitDiff: (
    workspaceId: string,
    path: string,
    staged?: boolean,
  ) => Promise<StandaloneWorkspaceGitDiff>;
  getGoalRepoGrants: (groupId: string) => Promise<RepoGrantsOverview>;
  revokeGoalRepoWrite: (
    groupId: string,
    sourceId: string,
  ) => Promise<RepoRevokeReceipt>;
  decideGoalWriteRequest: (
    groupId: string,
    requestId: string,
    approve: boolean,
  ) => Promise<WritePermissionRequest>;
  publishControlledGoal: (
    payload: MobilePublishGoalPayload,
  ) => Promise<{ target_id: string }>;
}

const enc = encodeURIComponent;

async function reqJson<T>(
  serverUrl: string,
  token: string,
  path: string,
  options: {
    method?: string;
    body?: unknown;
    timeoutMs?: number;
    structuredErrors?: boolean;
  } = {},
): Promise<T> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) throw new Error("请先填写 Oteam 服务地址");
  const controller = new AbortController();
  const timer = window.setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? 15000,
  );
  try {
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
    };
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const resp = await fetch(`${base}/api${path}`, {
      method: options.method ?? "GET",
      headers,
      cache: "no-store",
      signal: controller.signal,
      body:
        options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    if (!resp.ok && options.structuredErrors) throw await responseError(resp);
    const text = await resp.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!resp.ok) {
      const msg =
        (data as { error?: { message?: string }; detail?: string; message?: string } | null)
          ?.error?.message ||
        (data as { detail?: string } | null)?.detail ||
        (data as { message?: string } | null)?.message ||
        `HTTP ${resp.status}`;
      const err = new Error(msg) as Error & { status?: number };
      err.status = resp.status;
      throw err;
    }
    return data as T;
  } finally {
    window.clearTimeout(timer);
  }
}

export function createAccountV1Api(
  serverUrl: string,
  token: string,
): MobileV1Api {
  return {
    apps: createWorkspaceAppsApi(
      (path, method, body) =>
        reqJson(serverUrl, token, path, {
          method,
          body,
          structuredErrors: true,
          timeoutMs: appTimeoutMs(path),
        }),
      normalizeServerUrl(serverUrl),
    ),
    listLocalSessions: (status = "all") =>
      reqJson<LocalSessionsOverview>(
        serverUrl,
        token,
        status === "running"
          ? "/local-sessions?status=running"
          : "/local-sessions",
      ),
    getLocalSessionDetail: (sessionKey) =>
      reqJson<LocalSessionDetail>(
        serverUrl,
        token,
        `/local-sessions/detail?session_key=${enc(sessionKey)}`,
      ),
    sendLocalSession: (body) =>
      reqJson<LocalSessionTurnAccepted>(
        serverUrl,
        token,
        "/local-sessions/send",
        { method: "POST", body },
      ),
    createLocalSession: (body) =>
      reqJson<LocalSessionTurnAccepted>(
        serverUrl,
        token,
        "/local-sessions/create",
        { method: "POST", body },
      ),
    cancelLocalSession: (sessionKey) =>
      reqJson<LocalSessionSummary>(
        serverUrl,
        token,
        "/local-sessions/cancel",
        { method: "POST", body: { session_key: sessionKey } },
      ),
    listWorkspaces: () =>
      reqJson<StandaloneWorkspaceListResponse>(serverUrl, token, "/workspaces"),
    listWorkspaceFiles: (workspaceId, path = ".", query = "") => {
      const sp = new URLSearchParams({ path });
      if (query.trim()) sp.set("q", query.trim());
      return reqJson<StandaloneWorkspaceFilesResponse>(
        serverUrl,
        token,
        `/workspaces/${enc(workspaceId)}/files?${sp.toString()}`,
      );
    },
    async readWorkspaceFileText(workspaceId, path) {
      const base = normalizeServerUrl(serverUrl);
      const resp = await fetch(
        `${base}/api/workspaces/${enc(workspaceId)}/file?path=${enc(path)}&inline=true`,
        {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        },
      );
      if (!resp.ok) throw new Error(`读取文件失败 (HTTP ${resp.status})`);
      const buf = await resp.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const sampleLen = Math.min(bytes.length, 8192);
      for (let i = 0; i < sampleLen; i++) {
        if (bytes[i] === 0) return { text: "", binary: true };
      }
      return {
        text: new TextDecoder("utf-8", { fatal: false }).decode(bytes),
        binary: false,
      };
    },
    getWorkspaceGitStatus: (workspaceId) =>
      reqJson<StandaloneWorkspaceGitStatus>(
        serverUrl,
        token,
        `/workspaces/${enc(workspaceId)}/git/status`,
      ),
    getWorkspaceGitDiff: (workspaceId, path, staged = false) =>
      reqJson<StandaloneWorkspaceGitDiff>(
        serverUrl,
        token,
        `/workspaces/${enc(workspaceId)}/git/diff?path=${enc(path)}&staged=${staged ? "true" : "false"}`,
      ),
    getGoalRepoGrants: (groupId) =>
      reqJson<RepoGrantsOverview>(
        serverUrl,
        token,
        `/organization/goals/${enc(groupId)}/resources`,
      ),
    revokeGoalRepoWrite: (groupId, sourceId) =>
      reqJson<RepoRevokeReceipt>(
        serverUrl,
        token,
        `/organization/goals/${enc(groupId)}/resources/${enc(sourceId)}/revoke-write`,
        { method: "POST", body: { revoke_read: false } },
      ),
    decideGoalWriteRequest: (groupId, requestId, approve) =>
      reqJson<WritePermissionRequest>(
        serverUrl,
        token,
        `/organization/goals/${enc(groupId)}/write-requests/${enc(requestId)}`,
        { method: "POST", body: { approve } },
      ),
    publishControlledGoal: (payload) => {
      const perms = Object.fromEntries(
        Object.entries(payload.sourcePermissions).filter(
          ([id, act]) => payload.sourceIds.includes(id) && act === "write",
        ),
      );
      return reqJson<{ target_id: string }>(
        serverUrl,
        token,
        "/organization/goals",
        {
          method: "POST",
          body: {
            command_id: `cmd-mobile-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            project_id: "default",
            intent: {
              goal: payload.goal.trim(),
              mode: "auto",
              visibility: payload.visibility,
              prototype_first: payload.prototypeFirst,
              source_ids: payload.sourceIds,
              ...(Object.keys(perms).length > 0
                ? { source_permissions: perms }
                : {}),
            },
          },
        },
      );
    },
  };
}
