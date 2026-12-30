import type { UserSummaryDto } from "./users";

export type AppAudience = "internal" | "external";
export type AppTemplate =
  | "blank"
  | "release"
  | "radar"
  | "revenue"
  | "tracker"
  | "showcase"
  | "feedback"
  | "events";

export interface WorkspaceApp {
  id: string;
  title: string;
  author: string;
  brief: string | null;
  audience: AppAudience;
  template: AppTemplate;
  mine: boolean;
  workspace_id: string | null;
  file: string | null;
  version: number;
  pending_version: number;
  paused: boolean;
  created_at: number;
  updated_at: number;
}

export type AppReference = Pick<WorkspaceApp, "id" | "title">;

export interface AppSettings {
  who_creates: "members" | "admins";
  defaults: string[];
}

export interface AppCatalog {
  apps: WorkspaceApp[];
  timezone: string;
  admin: boolean;
  can_create: boolean;
  pins: string[];
  customized: boolean;
  settings: AppSettings;
}

export interface AppDraft {
  title: string;
  brief: string;
  audience: AppAudience;
  template: AppTemplate;
  html: string;
}

export interface AppPage {
  title: string;
  template: AppTemplate;
  html: string;
  version: number;
}

export interface AppVersion {
  version: number;
  decision: "pending" | "approved" | "withdrawn" | "returned";
  note: string;
  created_at: number;
}

export type AppAction =
  | "submit"
  | "approve"
  | "return"
  | "withdraw"
  | "pause"
  | "resume";

export interface AppEvent {
  id: string;
  message: string;
  created_at: number;
  resolved: boolean;
}

export type AppRowData = Record<string, unknown>;
export type BoardEntryData = {
  title: string;
  owner: string;
  due: string;
  done: boolean;
};
export interface AppRecord {
  id: string;
  revision: number;
  data: AppRowData;
  updated_at: number;
}
export type AppOperation = { table: string } & (
  | { op: "changes"; known?: Record<string, string> }
  | {
      op: "import";
      stamp: string;
      feed_stamps: Partial<Record<"source" | "events", string>>;
      records: BoardEntryData[];
    }
  | { op: "list"; limit?: number; after?: string }
  | {
      op: "insert";
      data: AppRowData;
      feed_stamp?: string;
      request_id?: string;
      recover_only?: boolean;
    }
  | { op: "update"; id: string; revision: number; data: AppRowData }
  | { op: "delete"; id: string; revision: number }
  | { op: "summary"; field: string }
);
export interface AppResult {
  rows: AppRecord[];
  cursor?: string | null;
  writable: boolean;
  agent: boolean;
  summary?: { count: number; sum: number } | null;
  changes?: {
    checked_at?: number;
    stamps: Record<string, string>;
    tables?: Record<string, AppRecord[]> | null;
    sync: { status: string; last_run: number } | null;
  } | null;
}
export interface AppPolicy {
  revision: number;
  members: "none" | "read" | "write";
  readers: string[];
  writers: string[];
  url: string;
  agent: boolean;
  ingest: boolean;
  interval_minutes: number;
}
export interface AppAccessInfo extends AppPolicy {
  has_token: boolean;
  token_unavailable?: boolean;
  last_run: number;
  last_status: string;
}
export type AppExpert = { id: string; name: string };

export type AppRequest = <T>(
  path: string,
  method?: "GET" | "POST" | "PUT" | "DELETE",
  body?: unknown,
) => Promise<T>;

const base = "/workspace-apps";
const appPath = (id: string) => `${base}/${encodeURIComponent(id)}`;
const sharePath = (id: string) => `/shares/apps/${encodeURIComponent(id)}`;

// Leave time for the server's 120 s expert limit and 15 s source refresh.
export function appTimeoutMs(path: string) {
  return path.endsWith("/ask") ? 130_000 : 20_000;
}

export function appRequestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

