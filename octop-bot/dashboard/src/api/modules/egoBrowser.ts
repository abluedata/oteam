import { request } from "../request";

export type Access = "control" | "view" | "deny";
export interface EgoSession {
  session_id: string;
  page_id?: string;
  can_fill?: boolean;
  agent_id: string;
  thread_id: string;
  name: string;
  resource: string;
  control_epoch: number;
  state: "ready" | "manual" | "popup" | "paused";
  access: Exclude<Access, "deny">;
}
export type Catalog = {
  pages: {
    page_id: string;
    name: string;
    url: string;
    resource: string;
    access: Access;
    version: number;
    continuous?: boolean;
    autofill?: { configured: boolean; enabled: boolean } | null;
  }[];
  events: { action: string; status: string; created_at: string }[];
  can_manage: boolean;
};
export type Frame = { image: string; mime: "image/png" };
export type Control = "take" | "release" | "show";
const root = "/browser/ego";
const agentQuery = (agent_id: string) =>
  "?" + new URLSearchParams({ agent_id });
const binding = (id: string) => root + "/bindings/" + encodeURIComponent(id);
const credential = (agent: string, page: Catalog["pages"][number]) =>
  root + "/credentials/" + encodeURIComponent(page.page_id) + agentQuery(agent);
function write<T>(url: string, data: unknown, method = "POST") {
  return request<T>(url, { method, body: JSON.stringify(data) });
}
export const egoApi = {
  state: (
    agent_id: string,
    thread_id: string,
    signal: AbortSignal,
    discover: boolean,
  ) =>
    request<{ available: boolean; session: EgoSession | null }>(
      root +
        "/state?" +
        new URLSearchParams({
          agent_id,
          thread_id,
          discover: String(discover),
        }),
      { signal, cache: "no-store", priority: "low" },
    ),
  catalog: (agent: string) =>
    request<Catalog>(root + "/catalog" + agentQuery(agent), {
      cache: "no-store",
    }),
  saveCredential: (
    agent: string,
    page: Catalog["pages"][number],
    enabled: boolean,
    fields?: { username: string; password: string },
  ) =>
    write<void>(
      credential(agent, page),
      { version: page.version, enabled, ...fields },
      "PUT",
    ),
  forgetCredential: (agent: string, page: Catalog["pages"][number]) =>
    request<void>(credential(agent, page) + "&version=" + page.version, {
      method: "DELETE",
    }),
  fill: (s: EgoSession) =>
    write<{ filled: boolean }>(binding(s.session_id) + "/autofill", {
      control_epoch: s.control_epoch,
    }),
  frame: (id: string, signal: AbortSignal) =>
    request<Frame>(binding(id) + "/frame", { signal, cache: "no-store" }),
  control: (s: EgoSession, action: Control) =>
    write<EgoSession>(binding(s.session_id) + "/control", {
      action,
      control_epoch: s.control_epoch,
    }),
  grant: (agent_id: string, page: Catalog["pages"][number], access: Access) =>
    write(
      root + "/grants",
      {
        agent_id,
        page_id: page.page_id,
        access,
        ...(typeof page.continuous === "boolean" && {
          continuous: access === "control",
        }),
      },
      "PUT",
    ),
  page: (name: string, url: string, resource: string) =>
    write(root + "/pages", { name, url, resource }),
};
