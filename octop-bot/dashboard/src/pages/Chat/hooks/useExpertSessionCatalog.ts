import { useCallback, useEffect, useMemo, useState } from "react";
import type { OctopAgent } from "../../../context/AgentContext";
import { isAgentChatReady } from "../../../utils/agentError";
import { fetchSessionsPage, sortSessions, type Session } from "./useSessions";

/** How many threads to scan per expert while the nav search box is active. */
const SEARCH_THREAD_LIMIT = 100;

/**
 * Session titles for experts other than the one already loaded in the chat
 * page. Used by search and by the independent, multi-expert conversation directory.
 */
export function useExpertSessionCatalog(
  agents: readonly OctopAgent[],
  enabled: boolean,
  skipAgentId?: string | null,
  pageLimit = SEARCH_THREAD_LIMIT,
  includeUnavailable = false,
) {
  const [byAgent, setByAgent] = useState<Record<string, Session[]>>({});
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const agentKey = useMemo(
    () =>
      agents
        .filter(
          (agent) =>
            agent.agent_id !== skipAgentId &&
            (includeUnavailable || isAgentChatReady(agent.state)),
        )
        .map((agent) => agent.agent_id)
        .sort()
        .join(","),
    [agents, skipAgentId, includeUnavailable],
  );

  useEffect(() => {
    if (!enabled || !agentKey) {
      setLoading(false);
      setHasMore(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const ids = agentKey.split(",").filter(Boolean);
    const entries: Record<string, Session[]> = {};
    let next = 0;
    let more = false;
    // A large team should not issue an unbounded number of simultaneous HTTP calls.
    const readNext = async () => {
      while (!cancelled && next < ids.length) {
        const id = ids[next++];
        try {
          const page = await fetchSessionsPage(id, pageLimit);
          more ||= page.hasMore;
          entries[id] = page.sessions;
        } catch {
          entries[id] = [];
        }
      }
    };
    void Promise.all(
      Array.from({ length: Math.min(4, ids.length) }, readNext),
    ).then(() => {
      if (cancelled) return;
      setByAgent(entries);
      setHasMore(more);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, agentKey, pageLimit]);

  const patch = useCallback(
    (agentId: string, updater: (prev: Session[]) => Session[]) => {
      setByAgent((prev) => ({
        ...prev,
        [agentId]: sortSessions(updater(prev[agentId] ?? [])),
      }));
    },
    [],
  );

  return { byAgent, loading, hasMore, patch };
}
