import { act, renderHook, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { ChatRouteContext } from "../ChatRouteContext";
import { useChatNavigation } from "./useChatNavigation";
import type { Session } from "./useSessions";

const navigateMock = vi.fn();
const rebindMock = vi.fn().mockResolvedValue({});
const agentStateMock = vi.fn();

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>(
    "react-router-dom",
  );
  return {
    ...actual,
    useNavigate: () => navigateMock,
  };
});

vi.mock("../../../api/modules/octopThreads", () => ({
  octopThreadsApi: {
    rebind: (...args: unknown[]) => rebindMock(...args),
  },
}));

vi.mock("../../../api/modules/octopAgents", () => ({
  octopAgentsApi: {
    markRead: vi.fn().mockResolvedValue(undefined),
    state: (...args: unknown[]) => agentStateMock(...args),
  },
}));

type StoreSessionEvent = { kind: string; sessionId: string; agentId?: string };
const sessionListenerRef: {
  current: ((event: StoreSessionEvent) => void) | null;
} = { current: null };
const invalidateHistoryMock = vi.fn();

vi.mock("./chatStore", () => ({
  getSnapshot: () => ({ messages: [], isStreaming: false }),
  onStreamEvent: () => () => undefined,
  onSessionEvent: (listener: (event: StoreSessionEvent) => void) => {
    sessionListenerRef.current = listener;
    return () => {
      sessionListenerRef.current = null;
    };
  },
  invalidateHistory: (...args: unknown[]) => invalidateHistoryMock(...args),
}));

function wrapper({ children }: { children: ReactNode }) {
  return <MemoryRouter>{children}</MemoryRouter>;
}

function session(id: string): Session {
  return {
    id,
    name: "Chat",
    threadId: id,
    updatedAt: null,
    channelType: "dashboard",
    hasActivity: true,
  };
}

