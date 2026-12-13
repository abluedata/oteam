import { useCallback, useMemo, useState } from "react";
import type { LocalSessionSummary } from "../../api/modules/localSessions";

export const MAX_SESSION_PANES = 3;
export const MAX_OPEN_TABS = 8;

export type SessionViewMode = "single" | "split";

export interface SessionPane {
  id: string;
  mode: "session" | "new";
  sessionKey: string | null;
  newWorkspaceId: string | null;
}

interface PaneState {
  panes: SessionPane[];
  activePaneId: string;
  viewMode: SessionViewMode;
}

let paneSeq = 1;
function nextPaneId(): string {
  paneSeq += 1;
  return `pane-${paneSeq}`;
}

function hydratePrimary(
  panes: SessionPane[],
  fallbackPrimaryKey: string | null | undefined,
): SessionPane[] {
  if (!fallbackPrimaryKey) return panes;
  return panes.map((p, idx) =>
    idx === 0 && p.mode === "session" && !p.sessionKey
      ? { ...p, sessionKey: fallbackPrimaryKey }
      : p,
  );
}

/**
 * Pick the subset of panes displayed side-by-side in split mode (up to
 * MAX_SESSION_PANES), always including the currently active pane.
 */
export function selectSplitVisiblePanes(
  panes: SessionPane[],
  activePaneId: string,
): SessionPane[] {
  if (panes.length <= MAX_SESSION_PANES) return panes;
  const activeIdx = panes.findIndex((p) => p.id === activePaneId);
  if (activeIdx < 0) return panes.slice(0, MAX_SESSION_PANES);
  const start = Math.max(
    0,
    Math.min(activeIdx - 1, panes.length - MAX_SESSION_PANES),
  );
  return panes.slice(start, start + MAX_SESSION_PANES);
}

export function resolvePaneSession(params: {
  pane: SessionPane;
  isPrimary: boolean;
  allSessions: LocalSessionSummary[];
  defaultSession: LocalSessionSummary | null;
  routeSessionKey?: string;
  routeAgentId?: string;
  routeThreadId?: string;
}): LocalSessionSummary | null {
  const {
    pane,
    isPrimary,
    allSessions,
    defaultSession,
    routeSessionKey,
    routeAgentId,
    routeThreadId,
  } = params;
  if (pane.mode === "new") return null;
  if (pane.sessionKey) {
    const hit = allSessions.find((s) => s.session_key === pane.sessionKey);
    if (hit) return hit;
    if (
      isPrimary &&
      routeSessionKey &&
      decodeURIComponent(routeSessionKey) === pane.sessionKey
    ) {
      return null;
    }
  }
  if (isPrimary && routeAgentId && !routeSessionKey) {
    if (routeThreadId) {
      return (
        allSessions.find(
          (s) =>
            s.provider === "oteam" &&
            s.agent_id === routeAgentId &&
            s.thread_id === routeThreadId,
        ) ?? null
      );
    }
    return (
      allSessions.find(
        (s) => s.provider === "oteam" && s.agent_id === routeAgentId,
      ) ?? null
    );
  }
  return isPrimary ? defaultSession : null;
}

