import { useEffect, useLayoutEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { useChatNavigate, useEmbeddedChat } from "../ChatRouteContext";
import { octopThreadsApi } from "../../../api/modules/octopThreads";
import { octopAgentsApi } from "../../../api/modules/octopAgents";
import * as chatStore from "./chatStore";
import {
  pickPreferredSession,
  isPendingThread,
  clearPendingThread,
  type Session,
  type ThreadProbeResult,
} from "./useSessions";
import { EMPTY_CHAT_SESSION_KEY } from "../constants";

interface UseChatNavigationParams {
  routeAgentId: string | undefined;
  personalAssistant?: boolean;
  unreadCount?: number;
  agentStarting?: boolean;
  threadId: string | undefined;
  resolvedAgentId: string | null | undefined;
  activeThreadId: string | null;
  sessions: Session[];
  sessionsLoading: boolean;
  prefillInputRef: React.MutableRefObject<string>;
  loadHistory: (threadId: string) => Promise<void>;
  clearMessages: () => void;
  ensureThreadInList: (threadId: string) => Promise<ThreadProbeResult>;
  fetchSessions: (activeId?: string) => Promise<Session[]>;
  refreshAgents: (opts?: { silent?: boolean }) => Promise<void>;
  /** True while viewing an AI free group (`/chat/groups/:groupId`) so auto-redirect to 1:1 chat stays paused. */
  skipAutoNav?: boolean;
  /** False when Chat is kept mounted in the background while another route is shown. */
  isVisible?: boolean;
}

export function useChatNavigation({
  routeAgentId,
  personalAssistant = false,
  unreadCount,
  agentStarting,
  threadId,
  resolvedAgentId,
  activeThreadId,
  sessions,
  sessionsLoading,
  prefillInputRef,
  loadHistory,
  clearMessages,
  ensureThreadInList,
  fetchSessions,
  refreshAgents,
  skipAutoNav = false,
  isVisible = true,
}: UseChatNavigationParams) {
  const navigate = useChatNavigate();
  const onBoundThreadMissing = useEmbeddedChat()?.onBoundThreadMissing;
  const location = useLocation();
  // One-shot blank-chat intent from minimal nav "+" on non-chat routes.
  const preferEmptyChatRef = useRef(false);

  useLayoutEffect(() => {
    if (!isVisible) return;
    if (!(location.state as { newChat?: boolean } | null)?.newChat) return;
    preferEmptyChatRef.current = !personalAssistant;
    navigate(location.pathname, { replace: true, state: null });
  }, [
    isVisible,
    personalAssistant,
    location.state,
    navigate,
    location.pathname,
  ]);

  useEffect(() => {
    if (!isVisible || !resolvedAgentId) return;
    if (activeThreadId) {
      if (isPendingThread(activeThreadId)) return;
      void loadHistory(activeThreadId);
    } else {
      const emptySnap = chatStore.getSnapshot(EMPTY_CHAT_SESSION_KEY);
      if (emptySnap.messages.length === 0 && !emptySnap.isStreaming) {
        clearMessages();
      }
    }
  }, [isVisible, activeThreadId, resolvedAgentId, loadHistory, clearMessages]);

  const markedAgentReadRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isVisible || !resolvedAgentId || !unreadCount) {
      markedAgentReadRef.current = null;
      return;
    }
    if (markedAgentReadRef.current === resolvedAgentId) return;
    markedAgentReadRef.current = resolvedAgentId;
    void octopAgentsApi
      .markRead(resolvedAgentId)
      .then(() => refreshAgents({ silent: true }))
      .catch(() => {});
  }, [isVisible, resolvedAgentId, unreadCount, refreshAgents]);

  // A newly created expert often finishes booting well before the next
  // unread poll. Probe only the visible expert and stop on navigation.
  useEffect(() => {
    if (!isVisible || !resolvedAgentId || !agentStarting) return;
    const controller = new AbortController();
    const { signal } = controller;
    const id = resolvedAgentId;
    const delays = [250, 400, 800, 1600, 3000];
    let attempt = 0;
    let timer: number;
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const { state } = await octopAgentsApi.state(id, signal);
        if (signal.aborted) return;
        if (state !== "starting") {
          void refreshAgents({ silent: true });
          return;
        }
      } catch {
        // The regular refresh remains available after a transient failure.
      }
      if (!signal.aborted && attempt < delays.length)
        timer = window.setTimeout(check, delays[attempt++]);
    };
    timer = window.setTimeout(check, delays[attempt++]);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [agentStarting, resolvedAgentId, isVisible, refreshAgents]);

  const wasVisible = useRef(isVisible);
  useEffect(() => {
    const returning = !wasVisible.current && isVisible;
    wasVisible.current = isVisible;
    if (!isVisible) return;
    const refreshRuntime = () => void refreshAgents({ silent: true });
    // A model change can restart a failed expert while chat is hidden.
    // Read its new state before the next unread-badge poll.
    if (returning) refreshRuntime();
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === "visible") refreshRuntime();
    }, 10_000);
    const onVisibility = () => {
      if (document.visibilityState === "visible") refreshRuntime();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [isVisible, refreshAgents]);

  useEffect(() => {
    if (!isVisible) return;
    return chatStore.onStreamEvent((event) => {
      if (
        event.kind === "streamEnd" &&
        event.sessionId === (activeThreadId ?? "")
      ) {
        void fetchSessions(activeThreadId ?? undefined);
        if (activeThreadId && chatStore.isHistoryStale(activeThreadId)) {
          void loadHistory(activeThreadId);
        }
      }
    });
  }, [isVisible, activeThreadId, fetchSessions, loadHistory]);

  // A proactive run (cron) created or wrote to a thread outside the chat socket:
  // refresh the list — and the open thread's history — without a page reload.
  useEffect(() => {
    return chatStore.onSessionEvent((event) => {
      if (event.kind !== "sessionsChanged") return;
      if (event.agentId && resolvedAgentId && event.agentId !== resolvedAgentId)
        return;
      if (isVisible) void fetchSessions(activeThreadId ?? undefined);
      if (!activeThreadId || event.sessionId !== activeThreadId) return;
      chatStore.invalidateHistory(activeThreadId);
      if (isVisible && !chatStore.getSnapshot(activeThreadId).isStreaming) {
        void loadHistory(activeThreadId);
      }
    });
  }, [isVisible, activeThreadId, resolvedAgentId, fetchSessions, loadHistory]);

  const initialNavDone = useRef<string | null>(null);
  const chatUrlStateRef = useRef<{ agentId?: string; threadId?: string }>({});

  useEffect(() => {
    if (!isVisible) return;
    const prev = chatUrlStateRef.current;
    if (
      routeAgentId &&
      prev.agentId &&
      prev.agentId !== routeAgentId &&
      threadId &&
      threadId === prev.threadId
    ) {
      initialNavDone.current = null;
      navigate(`/chat/${routeAgentId}`, { replace: true });
      clearMessages();
    }
    chatUrlStateRef.current = { agentId: routeAgentId, threadId };
  }, [isVisible, routeAgentId, threadId, navigate, clearMessages]);

  useEffect(() => {
    if (
      !isVisible ||
      skipAutoNav ||
      personalAssistant ||
      sessionsLoading ||
      prefillInputRef.current
    )
      return;
    const agent = resolvedAgentId;
    if (!agent) return;
    if (threadId) {
      initialNavDone.current = agent;
      return;
    }
    if (initialNavDone.current === agent) return;
    initialNavDone.current = agent;
    if (preferEmptyChatRef.current) {
      preferEmptyChatRef.current = false;
      return;
    }
    if (sessions.length > 0) {
      const preferred = pickPreferredSession(sessions);
      if (preferred) {
        void octopThreadsApi.rebind(agent, preferred.id).catch(() => {});
        navigate(`/chat/${agent}/${preferred.id}`, { replace: true });
      }
    } else if (!routeAgentId) {
      navigate(`/chat/${agent}`, { replace: true });
    }
  }, [
    isVisible,
    skipAutoNav,
    personalAssistant,
    sessions,
    sessionsLoading,
    threadId,
    resolvedAgentId,
    routeAgentId,
    navigate,
    prefillInputRef,
  ]);

  const ensureThreadAttemptRef = useRef<string | null>(null);
  useEffect(() => {
    ensureThreadAttemptRef.current = null;
  }, [resolvedAgentId, threadId, isVisible]);

  useEffect(() => {
    if (!isVisible || !resolvedAgentId || !threadId || sessionsLoading) return;
    if (isPendingThread(threadId)) {
      if (sessions.some((s) => s.id === threadId)) {
        clearPendingThread(threadId);
      }
      return;
    }
    if (sessions.some((s) => s.id === threadId)) {
      ensureThreadAttemptRef.current = null;
      return;
    }
    // Thread missing from the visible page (or list is empty after load).
    // Probe the API — only rewrite the URL when the probe confirms absence.
    // Do not treat a still-loading / failed list as "deleted".
    const attemptKey = `${resolvedAgentId}:${threadId}`;
    if (ensureThreadAttemptRef.current === attemptKey) {
      return;
    }
    ensureThreadAttemptRef.current = attemptKey;
    void ensureThreadInList(threadId).then((result) => {
      if (ensureThreadAttemptRef.current !== attemptKey) return;
      // Only rewrite when the probe confirms absence — keep URL on found/unknown.
      if (result !== "missing") return;
      // A task tab must never rebind to an unrelated recent conversation.
      if (onBoundThreadMissing) return onBoundThreadMissing();
      if (personalAssistant) {
        navigate(`/chat/${resolvedAgentId}`, { replace: true });
        return;
      }
      const preferred = pickPreferredSession(sessions);
      if (preferred) {
        void octopThreadsApi
          .rebind(resolvedAgentId, preferred.id)
          .catch(() => {});
        navigate(`/chat/${resolvedAgentId}/${preferred.id}`, { replace: true });
      } else {
        navigate(`/chat/${resolvedAgentId}`, { replace: true });
      }
    });
  }, [
    isVisible,
    resolvedAgentId,
    threadId,
    sessions,
    sessionsLoading,
    navigate,
    ensureThreadInList,
    personalAssistant,
    onBoundThreadMissing,
  ]);

  const resetNavForAgentSwitch = () => {
    initialNavDone.current = null;
    ensureThreadAttemptRef.current = null;
    preferEmptyChatRef.current = false;
  };

  const markInitialNavDone = (agentId: string) => {
    initialNavDone.current = agentId;
  };

  return { resetNavForAgentSwitch, markInitialNavDone };
}