describe("useChatNavigation stale thread", () => {
  beforeEach(() => {
    navigateMock.mockReset();
    rebindMock.mockReset().mockResolvedValue({});
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("refreshes once a starting expert is ready and stops polling when switching away", async () => {
    vi.useFakeTimers();
    try {
      const refreshAgents = vi.fn().mockResolvedValue(undefined);
      agentStateMock
        .mockResolvedValueOnce({ state: "starting" })
        .mockResolvedValueOnce({ state: "running" });
      const { rerender, unmount } = renderHook(
        ({ id, starting }: { id: string; starting: boolean }) =>
          useChatNavigation({
            routeAgentId: id,
            resolvedAgentId: id,
            agentStarting: starting,
            personalAssistant: true,
            threadId: "same",
            activeThreadId: "same",
            sessions: [session("same")],
            sessionsLoading: false,
            prefillInputRef: { current: "" },
            loadHistory: vi.fn(),
            clearMessages: vi.fn(),
            ensureThreadInList: vi.fn(),
            fetchSessions: vi.fn(),
            refreshAgents,
          }),
        { wrapper, initialProps: { id: "chief", starting: true } },
      );
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(agentStateMock).toHaveBeenCalledTimes(2);
      expect(refreshAgents).toHaveBeenCalledOnce();
      let finish!: (v: { state: string }) => void;
      agentStateMock.mockReturnValueOnce(
        new Promise((r) => {
          finish = r;
        }),
      );
      rerender({ id: "second", starting: true });
      await act(async () => vi.advanceTimersByTimeAsync(400));
      rerender({ id: "third", starting: false });
      await act(async () => finish({ state: "running" }));
      await act(async () => vi.advanceTimersByTimeAsync(4000));
      expect(refreshAgents).toHaveBeenCalledOnce();
      expect(agentStateMock.mock.calls[2][1].aborted).toBe(true);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for a real unread badge before marking an arriving route read", async () => {
    const refreshAgents = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderHook(
      (props: { unreadCount?: number }) =>
        useChatNavigation({
          routeAgentId: "chief",
          resolvedAgentId: "chief",
          personalAssistant: true,
          threadId: "same",
          activeThreadId: "same",
          unreadCount: props.unreadCount,
          sessions: [session("same")],
          sessionsLoading: false,
          prefillInputRef: { current: "" },
          loadHistory: vi.fn(),
          clearMessages: vi.fn(),
          ensureThreadInList: vi.fn(),
          fetchSessions: vi.fn(),
          refreshAgents,
        }),
      { wrapper, initialProps: {} },
    );
    await Promise.resolve();
    expect(refreshAgents).not.toHaveBeenCalled();
    rerender({ unreadCount: 2 });
    await waitFor(() => expect(refreshAgents).toHaveBeenCalledOnce());
    rerender({ unreadCount: 1 });
    expect(refreshAgents).toHaveBeenCalledOnce();
  });

  it("resyncs agent readiness on return from settings without waiting for polling", () => {
    const refreshAgents = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderHook(
      (isVisible: boolean) =>
        useChatNavigation({
          routeAgentId: "chief",
          resolvedAgentId: "chief",
          personalAssistant: true,
          threadId: "same",
          activeThreadId: "same",
          unreadCount: 0,
          sessions: [session("same")],
          sessionsLoading: false,
          prefillInputRef: { current: "" },
          loadHistory: vi.fn(),
          clearMessages: vi.fn(),
          ensureThreadInList: vi.fn(),
          fetchSessions: vi.fn(),
          refreshAgents,
          isVisible,
        }),
      { wrapper, initialProps: true },
    );

    rerender(false);
    expect(refreshAgents).not.toHaveBeenCalled();
    rerender(true);
    expect(refreshAgents).toHaveBeenCalledWith({ silent: true });
    rerender(true);
    rerender(false);
    expect(refreshAgents).toHaveBeenCalledTimes(1);
    rerender(true);
    expect(refreshAgents).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, "missing"])(
    "never rebinds a personal entry to arbitrary history (%s)",
    async (threadId) => {
      const ensureThreadInList = vi.fn().mockResolvedValue("missing");
      renderHook(
        () =>
          useChatNavigation({
            routeAgentId: "chief",
            resolvedAgentId: "chief",
            personalAssistant: true,
            threadId,
            activeThreadId: threadId ?? null,
            sessions: [session("old")],
            sessionsLoading: false,
            prefillInputRef: { current: "" },
            loadHistory: vi.fn(),
            clearMessages: vi.fn(),
            ensureThreadInList,
            fetchSessions: vi.fn(),
            refreshAgents: vi.fn(),
          }),
        { wrapper },
      );
      if (threadId)
        await waitFor(() =>
          expect(navigateMock).toHaveBeenCalledWith("/chat/chief", {
            replace: true,
          }),
        );
      else expect(navigateMock).not.toHaveBeenCalled();
      expect(rebindMock).not.toHaveBeenCalled();
    },
  );

  it("opens an explicit legacy task link in the original personal history", () => {
    const loadHistory = vi.fn();
    renderHook(
      () =>
        useChatNavigation({
          routeAgentId: "chief",
          resolvedAgentId: "chief",
          personalAssistant: true,
          threadId: "legacy",
          activeThreadId: "legacy",
          sessions: [session("legacy")],
          sessionsLoading: false,
          prefillInputRef: { current: "" },
          loadHistory,
          clearMessages: vi.fn(),
          ensureThreadInList: vi.fn(),
          fetchSessions: vi.fn(),
          refreshAgents: vi.fn(),
        }),
      { wrapper },
    );
    expect(loadHistory).toHaveBeenCalledWith("legacy");
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it("rewrites URL only after ensureThreadInList confirms missing", async () => {
    const ensureThreadInList = vi.fn().mockResolvedValue("missing");
    const prefillInputRef = { current: "" };

    renderHook(
      () =>
        useChatNavigation({
          routeAgentId: "agent-new",
          threadId: "thr_foreign",
          resolvedAgentId: "agent-new",
          activeThreadId: "thr_foreign",
          sessions: [],
          sessionsLoading: false,
          prefillInputRef,
          loadHistory: vi.fn().mockResolvedValue(undefined),
          clearMessages: vi.fn(),
          ensureThreadInList,
          fetchSessions: vi.fn().mockResolvedValue([]),
          refreshAgents: vi.fn().mockResolvedValue(undefined),
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(ensureThreadInList).toHaveBeenCalledWith("thr_foreign");
      expect(navigateMock).toHaveBeenCalledWith("/chat/agent-new", {
        replace: true,
      });
    });
  });

  it("does not rewrite URL when probe result is unknown", async () => {
    const ensureThreadInList = vi.fn().mockResolvedValue("unknown");
    const prefillInputRef = { current: "" };

    renderHook(
      () =>
        useChatNavigation({
          routeAgentId: "agent-new",
          threadId: "thr_maybe",
          resolvedAgentId: "agent-new",
          activeThreadId: "thr_maybe",
          sessions: [],
          sessionsLoading: false,
          prefillInputRef,
          loadHistory: vi.fn().mockResolvedValue(undefined),
          clearMessages: vi.fn(),
          ensureThreadInList,
          fetchSessions: vi.fn().mockResolvedValue([]),
          refreshAgents: vi.fn().mockResolvedValue(undefined),
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(ensureThreadInList).toHaveBeenCalledWith("thr_maybe");
    });
    expect(navigateMock).not.toHaveBeenCalledWith(
      "/chat/agent-new",
      expect.anything(),
    );
  });

  it("does not rewrite URL when probe finds the thread", async () => {
    const ensureThreadInList = vi.fn().mockResolvedValue("found");
    const prefillInputRef = { current: "" };

    renderHook(
      () =>
        useChatNavigation({
          routeAgentId: "agent-new",
          threadId: "thr_ok",
          resolvedAgentId: "agent-new",
          activeThreadId: "thr_ok",
          sessions: [],
          sessionsLoading: false,
          prefillInputRef,
          loadHistory: vi.fn().mockResolvedValue(undefined),
          clearMessages: vi.fn(),
          ensureThreadInList,
          fetchSessions: vi.fn().mockResolvedValue([]),
          refreshAgents: vi.fn().mockResolvedValue(undefined),
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(ensureThreadInList).toHaveBeenCalledWith("thr_ok");
    });
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it("never rebinds a missing task thread to another conversation", async () => {
    const ensureThreadInList = vi.fn().mockResolvedValue("missing");
    const prefillInputRef = { current: "" };
    const onBoundThreadMissing = vi.fn();
    const sessions = [session("thr_ok")];

    renderHook(
      () =>
        useChatNavigation({
          routeAgentId: "agent-a",
          threadId: "thr_gone",
          resolvedAgentId: "agent-a",
          activeThreadId: "thr_gone",
          sessions,
          sessionsLoading: false,
          prefillInputRef,
          loadHistory: vi.fn().mockResolvedValue(undefined),
          clearMessages: vi.fn(),
          ensureThreadInList,
          fetchSessions: vi.fn().mockResolvedValue(sessions),
          refreshAgents: vi.fn().mockResolvedValue(undefined),
        }),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <MemoryRouter>
            <ChatRouteContext.Provider
              value={{ basePath: "/chat", onBoundThreadMissing }}
            >
              {children}
            </ChatRouteContext.Provider>
          </MemoryRouter>
        ),
      },
    );

    await waitFor(() => expect(onBoundThreadMissing).toHaveBeenCalledOnce());
    expect(rebindMock).not.toHaveBeenCalled();
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it("prefers an existing session when the URL thread is missing", async () => {
    const ensureThreadInList = vi.fn().mockResolvedValue("missing");
    const prefillInputRef = { current: "" };
    const sessions = [session("thr_ok")];

    renderHook(
      () =>
        useChatNavigation({
          routeAgentId: "agent-a",
          threadId: "thr_gone",
          resolvedAgentId: "agent-a",
          activeThreadId: "thr_gone",
          sessions,
          sessionsLoading: false,
          prefillInputRef,
          loadHistory: vi.fn().mockResolvedValue(undefined),
          clearMessages: vi.fn(),
          ensureThreadInList,
          fetchSessions: vi.fn().mockResolvedValue(sessions),
          refreshAgents: vi.fn().mockResolvedValue(undefined),
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith("/chat/agent-a/thr_ok", {
        replace: true,
      });
    });
  });
});

describe("useChatNavigation proactive session events", () => {
  beforeEach(() => {
    navigateMock.mockReset();
    rebindMock.mockReset().mockResolvedValue({});
    invalidateHistoryMock.mockReset();
    sessionListenerRef.current = null;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  function renderWithMocks(
    loadHistory: ReturnType<typeof vi.fn>,
    fetchSessions: ReturnType<typeof vi.fn>,
  ) {
    const prefillInputRef = { current: "" };
    return renderHook(
      () =>
        useChatNavigation({
          routeAgentId: "agent-a",
          threadId: "thr_open",
          resolvedAgentId: "agent-a",
          activeThreadId: "thr_open",
          sessions: [session("thr_open")],
          sessionsLoading: false,
          prefillInputRef,
          loadHistory,
          clearMessages: vi.fn(),
          ensureThreadInList: vi.fn().mockResolvedValue("found"),
          fetchSessions,
          refreshAgents: vi.fn().mockResolvedValue(undefined),
        }),
      { wrapper },
    );
  }

  it("reloads history when the open thread changed server-side", async () => {
    const loadHistory = vi.fn().mockResolvedValue(undefined);
    const fetchSessions = vi.fn().mockResolvedValue([session("thr_open")]);
    renderWithMocks(loadHistory, fetchSessions);

    await waitFor(() => expect(sessionListenerRef.current).toBeTruthy());
    loadHistory.mockClear();
    fetchSessions.mockClear();

    sessionListenerRef.current?.({
      kind: "sessionsChanged",
      sessionId: "thr_open",
      agentId: "agent-a",
    });

    await waitFor(() => {
      expect(fetchSessions).toHaveBeenCalledWith("thr_open");
      expect(invalidateHistoryMock).toHaveBeenCalledWith("thr_open");
      expect(loadHistory).toHaveBeenCalledWith("thr_open");
    });
  });

  it("refreshes the list but not history for another thread", async () => {
    const loadHistory = vi.fn().mockResolvedValue(undefined);
    const fetchSessions = vi.fn().mockResolvedValue([session("thr_open")]);
    renderWithMocks(loadHistory, fetchSessions);

    await waitFor(() => expect(sessionListenerRef.current).toBeTruthy());
    loadHistory.mockClear();
    fetchSessions.mockClear();

    sessionListenerRef.current?.({
      kind: "sessionsChanged",
      sessionId: "thr_other",
      agentId: "agent-a",
    });

    await waitFor(() => {
      expect(fetchSessions).toHaveBeenCalledWith("thr_open");
    });
    expect(invalidateHistoryMock).not.toHaveBeenCalled();
    expect(loadHistory).not.toHaveBeenCalled();
  });

  it("ignores events for another agent and plain deletions", async () => {
    const loadHistory = vi.fn().mockResolvedValue(undefined);
    const fetchSessions = vi.fn().mockResolvedValue([session("thr_open")]);
    renderWithMocks(loadHistory, fetchSessions);

    await waitFor(() => expect(sessionListenerRef.current).toBeTruthy());
    loadHistory.mockClear();
    fetchSessions.mockClear();

    sessionListenerRef.current?.({
      kind: "sessionsChanged",
      sessionId: "thr_open",
      agentId: "agent-b",
    });
    sessionListenerRef.current?.({
      kind: "sessionDeleted",
      sessionId: "thr_open",
    });

    expect(fetchSessions).not.toHaveBeenCalled();
    expect(invalidateHistoryMock).not.toHaveBeenCalled();
    expect(loadHistory).not.toHaveBeenCalled();
  });
});