export function useSessionPanes(initialSessionKey: string | null) {
  const [state, setState] = useState<PaneState>({
    panes: [
      {
        id: "pane-1",
        mode: "session",
        sessionKey: initialSessionKey,
        newWorkspaceId: null,
      },
    ],
    activePaneId: "pane-1",
    viewMode: "single",
  });

  const focusPane = useCallback((paneId: string) => {
    setState((prev) =>
      prev.panes.some((p) => p.id === paneId)
        ? { ...prev, activePaneId: paneId }
        : prev,
    );
  }, []);

  const maximizePane = useCallback((paneId: string) => {
    setState((prev) => {
      const target = prev.panes.some((p) => p.id === paneId)
        ? paneId
        : prev.activePaneId;
      return { ...prev, activePaneId: target, viewMode: "single" };
    });
  }, []);

  const setViewMode = useCallback(
    (mode: SessionViewMode, fallbackPrimaryKey?: string | null) => {
      setState((prev) => {
        if (mode === "single") {
          return { ...prev, viewMode: "single" };
        }
        const hydrated = hydratePrimary(prev.panes, fallbackPrimaryKey);
        if (hydrated.length >= 2) {
          return { ...prev, panes: hydrated, viewMode: "split" };
        }
        const created: SessionPane = {
          id: nextPaneId(),
          mode: "new",
          sessionKey: null,
          newWorkspaceId: null,
        };
        return {
          panes: [...hydrated, created],
          activePaneId: created.id,
          viewMode: "split",
        };
      });
    },
    [],
  );

  const openSessionInActivePane = useCallback(
    (sessionKey: string, fallbackPrimaryKey?: string | null) => {
      setState((prev) => {
        const existing = prev.panes.find(
          (p) => p.mode === "session" && p.sessionKey === sessionKey,
        );
        if (existing) {
          return { ...prev, activePaneId: existing.id };
        }
        const hydrated = hydratePrimary(prev.panes, fallbackPrimaryKey);
        const targetId = hydrated.some((p) => p.id === prev.activePaneId)
          ? prev.activePaneId
          : hydrated[0]?.id;
        if (!targetId) {
          const created: SessionPane = {
            id: nextPaneId(),
            mode: "session",
            sessionKey,
            newWorkspaceId: null,
          };
          return {
            panes: [created],
            activePaneId: created.id,
            viewMode: "single",
          };
        }
        return {
          ...prev,
          panes: hydrated.map((p) =>
            p.id === targetId
              ? { ...p, mode: "session", sessionKey, newWorkspaceId: null }
              : p,
          ),
          activePaneId: targetId,
        };
      });
    },
    [],
  );

  const openSessionInSplit = useCallback(
    (session: LocalSessionSummary, fallbackPrimaryKey: string | null) => {
      setState((prev) => {
        const existing = prev.panes.find(
          (p) => p.mode === "session" && p.sessionKey === session.session_key,
        );
        if (existing) {
          return {
            ...prev,
            activePaneId: existing.id,
            viewMode: prev.panes.length >= 2 ? "split" : prev.viewMode,
          };
        }
        // Only one embedded Oteam ChatPage host can be mounted concurrently.
        if (session.provider === "oteam") {
          const existingOteam = prev.panes.find(
            (p) =>
              p.mode === "session" && (p.sessionKey ?? "").startsWith("oteam:"),
          );
          if (existingOteam) {
            return {
              ...prev,
              panes: prev.panes.map((p) =>
                p.id === existingOteam.id
                  ? { ...p, sessionKey: session.session_key }
                  : p,
              ),
              activePaneId: existingOteam.id,
              viewMode: prev.panes.length >= 2 ? "split" : prev.viewMode,
            };
          }
        }
        const hydrated = hydratePrimary(prev.panes, fallbackPrimaryKey);
        if (hydrated.length >= MAX_SESSION_PANES) {
          const targetId = hydrated.some((p) => p.id === prev.activePaneId)
            ? prev.activePaneId
            : hydrated[hydrated.length - 1].id;
          return {
            panes: hydrated.map((p) =>
              p.id === targetId
                ? {
                    ...p,
                    mode: "session",
                    sessionKey: session.session_key,
                    newWorkspaceId: null,
                  }
                : p,
            ),
            activePaneId: targetId,
            viewMode: "split",
          };
        }
        const created: SessionPane = {
          id: nextPaneId(),
          mode: "session",
          sessionKey: session.session_key,
          newWorkspaceId: null,
        };
        return {
          panes: [...hydrated, created],
          activePaneId: created.id,
          viewMode: "split",
        };
      });
    },
    [],
  );

  const openNewInPane = useCallback(
    (
      workspaceId: string | null,
      options?: {
        split?: boolean;
        newTab?: boolean;
        fallbackPrimaryKey?: string | null;
      },
    ) => {
      setState((prev) => {
        const hydrated = hydratePrimary(
          prev.panes,
          options?.fallbackPrimaryKey,
        );
        if (options?.split && hydrated.length < MAX_SESSION_PANES) {
          const created: SessionPane = {
            id: nextPaneId(),
            mode: "new",
            sessionKey: null,
            newWorkspaceId: workspaceId,
          };
          return {
            panes: [...hydrated, created],
            activePaneId: created.id,
            viewMode: "split",
          };
        }
        if (options?.newTab) {
          const active = hydrated.find((p) => p.id === prev.activePaneId);
          if (active?.mode === "new") {
            return {
              ...prev,
              panes: hydrated.map((p) =>
                p.id === active.id ? { ...p, newWorkspaceId: workspaceId } : p,
              ),
              activePaneId: active.id,
              viewMode: "single",
            };
          }
          if (hydrated.length < MAX_OPEN_TABS) {
            const created: SessionPane = {
              id: nextPaneId(),
              mode: "new",
              sessionKey: null,
              newWorkspaceId: workspaceId,
            };
            return {
              panes: [...hydrated, created],
              activePaneId: created.id,
              viewMode: "single",
            };
          }
        }
        const targetId = hydrated.some((p) => p.id === prev.activePaneId)
          ? prev.activePaneId
          : hydrated[0]?.id;
        if (!targetId) {
          const created: SessionPane = {
            id: nextPaneId(),
            mode: "new",
            sessionKey: null,
            newWorkspaceId: workspaceId,
          };
          return {
            panes: [created],
            activePaneId: created.id,
            viewMode: "single",
          };
        }
        return {
          ...prev,
          panes: hydrated.map((p) =>
            p.id === targetId
              ? {
                  ...p,
                  mode: "new",
                  sessionKey: null,
                  newWorkspaceId: workspaceId,
                }
              : p,
          ),
          activePaneId: targetId,
        };
      });
    },
    [],
  );

  const assignPaneSession = useCallback(
    (paneId: string, sessionKey: string) => {
      setState((prev) => ({
        ...prev,
        panes: prev.panes.map((p) =>
          p.id === paneId
            ? { ...p, mode: "session", sessionKey, newWorkspaceId: null }
            : p,
        ),
        activePaneId: paneId,
      }));
    },
    [],
  );

  const closePane = useCallback((paneId: string) => {
    setState((prev) => {
      if (prev.panes.length <= 1) return prev;
      const idx = prev.panes.findIndex((p) => p.id === paneId);
      const next = prev.panes.filter((p) => p.id !== paneId);
      const nextActive =
        paneId === prev.activePaneId
          ? (next[Math.max(0, idx - 1)] ?? next[0])?.id ?? prev.activePaneId
          : prev.activePaneId;
      return {
        panes: next,
        activePaneId: nextActive,
        viewMode: next.length <= 1 ? "single" : prev.viewMode,
      };
    });
  }, []);

  const activePane = useMemo(
    () =>
      state.panes.find((p) => p.id === state.activePaneId) ?? state.panes[0],
    [state.activePaneId, state.panes],
  );

  return {
    panes: state.panes,
    activePane,
    activePaneId: state.activePaneId,
    viewMode: state.viewMode,
    focusPane,
    maximizePane,
    setViewMode,
    openSessionInActivePane,
    openSessionInSplit,
    openNewInPane,
    assignPaneSession,
    closePane,
  };
}
