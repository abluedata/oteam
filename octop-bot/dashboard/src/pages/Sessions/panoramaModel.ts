import type { LocalSessionSummary } from "../../api/modules/localSessions";
import type { OctopThread } from "../../api/modules/octopThreads";

export type PanoramaStatus = "waiting" | "running" | "stopped" | "idle";
export type PanoramaOwner = "me" | "other" | "local";
export type PanoramaRow = {
  id: string;
  agentId: string | null;
  threadId: string | null;
  title: string;
  kind: "session" | "chat" | "linked";
  owner: PanoramaOwner;
  status: PanoramaStatus;
  engine: string;
  updated: number | null;
  started: number | null;
  workspace: string;
  href: string;
  chatHref?: string;
};
export type PanoramaFilters = {
  owner: "" | PanoramaOwner;
  query: string;
  days: number;
  engine: string;
  status: "" | PanoramaStatus;
  includeChats: boolean;
};

export function localPanoramaRow(s: LocalSessionSummary): PanoramaRow {
  return {
    id: "local:" + s.session_key,
    agentId: s.agent_id,
    threadId: s.thread_id,
    title: s.title,
    kind: "session",
    owner: "local",
    status: s.is_turn_active
      ? "running"
      : s.status === "stopped"
      ? "stopped"
      : "idle",
    engine: [s.provider_label, s.model, s.effort].filter(Boolean).join(" · "),
    updated: s.updated_at,
    started: null,
    workspace: s.workspace_name,
    href: "/sessions/s/" + encodeURIComponent(s.session_key),
  };
}
export function chatPanoramaRow(agentId: string, s: OctopThread): PanoramaRow {
  return {
    id: "chat:" + JSON.stringify([agentId, s.thread_id]),
    agentId,
    threadId: s.thread_id,
    title: s.title || "",
    kind: "chat",
    owner: s.owned === false ? "other" : "me",
    status: s.awaiting_user ? "waiting" : s.turn_active ? "running" : "idle",
    engine: [s.model_ref, s.reasoning_effort].filter(Boolean).join(" · "),
    updated: s.last_active || null,
    started: s.created_at || null,
    workspace: "",
    href:
      "/chat/" +
      encodeURIComponent(agentId) +
      "/" +
      encodeURIComponent(s.thread_id),
  };
}
function relationKey(row: PanoramaRow) {
  return row.agentId && row.threadId
    ? JSON.stringify([row.agentId, row.threadId])
    : null;
}
export function mergePanoramaRows(
  local: PanoramaRow[],
  chats: PanoramaRow[],
): PanoramaRow[] {
  const lookup = new Map(chats.map((row) => [relationKey(row), row]));
  const used = new Set<string>();
  const linked = local.map((row): PanoramaRow => {
    const key = relationKey(row);
    const chat = key && lookup.get(key);
    if (!chat) return row;
    used.add(chat.id);
    return {
      ...row,
      kind: "linked",
      owner: chat.owner,
      status:
        chat.status === "waiting" || chat.status === "running"
          ? chat.status
          : row.status,
      started: chat.started,
      updated: Math.max(row.updated ?? 0, chat.updated ?? 0) || null,
      chatHref: chat.href,
    };
  });
  return [...linked, ...chats.filter((row) => !used.has(row.id))];
}
export function filterPanoramaRows(
  rows: PanoramaRow[],
  filters: PanoramaFilters,
  names: ReadonlyMap<string, string>,
  now = Date.now() / 1000,
): PanoramaRow[] {
  const q = filters.query.trim().toLocaleLowerCase();
  const today = new Date(now * 1000);
  today.setHours(0, 0, 0, 0);
  const cutoff =
    filters.days === 1 ? today.getTime() / 1000 : now - filters.days * 86400;
  return rows
    .filter(
      (row) =>
        (filters.includeChats || row.kind !== "chat") &&
        (!filters.owner || row.owner === filters.owner) &&
        (!filters.days || (row.updated !== null && row.updated >= cutoff)) &&
        (!filters.engine || row.engine === filters.engine) &&
        (!filters.status || row.status === filters.status) &&
        (!q ||
          [
            row.title,
            row.engine,
            row.workspace,
            names.get(row.agentId ?? ""),
          ].some((field) => field?.toLocaleLowerCase().includes(q))),
    )
    .sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
}