export function createWorkspaceAppsApi(call: AppRequest, host: string) {
  return {
    list: () => call<AppCatalog>(base),
    create: (draft: AppDraft) => call<WorkspaceApp>(base, "POST", draft),
    settings: (settings: AppSettings) =>
      call<AppCatalog>(`${base}/settings`, "PUT", settings),
    pins: (pins: string[] | null) =>
      call<AppCatalog>(`${base}/pins`, "PUT", { pins }),
    prepare: (id: string) =>
      call<WorkspaceApp>(`${appPath(id)}/session`, "POST"),
    page: (id: string, version?: number) =>
      call<AppPage>(
        `${appPath(id)}/page${
          version === undefined ? "" : "?version=" + version
        }`,
      ),
    save: (id: string, html: string, expected: string | null) =>
      call<AppPage>(`${appPath(id)}/draft`, "PUT", { html, expected }),
    history: (id: string) => call<AppVersion[]>(`${appPath(id)}/versions`),
    change: (
      id: string,
      body: {
        action: AppAction;
        version: number;
        policy_revision?: number;
        note?: string;
        expected?: string;
      },
    ) => call<WorkspaceApp>(`${appPath(id)}/actions`, "POST", body),
    remove: (id: string) => call<{ ok: boolean }>(appPath(id), "DELETE"),
    runtime: (id: string, version: number, action: AppOperation) =>
      call<AppResult>(`${appPath(id)}/runtime`, "POST", { version, action }),
    check: (id: string, version: number) =>
      call<Pick<AppResult, "agent" | "writable">>(
        `${appPath(id)}/runtime`,
        "POST",
        { version, action: { op: "check" } },
      ),
    access: (id: string) => call<AppAccessInfo>(`${appPath(id)}/access`),
    accountOptions: async () =>
      (await call<UserSummaryDto[]>("/users"))
        .filter((user) => !user.disabled)
        .map(({ username, display_name }) => ({ username, display_name })),
    configure: (id: string, body: AppPolicy & { token?: string }) =>
      call<AppAccessInfo>(`${appPath(id)}/access`, "PUT", body),
    sync: (id: string, version: number) =>
      call<{ ok: boolean }>(`${appPath(id)}/sync`, "POST", { version }),
    experts: (id: string, version: number) =>
      call<AppExpert[]>(`${appPath(id)}/experts?version=${version}`),
    ask: (id: string, version: number, agent_id: string, prompt: string) =>
      call<{ text: string }>(`${appPath(id)}/ask`, "POST", {
        version,
        agent_id,
        prompt,
      }),
    ingestUrl: (id: string) => `${host}/api${appPath(id)}/ingest`,
    readData: (id: string, version?: number) =>
      call<{ content: string }>(
        `${appPath(id)}/document${version ? "?version=" + version : ""}`,
      ),
    saveData: (
      id: string,
      content: string,
      expected?: string,
      version?: number,
    ) =>
      call<{ content: string }>(`${appPath(id)}/document`, "PUT", {
        content,
        expected,
        version,
      }),
    events: (id: string, resolved: boolean) =>
      call<AppEvent[]>(`${appPath(id)}/events?resolved=${resolved}`),
    resolve: (id: string, eventId: string, resolved: boolean) =>
      call<{ ok: boolean }>(
        `${appPath(id)}/events/${encodeURIComponent(eventId)}`,
        "PUT",
        { resolved },
      ),
    eventUrl: (id: string) => `${host}/api${appPath(id)}/events`,
    shareUrl: (id: string, audience: AppAudience) =>
      audience === "internal"
        ? `${host}/sessions?apps=${encodeURIComponent(id)}`
        : `${host}/share/apps/${encodeURIComponent(id)}`,
    publicPage: (id: string) => call<AppPage>(sharePath(id)),
    feedback: (
      id: string,
      message: string,
      request_id: string,
      version: number,
    ) =>
      call<{ ok: boolean }>(`${sharePath(id)}/feedback`, "POST", {
        message,
        request_id,
        version,
      }),
  };
}
export type WorkspaceAppsApi = ReturnType<typeof createWorkspaceAppsApi>;
