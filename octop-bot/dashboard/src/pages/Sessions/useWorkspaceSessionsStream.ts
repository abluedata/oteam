import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  workspaceSessionsApi,
  type WorkspaceAgentSession,
  type WorkspaceSessionsOverview,
} from "../../api/modules/workspaceSessions";
import { apiErrorMessage } from "../../utils/apiError";

export function useWorkspaceSessionsStream(statusFilter: "all" | "running") {
  const { t } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;

  const [overview, setOverview] = useState<WorkspaceSessionsOverview | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [liveConnected, setLiveConnected] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await workspaceSessionsApi.list(statusFilter);
      setOverview(data);
    } catch (err) {
      setError(
        apiErrorMessage(
          err,
          tRef.current(
            "workspaceSessions.loadFailed",
            "未能加载工作区智能体会话",
          ),
          tRef.current,
        ),
      );
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (typeof workspaceSessionsApi.subscribe !== "function") return;
    let disposed = false;
    let unsubscribe: (() => void) | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    const connect = () => {
      if (disposed) return;
      unsubscribe?.();
      unsubscribe = workspaceSessionsApi.subscribe(statusFilter, {
        onSnapshot: (snapshot) => {
          if (disposed) return;
          attempt = 0;
          setLiveConnected(true);
          setError("");
          setLoading(false);
          setOverview(snapshot);
        },
        onError: () => {
          if (disposed) return;
          setLiveConnected(false);
          const delay = Math.min(12_000, 3_000 * 2 ** attempt);
          attempt = Math.min(attempt + 1, 3);
          reconnectTimer = window.setTimeout(connect, delay);
        },
      });
    };

    connect();
    return () => {
      disposed = true;
      setLiveConnected(false);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      unsubscribe?.();
    };
  }, [statusFilter]);

  const applyUpdatedSession = useCallback((updated: WorkspaceAgentSession) => {
    setOverview((prev) => {
      if (!prev) return prev;
      let runningTotal = 0;
      const workspaces = prev.workspaces.map((group) => {
        const sessions = group.sessions.map((item) =>
          item.agent_id === updated.agent_id ? updated : item,
        );
        const runningCount = sessions.filter(
          (item) => item.status === "running",
        ).length;
        runningTotal += runningCount;
        return { ...group, sessions, running_count: runningCount };
      });
      return { ...prev, workspaces, running_sessions: runningTotal };
    });
  }, []);

  return {
    overview,
    loading,
    error,
    liveConnected,
    load,
    applyUpdatedSession,
  };
}
