import { useCallback, useState } from "react";
import type { LocalSessionSummary } from "../../api/modules/localSessions";

export const MAX_SESSION_PANES = 3;

export interface SessionPane {
  id: string;
  mode: "session" | "new";
  sessionKey: string | null;
  newWorkspaceId: string | null;
}

interface PaneState {
  panes: SessionPane[];
  activePaneId: string;
}

let paneSeq = 1;
function nextPaneId(): string {
  paneSeq += 1;
  return `pane-${paneSeq}`;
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
  });

  const focusPane = useCallback((paneId: string) => {
    setState((prev) =>
      prev.panes.some((p) => p.id === paneId)
        ? { ...prev, activePaneId: paneId }
        : prev,
    );
  }, []);

  const openSessionInActivePane = useCallback((sessionKey: string) => {
    setState((prev) => {
      const existing = prev.panes.find(
        (p) => p.mode === "session" && p.sessionKey === sessionKey,
      );
      if (existing) {
        return { ...prev, activePaneId: existing.id };
      }
      const targetId = prev.panes.some((p) => p.id === prev.activePaneId)
        ? prev.activePaneId
        : prev.panes[0]?.id;
      if (!targetId) {
        const created: SessionPane = {
          id: nextPaneId(),
          mode: "session",
          sessionKey,
          newWorkspaceId: null,
        };
        return { panes: [created], activePaneId: created.id };
      }
      return {
        panes: prev.panes.map((p) =>
          p.id === targetId
            ? { ...p, mode: "session", sessionKey, newWorkspaceId: null }
            : p,
        ),
        activePaneId: targetId,
      };
    });
  }, []);

  const openSessionInSplit = useCallback(
    (session: LocalSessionSummary, fallbackPrimaryKey: string | null) => {
      setState((prev) => {
        const existing = prev.panes.find(
          (p) => p.mode === "session" && p.sessionKey === session.session_key,
        );
        if (existing) {
          return { ...prev, activePaneId: existing.id };
        }
        // Only one embedded Oteam ChatPage host can be mounted concurrently.
        if (session.provider === "oteam") {
          const existingOteam = prev.panes.find(
            (p) =>
              p.mode === "session" && (p.sessionKey ?? "").startsWith("oteam:"),
          );
          if (existingOteam) {
            return {
              panes: prev.panes.map((p) =>
                p.id === existingOteam.id
                  ? { ...p, sessionKey: session.session_key }
                  : p,
              ),
              activePaneId: existingOteam.id,
            };
          }
        }
        const hydrated = prev.panes.map((p, idx) =>
          idx === 0 && p.mode === "session" && !p.sessionKey
            ? { ...p, sessionKey: fallbackPrimaryKey }
            : p,
        );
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
        };
      });
    },
    [],
  );

  const openNewInPane = useCallback(
    (
      workspaceId: string | null,
      options?: { split?: boolean; fallbackPrimaryKey?: string | null },
    ) => {
      setState((prev) => {
        const hydrated = prev.panes.map((p, idx) =>
          idx === 0 && p.mode === "session" && !p.sessionKey
            ? { ...p, sessionKey: options?.fallbackPrimaryKey ?? null }
            : p,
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
          };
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
          return { panes: [created], activePaneId: created.id };
        }
        return {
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
      return { panes: next, activePaneId: nextActive };
    });
  }, []);

  return {
    panes: state.panes,
    activePaneId: state.activePaneId,
    focusPane,
    openSessionInActivePane,
    openSessionInSplit,
    openNewInPane,
    assignPaneSession,
    closePane,
  };
}
