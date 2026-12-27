import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { deleteConversation } from "../utils/deleteConversation";
import {
  normalizeThreadArtifacts,
  octopThreadsApi,
  type ThreadArtifact,
} from "../../../api/modules/octopThreads";
import type { HitlSessionPolicy } from "../../../api/types/hitl";
import * as chatStore from "./chatStore";
import { onSessionEvent } from "./chatStore";
import { formatThreadTitle } from "../utils/threadTitle";
import { parseHitlSessionPolicy } from "../utils/hitlSessionPolicy";
import {
  clearCachedSessionPages,
  readCachedSessionPage,
  writeCachedSessionPage,
} from "./sessionPageCache";

import { sortSessions, toSession, type Session } from "./sessionHelpers";

export {
  pickPreferredSession,
  sortSessions,
  toSession,
  type Session,
} from "./sessionHelpers";

/** Result of probing whether a thread exists for the current agent. */
export type ThreadProbeResult = "found" | "missing" | "unknown";

/** Update one thread already held in the chat session store. */
export function patchStoredSession(id: string, patch: Partial<Session>) {
  setModuleSessions((prev) =>
    prev.map((session) =>
      session.id === id ? { ...session, ...patch } : session,
    ),
  );
}

let _sessions: Session[] = [];
let _loading = true;
let _hasMore = false;
let _loadingMore = false;
export const SESSION_PAGE_SIZE = 10;
let _storeAgentId: string | null = null;
const _loadedLimitByAgent = new Map<string, number>();
const _listeners = new Set<() => void>();

/** Thread ids mid-create; stale-thread redirect must ignore these until listed. */
const _pendingThreadIds = new Set<string>();

export function markPendingThread(threadId: string) {
  _pendingThreadIds.add(threadId);
}

export function clearPendingThread(threadId: string) {
  _pendingThreadIds.delete(threadId);
}

/** Patch HITL bypass for one thread in the module session store. */
export function syncSessionHitlPolicy(
  threadId: string,
  policy: HitlSessionPolicy | null | undefined,
) {
  if (!threadId) return;
  const nextPolicy = policy ? parseHitlSessionPolicy(policy) : null;
  setModuleSessions((prev) => {
    const idx = prev.findIndex((s) => s.id === threadId);
    if (idx < 0) return prev;
    const current = prev[idx];
    const currentPolicy = current.hitlPolicy ?? null;
    if (
      (currentPolicy?.mode ?? "ask") === (nextPolicy?.mode ?? "ask") &&
      JSON.stringify(currentPolicy?.tools ?? []) ===
        JSON.stringify(nextPolicy?.tools ?? [])
    ) {
      return prev;
    }
    const next = [...prev];
    next[idx] = { ...current, hitlPolicy: nextPolicy };
    return next;
  });
}

/** Patch the managed agent's session mode for one thread. */
export function syncSessionMode(
  threadId: string,
  mode: string | null | undefined,
) {
  if (!threadId) return;
  const nextMode = mode?.trim() || null;
  setModuleSessions((prev) => {
    const idx = prev.findIndex((s) => s.id === threadId);
    if (idx < 0) return prev;
    if ((prev[idx].sessionMode ?? null) === nextMode) return prev;
    const next = [...prev];
    next[idx] = { ...prev[idx], sessionMode: nextMode };
    return next;
  });
}

/** Patch conversation-mode fields for one thread in the module session store. */
export function syncSessionConversationMode(
  threadId: string,
  conversationMode: "ask" | "plan" | "craft" | null | undefined,
  pendingPlanPath: string | null | undefined,
) {
  if (!threadId) return;
  const mode = conversationMode ?? null;
  const path = (pendingPlanPath || "").trim() || null;
  setModuleSessions((prev) => {
    const idx = prev.findIndex((s) => s.id === threadId);
    if (idx < 0) return prev;
    const current = prev[idx];
    if (
      (current.conversationMode ?? null) === mode &&
      (current.pendingPlanPath ?? null) === path
    ) {
      return prev;
    }
    const next = [...prev];
    next[idx] = { ...current, conversationMode: mode, pendingPlanPath: path };
    return next;
  });
}

