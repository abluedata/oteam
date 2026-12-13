import type { Session } from "./sessionHelpers";

export interface CachedSessionPage {
  sessions: Session[];
  hasMore: boolean;
  limit: number;
}

const sessionPageCacheByAgent = new Map<string, CachedSessionPage>();

export function readCachedSessionPage(
  agentId: string | null,
): CachedSessionPage | undefined {
  return agentId ? sessionPageCacheByAgent.get(agentId) : undefined;
}

export function writeCachedSessionPage(
  agentId: string,
  page: CachedSessionPage,
): void {
  sessionPageCacheByAgent.set(agentId, page);
}

export function clearCachedSessionPages(): void {
  sessionPageCacheByAgent.clear();
}
