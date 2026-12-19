import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  localSessionsApi,
  type LocalSessionSummary,
  type LocalSessionsOverview,
} from "../../api/modules/localSessions";
import { apiErrorMessage } from "../../utils/apiError";
import { getCachedOverview, setCachedOverview } from "./sessionCaches";

export function useLocalSessionsStream(statusFilter: "all" | "running") {
  const { t } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;

  const [overview, setOverview] = useState<LocalSessionsOverview | null>(() =>
    getCachedOverview(statusFilter),
  );
  const [loading, setLoading] = useState(
    () => getCachedOverview(statusFilter) === null,
  );
  const [error, setError] = useState("");
  const overviewRef = useRef<LocalSessionsOverview | null>(overview);
  overviewRef.current = overview;

  useEffect(() => {
    if (overview) setCachedOverview(statusFilter, overview);
  }, [overview, statusFilter]);

  const load = useCallback(
    async (refreshEngines = false) => {
      if (!overviewRef.current) setLoading(true);
      setError("");
      try {
        const data = await localSessionsApi.list({
          status: statusFilter,
          refreshEngines,
        });
        setCachedOverview(statusFilter, data);
        setOverview(data);
        return true;
      } catch (err) {
        if (!overviewRef.current) {
          setError(
            apiErrorMessage(
              err,
              tRef.current(
                "workspaceSessions.loadFailed",
                "未能加载本地工作区会话",
              ),
              tRef.current,
            ),
          );
        }
        return false;
      } finally {
        setLoading(false);
      }
    },
    [statusFilter],
  );

  useEffect(() => {
    const cached = getCachedOverview(statusFilter);
    if (cached) {
      setOverview(cached);
      setLoading(false);
    }
    let disposed = false;
    let unsubscribe: (() => void) | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    const connect = (skipInitial: boolean) => {
      if (disposed || typeof localSessionsApi.subscribe !== "function") return;
      unsubscribe?.();
      unsubscribe = localSessionsApi.subscribe(
        statusFilter,
        {
          onSnapshot: (snapshot) => {
            if (disposed) return;
            attempt = 0;
            setError("");
            setLoading(false);
            setCachedOverview(statusFilter, snapshot);
            setOverview(snapshot);
          },
          onError: () => {
            if (disposed) return;
            const delay = Math.min(12_000, 3_000 * 2 ** attempt);
            attempt = Math.min(attempt + 1, 3);
            reconnectTimer = window.setTimeout(() => connect(false), delay);
          },
        },
        { skipInitial },
      );
    };

    void load().finally(() => {
      if (!disposed) connect(true);
    });

    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      unsubscribe?.();
    };
  }, [load, statusFilter]);

  const applyUpdatedSession = useCallback((updated: LocalSessionSummary) => {
    setOverview((prev) => {
      if (!prev) return prev;
      const replaceInList = (list: LocalSessionSummary[]) =>
        list.map((item) => {
          if (item.session_key !== updated.session_key) return item;
          // A detail request started before registration may still return the
          // discovery ID. Keep the workspace association from the new snapshot.
          if (
            updated.workspace_id.startsWith("local-") &&
            !item.workspace_id.startsWith("local-") &&
            item.cwd === updated.cwd
          ) {
            return {
              ...updated,
              workspace_id: item.workspace_id,
              workspace_name: item.workspace_name,
              workspace_path: item.workspace_path,
            };
          }
          return updated;
        });
      let runningTotal = 0;
      const workspaces = prev.workspaces.map((group) => {
        const sessions = replaceInList(group.sessions);
        const runningCount = sessions.filter(
          (item) => item.status === "running",
        ).length;
        runningTotal += runningCount;
        return { ...group, sessions, running_count: runningCount };
      });
      return {
        ...prev,
        recent: replaceInList(prev.recent),
        workspaces,
        running_sessions: runningTotal,
      };
    });
  }, []);

  return {
    overview,
    loading,
    error,
    load,
    applyUpdatedSession,
  };
}