/** Patch artifacts for one thread in the module session store. */
export function syncSessionArtifacts(
  threadId: string,
  artifacts: ThreadArtifact[],
) {
  if (!threadId) return;
  const normalized = normalizeThreadArtifacts(artifacts);
  setModuleSessions((prev) => {
    const idx = prev.findIndex((s) => s.id === threadId);
    if (idx < 0) return prev;
    const current = prev[idx].artifacts ?? [];
    if (
      current.length === normalized.length &&
      current.every(
        (p, i) =>
          p.path === normalized[i]?.path &&
          (p.agent_id || "") === (normalized[i]?.agent_id || ""),
      )
    ) {
      return prev;
    }
    const next = [...prev];
    next[idx] = { ...next[idx], artifacts: normalized };
    return next;
  });
}

/** Fetch thread artifacts from history API and sync into the session store. */
export async function fetchAndSyncSessionArtifacts(
  agentId: string,
  threadId: string,
): Promise<ThreadArtifact[]> {
  if (!agentId || !threadId) return [];
  try {
    const history = await octopThreadsApi.history(agentId, threadId, {
      limit: 1,
      offset: 0,
    });
    const artifacts = normalizeThreadArtifacts(
      history.artifacts,
      agentId,
      history.artifact_refs,
    );
    syncSessionArtifacts(threadId, artifacts);
    return artifacts;
  } catch {
    return [];
  }
}

export function isPendingThread(threadId: string): boolean {
  return threadId === "__pending__" || _pendingThreadIds.has(threadId);
}

function notifyListeners() {
  for (const cb of _listeners) cb();
}

function setModuleSessions(
  updater: Session[] | ((prev: Session[]) => Session[]),
) {
  _sessions = typeof updater === "function" ? updater(_sessions) : updater;
  _snapshot = {
    sessions: _sessions,
    loading: _loading,
    hasMore: _hasMore,
    loadingMore: _loadingMore,
  };
  notifyListeners();
}

function setModuleLoading(value: boolean) {
  _loading = value;
  _snapshot = {
    sessions: _sessions,
    loading: _loading,
    hasMore: _hasMore,
    loadingMore: _loadingMore,
  };
  notifyListeners();
}

function subscribeSessionStore(cb: () => void) {
  _listeners.add(cb);
  return () => _listeners.delete(cb);
}

let _snapshot = {
  sessions: _sessions,
  loading: _loading,
  hasMore: _hasMore,
  loadingMore: _loadingMore,
};

function getSessionSnapshot() {
  return _snapshot;
}

export function isTempSessionId(id: string): boolean {
  void id;
  return false;
}

function getLoadedLimit(agentId: string): number {
  return _loadedLimitByAgent.get(agentId) ?? SESSION_PAGE_SIZE;
}

function resetSessionPagination(agentId: string) {
  _loadedLimitByAgent.set(agentId, SESSION_PAGE_SIZE);
  _hasMore = false;
  _loadingMore = false;
}

function visibleSessionsForAgent(
  sessions: Session[],
  agentId: string,
  activeThreadId?: string,
): Session[] {
  const limit = getLoadedLimit(agentId);
  let visible = sessions.slice(0, limit);
  if (!activeThreadId || visible.some((s) => s.id === activeThreadId)) {
    return visible;
  }
  const active = sessions.find((s) => s.id === activeThreadId);
  if (!active) return visible;
  visible = [active, ...visible.filter((s) => s.id !== activeThreadId)];
  return visible.slice(0, limit);
}

export async function fetchSessionsPage(
  agentId: string,
  limit: number,
): Promise<{ sessions: Session[]; hasMore: boolean }> {
  const rows = await octopThreadsApi.list(agentId, limit + 1);
  const hasMore = rows.length > limit;
  const sessions = sortSessions(
    rows.slice(0, limit).map((row) => toSession({ ...row, agent_id: agentId })),
  ).map((session) =>
    chatStore.hostWorkDelegated(session.id)
      ? { ...session, turnActive: false }
      : session,
  );
  return { sessions, hasMore };
}

function applySessionPage(
  allSessions: Session[],
  hasMore: boolean,
  limit: number,
  agentId: string,
  activeThreadId?: string,
) {
  _loadedLimitByAgent.set(agentId, limit);
  _hasMore = hasMore;
  const visible = visibleSessionsForAgent(allSessions, agentId, activeThreadId);
  writeCachedSessionPage(agentId, { sessions: visible, hasMore, limit });
  setModuleSessions(visible);
}

