import { useCallback, useMemo, useState } from "react";
import type { LocalSessionSummary } from "../../api/modules/localSessions";
import type { AppReference } from "../../api/modules/workspaceApps";
import { sessionDraftStore } from "./NewSessionHero";

export const MAX_SESSION_PANES = 3;
export const MAX_OPEN_TABS = 8;

export type SessionViewMode = "single" | "split";

export interface SessionPane {
  id: string;
  mode: "session" | "new";
  sessionKey: string | null;
  newWorkspaceId: string | null;
  app?: AppReference;
}

export function canReuseNewPane(pane: SessionPane) {
  if (pane.mode !== "new") return false;
  const saved = sessionDraftStore.get(`new:${pane.id}`);
  return !saved?.draft && !saved?.images?.length;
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
  // Keep extra Oteam tabs available without mounting two Chat stores at once.
  const active = panes.find((p) => p.id === activePaneId);
  const host = active?.sessionKey?.startsWith("oteam:")
    ? active
    : panes.find((p) => p.sessionKey?.startsWith("oteam:"));
  const visible = panes.filter(
    (p) => p === host || !p.sessionKey?.startsWith("oteam:"),
  );
  if (visible.length <= MAX_SESSION_PANES) return visible;
  const activeIdx = visible.findIndex((p) => p.id === activePaneId);
  if (activeIdx < 0) return visible.slice(0, MAX_SESSION_PANES);
  const start = Math.max(
    0,
    Math.min(activeIdx - 1, visible.length - MAX_SESSION_PANES),
  );
  return visible.slice(start, start + MAX_SESSION_PANES);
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
    return (
      allSessions.find(
        (s) =>
          s.session_key === pane.sessionKey ||
          s.pending_session_key === pane.sessionKey,
      ) ?? null
    );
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
      prev.activePaneId !== paneId && prev.panes.some((p) => p.id === paneId)
        ? { ...prev, activePaneId: paneId }
        : prev,
    );
  }, []);

  const syncPaneKeys = useCallback(
    (defaultKey: string | null, aliases: Map<string, string>) => {
      setState((prev) => {
        let changed = false;
        const panes = prev.panes.map((pane, index) => {
          if (pane.mode === "new") return pane;
          const key = pane.sessionKey
            ? aliases.get(pane.sessionKey)
            : index === 0
            ? defaultKey
            : null;
          if (!key || key === pane.sessionKey) return pane;
          changed = true;
          return { ...pane, sessionKey: key };
        });
        return changed ? { ...prev, panes } : prev;
      });
    },
    [],
  );

  const maximizePane = useCallback((paneId: string) => {
    setState((prev) => {
      const target = prev.panes.some((p) => p.id === paneId)
        ? paneId
        : prev.activePaneId;
      return { ...prev, activePaneId: target, viewMode: "single" };
    });
  }, []);

  const setViewMode = useCallback(
    (
      mode: SessionViewMode,
      fallbackPrimaryKey?: string | null,
      fallbackWorkspaceId?: string | null,
    ) => {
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
          newWorkspaceId: fallbackWorkspaceId ?? null,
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
        const hydrated = hydratePrimary(prev.panes, fallbackPrimaryKey);
        const existing = hydrated.find(
          (p) => p.mode === "session" && p.sessionKey === sessionKey,
        );
        if (existing) {
          return { ...prev, panes: hydrated, activePaneId: existing.id };
        }
        const host =
          prev.viewMode === "split" && sessionKey.startsWith("oteam:")
            ? hydrated.find((p) => p.sessionKey?.startsWith("oteam:"))
            : undefined;
        const targetId = host?.id ?? prev.activePaneId;
        return {
          ...prev,
          panes: hydrated.map((p) =>
            p.id === targetId
              ? { id: p.id, mode: "session", sessionKey, newWorkspaceId: null }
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
        const hydrated = hydratePrimary(prev.panes, fallbackPrimaryKey);
        const existing = hydrated.find(
          (p) => p.mode === "session" && p.sessionKey === session.session_key,
        );
        if (existing) {
          return {
            ...prev,
            panes: hydrated,
            activePaneId: existing.id,
            viewMode: prev.panes.length >= 2 ? "split" : prev.viewMode,
          };
        }
        // Only one embedded Oteam ChatPage host can be mounted concurrently.
        if (session.provider === "oteam") {
          const existingOteam = hydrated.find(
            (p) =>
              p.mode === "session" && (p.sessionKey ?? "").startsWith("oteam:"),
          );
          if (existingOteam) {
            return {
              ...prev,
              panes: hydrated.map((p) =>
                p.id === existingOteam.id
                  ? { ...p, sessionKey: session.session_key, app: undefined }
                  : p,
              ),
              activePaneId: existingOteam.id,
              viewMode: prev.panes.length >= 2 ? "split" : prev.viewMode,
            };
          }
        }
        if (hydrated.length >= MAX_SESSION_PANES) {
          const targetId = hydrated.some((p) => p.id === prev.activePaneId)
            ? prev.activePaneId
            : hydrated[hydrated.length - 1].id;
          return {
            panes: hydrated.map((p) =>
              p.id === targetId
                ? {
                    id: p.id,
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

  const openDraftInPane = useCallback(
    (
      workspaceId: string,
      draft: string,
      app: AppReference,
      defaultKey: string | null,
    ) => {
      if (state.panes.length >= MAX_OPEN_TABS) return false;
      const id = nextPaneId();
      sessionDraftStore.set(`new:${id}`, { draft, workspaceId });
      setState((prev) => {
        const panes = hydratePrimary(prev.panes, defaultKey);
        const placeholder =
          panes.length === 1 &&
          panes[0].mode === "session" &&
          !panes[0].sessionKey;
        const next: SessionPane = {
          id,
          mode: "new",
          sessionKey: null,
          newWorkspaceId: workspaceId,
          app,
        };
        return {
          panes: placeholder ? [next] : [...panes, next],
          activePaneId: id,
          viewMode: "single",
        };
      });
      return true;
    },
    [state.panes.length],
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
          if (active && canReuseNewPane(active)) {
            return {
              ...prev,
              panes: hydrated.map((p) =>
                p.id === active.id
                  ? { ...p, newWorkspaceId: workspaceId, app: undefined }
                  : p,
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
          return prev;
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
                  id: p.id,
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
    (paneId: string, sessionKey: string, fromCreation = false) => {
      setState((prev) => {
        const pane = prev.panes.find((p) => p.id === paneId);
        if (!pane || (fromCreation && pane.mode !== "new")) return prev;
        return {
          ...prev,
          panes: prev.panes.map((p) =>
            p.id === paneId
              ? {
                  id: p.id,
                  mode: "session",
                  sessionKey,
                  newWorkspaceId: null,
                  app: fromCreation ? p.app : undefined,
                }
              : p,
          ),
          activePaneId: fromCreation ? prev.activePaneId : paneId,
        };
      });
    },
    [],
  );

  const closePane = useCallback(
    (paneId: string | string[], workspaceId: string | null = null) => {
      const ids = new Set(Array.isArray(paneId) ? paneId : [paneId]);
      setState((prev) => {
        if (prev.panes.length <= 1 && !Array.isArray(paneId)) return prev;
        const idx = prev.panes.findIndex((p) => p.id === prev.activePaneId);
        const next = prev.panes.filter((p) => !ids.has(p.id));
        if (!next.length)
          next.push({
            id: nextPaneId(),
            mode: "new",
            sessionKey: null,
            newWorkspaceId: workspaceId,
          });
        const nextActive = ids.has(prev.activePaneId)
          ? (next[Math.max(0, idx - 1)] ?? next[0])?.id ?? prev.activePaneId
          : prev.activePaneId;
        return {
          panes: next,
          activePaneId: nextActive,
          viewMode: next.length <= 1 ? "single" : prev.viewMode,
        };
      });
    },
    [],
  );

  const activePane = useMemo(
    () =>
      state.panes.find((p) => p.id === state.activePaneId) ?? state.panes[0],
    [state.activePaneId, state.panes],
  );

  const updatePaneWorkspace = useCallback(
    (paneId: string, workspaceId: string | null) => {
      setState((prev) => ({
        ...prev,
        panes: prev.panes.map((p) =>
          p.id === paneId &&
          p.mode === "new" &&
          p.newWorkspaceId !== workspaceId
            ? { ...p, newWorkspaceId: workspaceId }
            : p,
        ),
      }));
    },
    [],
  );

  return {
    panes: state.panes,
    activePane,
    activePaneId: state.activePaneId,
    viewMode: state.viewMode,
    focusPane,
    syncPaneKeys,
    maximizePane,
    setViewMode,
    openSessionInActivePane,
    openSessionInSplit,
    openDraftInPane,
    openNewInPane,
    assignPaneSession,
    updatePaneWorkspace,
    closePane,
  };
}
