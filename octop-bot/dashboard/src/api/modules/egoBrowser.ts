import { request } from "../request";

export type Access = "control" | "view" | "deny";
export interface EgoSession {
  session_id: string;
  agent_id: string;
  thread_id: string;
  page_id: string;
  name: string;
  control_epoch: number;
  page_revision: number;
  state:
    | "ready"
    | "starting"
    | "confirm"
    | "manual"
    | "paused"
    | "login"
    | "ended";
  resource?: string;
  allow_vision?: boolean;
  error?: string;
  tab_id?: string;
  access: Exclude<Access, "deny">;
  next_step?: string;
  step_kind?: string;
  review_steps?: number | null;
}
export type Step = {
  kind:
    | "open"
    | "login"
    | "locate"
    | "confirm"
    | "activate"
    | "bind"
    | "menu"
    | "wait";
  value: string;
};
export type Shortcut = {
  shortcut_id: string;
  name: string;
  page_id: string;
  version: number;
  steps: Step[];
};
export type Catalog = {
  pages: {
    page_id: string;
    name: string;
    url: string;
    resource: string;
    access: Access;
  }[];
  shortcuts: Shortcut[];
  events: { action: string; status: string; created_at: string }[];
  can_manage: boolean;
};
export type Frame = {
  image: string;
  mime: string;
  width: number;
  height: number;
  frame_id: string;
};
export type Control =
  | "advance"
  | "take"
  | "release"
  | "end"
  | "confirm"
  | "cancel"
  | "keep";
export type ManualInput =
  | { op: "click"; x: number; y: number }
  | { op: "scroll"; delta_y: number }
  | { op: "key"; key: string }
  | { op: "text"; text: string };
const root = "/browser/ego";
const agentQuery = (agent_id: string) =>
  "?" + new URLSearchParams({ agent_id });
const binding = (id: string) => root + "/bindings/" + encodeURIComponent(id);
function write<T>(url: string, data: unknown, method = "POST") {
  return request<T>(url, { method, body: JSON.stringify(data) });
}
export const egoApi = {
  state: (agent_id: string, thread_id: string, signal: AbortSignal) =>
    request<{ available: boolean; session: EgoSession | null }>(
      root + "/state?" + new URLSearchParams({ agent_id, thread_id }),
      { signal },
    ),
  catalog: (agent: string) =>
    request<Catalog>(root + "/catalog" + agentQuery(agent)),
  start: (
    agent_id: string,
    thread_id: string,
    page_id: string,
    shortcut_id?: string,
  ) =>
    write<EgoSession>(root + "/bindings", {
      agent_id,
      thread_id,
      page_id,
      shortcut_id,
    }),
  dockLogin: (
    s: EgoSession,
    bounds: { left: number; top: number; width: number; height: number },
  ) =>
    write<EgoSession>(binding(s.session_id) + "/login-window", {
      control_epoch: s.control_epoch,
      ...bounds,
    }),
  frame: (id: string, signal: AbortSignal) =>
    request<Frame>(binding(id) + "/frame", { signal, cache: "no-store" }),
  vision: (s: EgoSession, allow_vision: boolean) =>
    write<EgoSession>(binding(s.session_id) + "/control", {
      action: "vision",
      control_epoch: s.control_epoch,
      allow_vision,
    }),
  control: (s: EgoSession, action: Control) =>
    write<EgoSession>(binding(s.session_id) + "/control", {
      action,
      control_epoch: s.control_epoch,
    }),
  input: (s: EgoSession, frame_id: string, input: ManualInput) =>
    write<EgoSession>(binding(s.session_id) + "/actions", {
      ...input,
      action_id: crypto.getRandomValues(new Uint32Array(4)).join("-"),
      frame_id,
      control_epoch: s.control_epoch,
      page_revision: s.page_revision,
    }),
  grant: (agent_id: string, page_id: string, access: Access) =>
    write(root + "/grants", { agent_id, page_id, access }, "PUT"),
  page: (name: string, url: string, resource: string) =>
    write(root + "/pages", { name, url, resource }),
  save: (
    agent: string,
    { name, page_id, steps, shortcut_id, version }: Shortcut,
  ) =>
    write(
      root +
        "/shortcuts" +
        (shortcut_id ? "/" + encodeURIComponent(shortcut_id) : "") +
        agentQuery(agent),
      { name, page_id, steps, ...(shortcut_id ? { version } : {}) },
      shortcut_id ? "PUT" : "POST",
    ),
  remove: (agent: string, s: Shortcut) =>
    request(
      root +
        "/shortcuts/" +
        encodeURIComponent(s.shortcut_id) +
        agentQuery(agent) +
        "&version=" +
        s.version,
      { method: "DELETE" },
    ),
};
export function versions(agent: string, id: string) {
  return request<Shortcut[]>(
    root +
      "/shortcuts/" +
      encodeURIComponent(id) +
      "/versions" +
      agentQuery(agent),
  );
}
