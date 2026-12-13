import type {
  LocalSessionDetail,
  LocalSessionsOverview,
} from "../../api/modules/localSessions";
import type { StandaloneWorkspaceGitStatus } from "../../api/modules/workspaces";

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
    const token = window.localStorage.getItem("auth_token") ?? "";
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
