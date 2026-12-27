import type {
  LocalSessionDetail,
  LocalSessionMessage,
  LocalSessionsOverview,
} from "../../api/modules/localSessions";
import type { StandaloneWorkspaceGitStatus } from "../../api/modules/workspaces";
import { getAuthToken } from "../../api/request";

const DETAIL_CACHE_LIMIT = 32;
const GIT_STATUS_TTL_MS = 15_000;

interface TimedEntry<T> {
  value: T;
  ts: number;
}

const overviewCache = new Map<string, LocalSessionsOverview>();
const detailCache = new Map<string, LocalSessionDetail>();
const gitStatusCache = new Map<
  string,
  TimedEntry<StandaloneWorkspaceGitStatus>
>();

function authScope(): string {
  try {
    const token = getAuthToken();
    return token.slice(-16);
  } catch {
    return "";
  }
}

export function getCachedOverview(
  statusFilter: string,
): LocalSessionsOverview | null {
  return overviewCache.get(`${authScope()}:${statusFilter}`) ?? null;
}

export function setCachedOverview(
  statusFilter: string,
  overview: LocalSessionsOverview,
): void {
  overviewCache.set(`${authScope()}:${statusFilter}`, overview);
}

export function getCachedSessionDetail(
  sessionKey: string,
): LocalSessionDetail | null {
  const key = `${authScope()}:${sessionKey}`;
  const hit = detailCache.get(key);
  if (!hit) return null;
  detailCache.delete(key);
  detailCache.set(key, hit);
  return hit;
}

// Antigravity can replay only the text portion of a media turn.
export function restoreSessionHistory(
  sessionKey: string,
  detail: LocalSessionDetail,
): LocalSessionDetail {
  const previous =
    getCachedSessionDetail(sessionKey) ??
    (detail.session.pending_session_key &&
      getCachedSessionDetail(detail.session.pending_session_key)) ??
    getCachedSessionDetail(detail.session.session_key);
  if (!previous) return detail;
  // Native history may lag the accepted prompt or omit a busy chain member.
  const prior = previous.messages;
  if (
    detail.session.is_turn_active &&
    prior.at(-1)?.message_id.startsWith("optimistic-")
  ) {
    const incoming = detail.messages;
    const prompt = prior.at(-1)!;
    const lastUser = [...incoming].reverse().find((row) => row.role === "user");
    if (
      incoming.length < prior.length ||
      !prior
        .slice(0, -1)
        .every(
          (row, i) =>
            row.message_id === incoming[i]?.message_id &&
            row.provider === incoming[i]?.provider,
        ) ||
      !lastUser ||
      lastUser.content.trim() !== prompt.content.trim()
    ) {
      return { ...detail, messages: prior };
    }
  }
  if (
    detail.session.provider !== "antigravity" &&
    !detail.messages.some((m) => m.provider === "antigravity")
  )
    return detail;
  const users = previous.messages.filter((m) => m.role === "user");
  let index = 0;
  const messages = detail.messages.map((message) => {
    if (message.role !== "user") return message;
    const sent = users[index++];
    if (
      !sent?.images?.length ||
      message.images?.length ||
      (message.provider && message.provider !== "antigravity")
    )
      return message;
    const prompt = sent.content.trim();
    const replay = message.content.trim();
    if (prompt ? replay !== prompt : replay !== "" && replay !== "[image]")
      return message;
    return {
      ...message,
      content: sent.content,
      images: sent.images,
      created_at: sent.created_at,
    };
  });
  for (const pending of users.slice(index)) {
    if (pending.images?.length) messages.push(pending);
  }
  return { ...detail, messages };
}

export function rememberAcceptedTurn(
  detail: LocalSessionDetail,
  sent: LocalSessionMessage,
): void {
  if (detail.session.provider === "oteam") return;
  setCachedSessionDetail(detail.session.session_key, {
    ...detail,
    messages: [...detail.messages, sent],
  });
}

export function setCachedSessionDetail(
  sessionKey: string,
  detail: LocalSessionDetail,
): void {
  const key = `${authScope()}:${sessionKey}`;
  if (detailCache.has(key)) detailCache.delete(key);
  detailCache.set(key, detail);
  while (detailCache.size > DETAIL_CACHE_LIMIT) {
    const oldest = detailCache.keys().next().value;
    if (oldest === undefined) break;
    detailCache.delete(oldest);
  }
}

export function getCachedGitStatus(
  workspaceId: string,
): StandaloneWorkspaceGitStatus | null {
  const entry = gitStatusCache.get(`${authScope()}:${workspaceId}`);
  if (!entry) return null;
  if (Date.now() - entry.ts > GIT_STATUS_TTL_MS) {
    return null;
  }
  return entry.value;
}

export function setCachedGitStatus(
  workspaceId: string,
  status: StandaloneWorkspaceGitStatus,
): void {
  gitStatusCache.set(`${authScope()}:${workspaceId}`, {
    value: status,
    ts: Date.now(),
  });
}

export function clearSessionCaches(): void {
  overviewCache.clear();
  detailCache.clear();
  gitStatusCache.clear();
}
