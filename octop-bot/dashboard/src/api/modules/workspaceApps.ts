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
export interface AppRecord {
  id: string;
  revision: number;
  data: AppRowData;
  updated_at: number;
}
export type AppOperation = { table: string } & (
  | { op: "list"; limit?: number; after?: string }
  | { op: "insert"; data: AppRowData }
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
    save: (id: string, html: string, expected: string) =>
      call<AppPage>(`${appPath(id)}/draft`, "PUT", { html, expected }),
    history: (id: string) => call<AppVersion[]>(`${appPath(id)}/versions`),
    change: (
      id: string,
      body: {
        action: AppAction;
        version: number;
        note?: string;
        expected?: string;
      },
    ) => call<WorkspaceApp>(`${appPath(id)}/actions`, "POST", body),
    remove: (id: string) => call<{ ok: boolean }>(appPath(id), "DELETE"),
    runtime: (id: string, version: number, action: AppOperation) =>
      call<AppResult>(`${appPath(id)}/runtime`, "POST", { version, action }),
    access: (id: string) => call<AppAccessInfo>(`${appPath(id)}/access`),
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
    readData: (id: string) =>
      call<{ content: string }>(`${appPath(id)}/document`),
    saveData: (id: string, content: string) =>
      call<{ content: string }>(`${appPath(id)}/document`, "PUT", { content }),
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
    feedback: (id: string, message: string) =>
      call<{ ok: boolean }>(`${sharePath(id)}/feedback`, "POST", { message }),
  };
}
export type WorkspaceAppsApi = ReturnType<typeof createWorkspaceAppsApi>;