function setModuleLoadingMore(value: boolean) {
  _loadingMore = value;
  _snapshot = {
    sessions: _sessions,
    loading: _loading,
    hasMore: _hasMore,
    loadingMore: _loadingMore,
  };
  notifyListeners();
}

/**
 * Drop previous-agent threads before the first paint of a new agent.
 * Clearing only in useEffect leaks stale sessions for one render, and
 * chat nav can then write `/chat/{newAgent}/{oldThread}` into the URL.
 */
function syncStoreToAgent(agentId: string | null) {
  if (_storeAgentId === agentId) return;
  _storeAgentId = agentId;
  const cached = readCachedSessionPage(agentId);
  _sessions = cached?.sessions ?? [];
  _loading = agentId != null && !cached;
  _hasMore = cached?.hasMore ?? false;
  _loadingMore = false;
  _snapshot = {
    sessions: _sessions,
    loading: _loading,
    hasMore: _hasMore,
    loadingMore: _loadingMore,
  };
}

/** Reset module session store between vitest cases. */
export function resetSessionStoreForTests() {
  _storeAgentId = null;
  _sessions = [];
  _loading = true;
  _hasMore = false;
  _loadingMore = false;
  _loadedLimitByAgent.clear();
  clearCachedSessionPages();
  _pendingThreadIds.clear();
  _snapshot = {
    sessions: _sessions,
    loading: _loading,
    hasMore: _hasMore,
    loadingMore: _loadingMore,
  };
}

function noSubscription() {
  return () => {};
}

export function useSessions(
  agentId: string | null,
  isVisible = true,
  boundThread?: string,
  resolvingThread = false,
) {
  // The sidebar has one owner. A parallel expert pane reads only its own
  // thread, including historical threads outside the latest session page.
  const visible = isVisible && !boundThread;
  const [boundSessions, setBoundSessions] = useState<Session[]>([]);
  const readBoundSession = useCallback(async (): Promise<ThreadProbeResult> => {
    if (!agentId || !boundThread) return "missing";
    try {
      const history = await octopThreadsApi.history(agentId, boundThread, {
        limit: 1,
      });
      if (history.thread_id !== boundThread) return "missing";
      setBoundSessions([
        toSession({
          ...history,
          agent_id: agentId,
          title: null,
          last_active: 0,
          has_messages: history.messages.length > 0,
        }),
      ]);
      return "found";
    } catch (error) {
      const status =
        error && typeof error === "object" && "status" in error
          ? Number(error.status)
          : 0;
      return status === 403 || status === 404 ? "missing" : "unknown";
    }
  }, [agentId, boundThread]);
  const { t } = useTranslation();
  // A hidden, kept-alive chat must not take the store back from /sessions.
  if (visible) syncStoreToAgent(agentId);
  const lastVisible = useRef(getSessionSnapshot());
  const snapshot = useSyncExternalStore(
    visible ? subscribeSessionStore : noSubscription,
    visible ? getSessionSnapshot : () => lastVisible.current,
  );
  if (visible) lastVisible.current = snapshot;
  const { sessions, loading, hasMore, loadingMore } = snapshot;

  const fetchSessions = useCallback(
    async (activeThreadId?: string) => {
      if (boundThread) {
        await readBoundSession();
        return [];
      }
      if (!agentId) {
        setModuleSessions([]);
        setModuleLoading(false);
        return [];
      }
      try {
        const limit = getLoadedLimit(agentId);
        const { sessions: valid, hasMore: more } = await fetchSessionsPage(
          agentId,
          limit,
        );
        if (_storeAgentId !== agentId) return _sessions;
        applySessionPage(valid, more, limit, agentId, activeThreadId);
        return visibleSessionsForAgent(valid, agentId, activeThreadId);
      } catch {
        return _sessions;
      } finally {
        if (_storeAgentId === agentId) {
          setModuleLoading(false);
        }
      }
    },
    [agentId, boundThread, readBoundSession],
  );

  const loadMoreSessions = useCallback(
    async (activeThreadId?: string) => {
      if (!agentId || _loadingMore || !_hasMore) return;
      setModuleLoadingMore(true);
      try {
        const nextLimit = getLoadedLimit(agentId) + SESSION_PAGE_SIZE;
        const { sessions: valid, hasMore: more } = await fetchSessionsPage(
          agentId,
          nextLimit,
        );
        if (_storeAgentId !== agentId) return;
        applySessionPage(valid, more, nextLimit, agentId, activeThreadId);
      } catch {
        /* ignore */
      } finally {
        setModuleLoadingMore(false);
      }
    },
    [agentId],
  );

  const fetchAllSessions = useCallback(
    async (activeThreadId?: string) => {
      if (!agentId) return;
      try {
        const { sessions: valid, hasMore: more } = await fetchSessionsPage(
          agentId,
          50,
        );
        if (_storeAgentId !== agentId) return;
        applySessionPage(valid, more, valid.length, agentId, activeThreadId);
      } catch {
        /* ignore */
      }
    },
    [agentId],
  );

  const ensureThreadInList = useCallback(
    async (threadId: string): Promise<ThreadProbeResult> => {
      if (!agentId || !threadId) return "missing";
      if (boundThread)
        return threadId === boundThread ? readBoundSession() : "missing";
      if (_sessions.some((s) => s.id === threadId)) return "found";
      try {
        const limit = getLoadedLimit(agentId);
        const probeLimit = Math.max(limit + 1, 50);
        const { sessions: valid, hasMore: more } = await fetchSessionsPage(
          agentId,
          probeLimit,
        );
        // Agent switched while the probe was in flight — do not rewrite URL.
        if (_storeAgentId !== agentId) return "unknown";
        const found = valid.some((s) => s.id === threadId);
        if (!found) {
          // Non-DM threads (e.g. AI group member threads opened via "打开成员会话")
          // are excluded from the 1:1 sidebar list; verify existence directly before
          // treating the URL as missing and bouncing the user into an old DM.
          if (typeof octopThreadsApi.history === "function") {
            try {
              await octopThreadsApi.history(agentId, threadId, { limit: 1 });
              return _storeAgentId === agentId ? "found" : "unknown";
            } catch (err) {
              const status =
                typeof err === "object" && err !== null && "status" in err
                  ? Number((err as { status?: unknown }).status)
                  : NaN;
              if (status === 404 || status === 403) return "missing";
              return "unknown";
            }
          }
          return "missing";
        }
        applySessionPage(
          valid,
          more || valid.length > limit,
          limit,
          agentId,
          threadId,
        );
        return "found";
      } catch {
        // Network/API failure — keep the URL until a later successful probe.
        return "unknown";
      }
    },
    [agentId, boundThread, readBoundSession],
  );

  // Fetch only: agent switches are synced in-render via syncStoreToAgent.
  useEffect(() => {
    if (!visible || !agentId || resolvingThread) return;
    const cached = readCachedSessionPage(agentId);
    const limit = cached?.limit ?? SESSION_PAGE_SIZE;
    if (!cached) {
      resetSessionPagination(agentId);
      setModuleLoading(true);
    }
    void (async () => {
      const requestedAgent = agentId;
      try {
        const { sessions: valid, hasMore: more } = await fetchSessionsPage(
          requestedAgent,
          limit,
        );
        if (_storeAgentId !== requestedAgent) return;
        applySessionPage(valid, more, limit, requestedAgent);
      } catch {
        /* ignore */
      } finally {
        if (_storeAgentId === requestedAgent) setModuleLoading(false);
      }
    })();
  }, [agentId, visible, resolvingThread]);

  useEffect(() => {
    if (!visible) return;
    return onSessionEvent((event) => {
      if (event.kind === "sessionRenamed") {
        const title = formatThreadTitle(event.title);
        if (!title) return;
        if (event.agentId && event.agentId !== _storeAgentId) return;
        setModuleSessions((prev) => {
          const hasId = prev.some((session) => session.id === event.sessionId);
          return prev.map((session) => {
            const matches =
              session.id === event.sessionId ||
              (Boolean(event.agentId) &&
                event.agentId === _storeAgentId &&
                !hasId &&
                session.id === "__pending__");
            if (!matches) return session;
            if (
              event.provisional &&
              session.name &&
              session.name !== "New Chat"
            ) {
              return session;
            }
            return { ...session, name: title };
          });
        });
        return;
      }
      if (event.kind === "turnSettled") {
        setModuleSessions((prev) => {
          let changed = false;
          const next = prev.map((session) => {
            if (
              session.id !== event.sessionId ||
              (!session.turnActive && !event.lastTurn)
            ) {
              return session;
            }
            changed = true;
            return {
              ...session,
              turnActive: false,
              lastTurn: event.lastTurn ?? session.lastTurn,
            };
          });
          return changed ? next : prev;
        });
        return;
      }
      if (event.kind !== "sessionDeleted") return;
      const { sessionId } = event;
      setModuleSessions((prev) => prev.filter((s) => s.id !== sessionId));
    });
  }, [visible]);

  const createSession = useCallback((): {
    session: Session;
    resolvedId: Promise<string>;
  } => {
    if (!agentId) {
      const empty: Session = {
        id: "",
        name: "New Chat",
        threadId: "",
        updatedAt: null,
        channelType: "dashboard",
      };
      return { session: empty, resolvedId: Promise.resolve("") };
    }
    const placeholder: Session = {
      id: "__pending__",
      name: "New Chat",
      threadId: "",
      updatedAt: new Date().toISOString(),
      channelType: "dashboard",
    };
    setModuleSessions((prev) => sortSessions([placeholder, ...prev]));
    const resolvedId = octopThreadsApi
      .create(agentId)
      .then((created) => {
        if (_storeAgentId !== agentId) return created.thread_id;
        markPendingThread(created.thread_id);
        const now = Math.floor(Date.now() / 1000);
        const session = toSession({
          thread_id: created.thread_id,
          title: null,
          // last_active stays 0 server-side until first turn; use created_at for sort.
          last_active: 0,
          created_at: now,
          channel_type: "dashboard",
          agent_id: agentId,
        });
        setModuleSessions((prev) =>
          sortSessions([
            session,
            ...prev.filter((s) => s.id !== "__pending__"),
          ]),
        );
        return created.thread_id;
      })
      .catch(() => {
        if (_storeAgentId === agentId)
          setModuleSessions((prev) =>
            prev.filter((s) => s.id !== "__pending__"),
          );
        return "";
      });
    return { session: placeholder, resolvedId };
  }, [agentId]);

  const deleteSession = useCallback(
    async (id: string, compact: boolean) => {
      if (!agentId || !id) return false;
      const deleted = await deleteConversation(agentId, id, compact, t);
      if (deleted !== true) return deleted;
      setModuleSessions((prev) => prev.filter((s) => s.id !== id));
      chatStore.removeSession(id);
      chatStore.emitSessionEvent({ kind: "sessionDeleted", sessionId: id });
      return true;
    },
    [agentId, t],
  );

  const pinSession = useCallback(
    (id: string, pinned: boolean) => {
      setModuleSessions((prev) =>
        sortSessions(prev.map((s) => (s.id === id ? { ...s, pinned } : s))),
      );
      if (agentId) {
        void octopThreadsApi.patch(agentId, id, { pinned }).catch(() => {});
      }
    },
    [agentId],
  );

  const renameSession = useCallback(
    (id: string, name: string) => {
      const next = formatThreadTitle(name) || name.trim();
      if (!next) return;
      setModuleSessions((prev) =>
        prev.map((s) => (s.id === id ? { ...s, name: next } : s)),
      );
      if (agentId) {
        void octopThreadsApi.rename(agentId, id, next).catch(() => {});
      }
    },
    [agentId],
  );

  const syncSession = useCallback(
    async (localId: string): Promise<string | null> => {
      void localId;
      return null;
    },
    [],
  );

  return {
    sessions: boundThread ? boundSessions : sessions,
    loading: boundThread ? false : loading,
    hasMore: boundThread ? false : hasMore,
    loadingMore: boundThread ? false : loadingMore,
    createSession,
    deleteSession,
    renameSession,
    pinSession,
    fetchSessions,
    loadMoreSessions,
    fetchAllSessions,
    ensureThreadInList,
    syncSession,
  };
}
