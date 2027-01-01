import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  aiTeamApi,
  type AiTeamAvailableRole,
  type AiTeamCodeSource,
  type AiTeamExperience,
  type AiTeamOverview,
  type AiTeamRequirement,
  type AiTeamTaskDetail,
  type AiTeamTaskSummary,
  type TaskSopRun,
} from "../../../api/modules/octopBot";
import {
  directoryTaskKey,
  preferredDirectoryTask,
  rememberDirectoryTask,
} from "./lastDirectoryTask";
import type { ExpStatusFilter } from "../aiTeam/ExperienceLibraryView";
import type { BoardStatusFilter } from "../aiTeam/TaskBoardView";
import {
  readStoredActiveTeamId,
  resolvePreferredTeamId,
  writeStoredActiveTeamId,
} from "../aiTeamUtils";
import type { ToastFn } from "../TeamAndRoleModals";
import {
  mergeBoundCodeSourceIntoBundle,
  mergeLiveTaskDetailIntoBundle,
  mergePausedTaskDetailIntoBundle,
  mergeStrictTaskDetailIntoOverview,
  mergeTaskListPollIntoBundle,
} from "./workspaceReducers";
import type {
  TaskSubView,
  ToastMessage,
  WorkspaceNavView,
} from "./workspaceSelectors";

interface UseWorkspaceOverviewStateParams {
  authUserId: number | null;
  activeNav: WorkspaceNavView;
  urlGroupId?: string;
  selectFirstTask?: boolean;
  refreshDirectory?: boolean;
  onChangeNav: (next: WorkspaceNavView) => void;
  onSelectTaskUrl?: (groupId: string) => void;
  onSyncSearchItems?: (items: {
    tasks: AiTeamTaskSummary[];
    requirements?: AiTeamRequirement[];
    experiences: AiTeamExperience[];
  }) => void;
}

export function useWorkspaceOverviewState({
  authUserId,
  activeNav,
  urlGroupId,
  selectFirstTask = false,
  refreshDirectory = false,
  onChangeNav,
  onSelectTaskUrl,
  onSyncSearchItems,
}: UseWorkspaceOverviewStateParams) {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastSeq = useRef(1);
  const toastTimers = useRef(new Map<number, number>());
  useEffect(() => {
    const timers = toastTimers.current;
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, []);

  const dismissToast = useCallback((id: number) => {
    window.clearTimeout(toastTimers.current.get(id));
    toastTimers.current.delete(id);
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const toast: ToastFn = useCallback(
    (text, tone = "info", action) => {
      const id = toastSeq.current++;
      setToasts((prev) => [...prev.slice(-3), { id, text, tone, action }]);
      const delay = action ? 6800 : 4000;
      const timer = window.setTimeout(() => dismissToast(id), delay);
      toastTimers.current.set(id, timer);
    },
    [dismissToast],
  );

  const [bundle, setBundle] = useState<AiTeamOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTeamId, setActiveTeamId] = useState<string | null>(() =>
    readStoredActiveTeamId(authUserId),
  );
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(
    urlGroupId ?? null,
  );
  const [taskSubView, setTaskSubView] = useState<TaskSubView>(() =>
    urlGroupId ? "detail" : "board",
  );
  const [boardStatusFilter, setBoardStatusFilter] =
    useState<BoardStatusFilter>("pending");
  const [expStatusFilter, setExpStatusFilter] =
    useState<ExpStatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [urlTaskError, setUrlTaskError] = useState<string | null>(null);

  const loadSeqRef = useRef(0);
  const lastUrlLoadedRef = useRef<string | undefined>(undefined);
  const bundleRef = useRef<AiTeamOverview | null>(bundle);
  bundleRef.current = bundle;
  const queryDefaultsRef = useRef({
    selectedGroupId,
    activeTeamId,
    showArchived,
    authUserId,
  });
  queryDefaultsRef.current = {
    selectedGroupId,
    activeTeamId,
    showArchived,
    authUserId,
  };

  const loadBundle = useCallback(
    async (
      gid?: string | null,
      tid?: string | null,
      includeArchivedOverride?: boolean,
      strictUrlTarget = false,
    ) => {
      const seq = ++loadSeqRef.current;
      const {
        selectedGroupId: curSelectedGroupId,
        activeTeamId: curActiveTeamId,
        showArchived: curShowArchived,
        authUserId: curAuthUserId,
      } = queryDefaultsRef.current;
      const incArch = includeArchivedOverride ?? curShowArchived;

      try {
        if (strictUrlTarget && gid) {
          const initialTid = tid !== undefined ? tid : curActiveTeamId;
          const reusableBundle =
            bundleRef.current &&
            tid === undefined &&
            incArch === curShowArchived
              ? bundleRef.current
              : null;

          let detail: AiTeamTaskDetail;
          let parallelOv: AiTeamOverview | null = null;
          let parallelOvPromise: Promise<AiTeamOverview | null> | null = null;

          if (!reusableBundle) {
            parallelOvPromise = aiTeamApi
              .overview(undefined, initialTid, false, incArch || undefined)
              .catch(() => null);
          }

          try {
            detail = await aiTeamApi.taskDetail(gid);
          } catch (err) {
            if (seq !== loadSeqRef.current) return null;
            const msg =
              err instanceof Error && err.message
                ? err.message
                : "任务不存在或你没有权限查看该任务";
            setUrlTaskError(msg);
            queryDefaultsRef.current.selectedGroupId = null;
            setSelectedGroupId(null);
            try {
              const fallbackOv =
                reusableBundle ??
                (parallelOvPromise ? await parallelOvPromise : null) ??
                (await aiTeamApi.overview(
                  undefined,
                  initialTid,
                  false,
                  incArch || undefined,
                ));
              if (seq === loadSeqRef.current) {
                setBundle({ ...fallbackOv, group: null });
              }
            } catch {
              if (tid === undefined && curActiveTeamId) {
                writeStoredActiveTeamId(curAuthUserId, null);
                queryDefaultsRef.current.activeTeamId = null;
                setActiveTeamId(null);
              }
            }
            return null;
          }
          if (seq !== loadSeqRef.current) return null;
          setUrlTaskError(null);
          const taskTeamId = detail.group.user_group_id || initialTid || null;
          const teamChanged = Boolean(taskTeamId && taskTeamId !== initialTid);
          if (taskTeamId && taskTeamId !== curActiveTeamId) {
            queryDefaultsRef.current.activeTeamId = taskTeamId;
            setActiveTeamId(taskTeamId);
            writeStoredActiveTeamId(curAuthUserId, taskTeamId);
          }
          if (reusableBundle && !teamChanged) {
            parallelOv = reusableBundle;
          } else if (parallelOvPromise && !teamChanged) {
            parallelOv = await parallelOvPromise;
          }
          const ov =
            parallelOv ??
            (await aiTeamApi.overview(
              undefined,
              taskTeamId,
              false,
              incArch || undefined,
            ));
          if (seq !== loadSeqRef.current) return null;
          const merged = mergeStrictTaskDetailIntoOverview(ov, detail, gid);
          setBundle(merged);
          queryDefaultsRef.current.selectedGroupId = detail.group.group_id;
          setSelectedGroupId(detail.group.group_id);
          return merged;
        }

        const requestedGid =
          gid === null ? undefined : gid ?? curSelectedGroupId ?? undefined;
        const effectiveTid = tid !== undefined ? tid : curActiveTeamId;
        let res: AiTeamOverview;
        try {
          res = await aiTeamApi.overview(
            requestedGid,
            effectiveTid,
            false,
            incArch || undefined,
          );
        } catch (overviewErr) {
          if (tid === undefined && curActiveTeamId) {
            writeStoredActiveTeamId(curAuthUserId, null);
            queryDefaultsRef.current.activeTeamId = null;
            setActiveTeamId(null);
            res = await aiTeamApi.overview(
              requestedGid,
              undefined,
              false,
              incArch || undefined,
            );
          } else {
            throw overviewErr;
          }
        }
        if (seq !== loadSeqRef.current) return null;
        if (requestedGid && res.group?.group_id !== requestedGid) {
          setUrlTaskError("任务不存在或你没有权限查看该任务");
          setBundle({ ...res, group: null });
          return null;
        }
        setUrlTaskError(null);
        setBundle(res);
        if (res.group?.group_id) {
          queryDefaultsRef.current.selectedGroupId = res.group.group_id;
          setSelectedGroupId(res.group.group_id);
        }
        if (tid === undefined) {
          const preferredTeamId = resolvePreferredTeamId(
            curAuthUserId ?? res.current_user?.id ?? null,
            res.teams ?? [],
            res.active_team_id,
          );
          if (preferredTeamId && preferredTeamId !== curActiveTeamId) {
            queryDefaultsRef.current.activeTeamId = preferredTeamId;
            setActiveTeamId(preferredTeamId);
          }
        }
        return res;
      } catch (err) {
        if (seq !== loadSeqRef.current) return null;
        toast(
          err instanceof Error ? err.message : "加载协作工作台失败",
          "error",
        );
        return null;
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [toast],
  );

  const openFirstTask =
    useRef<(gid: string, snapshot?: AiTeamOverview) => void>();
  useEffect(() => {
    let active = true;
    if (urlGroupId) {
      queryDefaultsRef.current.selectedGroupId = urlGroupId;
      setSelectedGroupId(urlGroupId);
      setTaskSubView("detail");
      if (lastUrlLoadedRef.current !== urlGroupId) {
        lastUrlLoadedRef.current = urlGroupId;
        void loadBundle(urlGroupId, undefined, undefined, true);
      }
    } else {
      lastUrlLoadedRef.current = undefined;
      setUrlTaskError(null);
      setTaskSubView("board");
      void loadBundle(null).then((snapshot) => {
        if (!active || !refreshDirectory || !snapshot) return;
        const next = preferredDirectoryTask(snapshot, selectFirstTask);
        if (next)
          openFirstTask.current?.(
            next.group_id,
            snapshot.group?.group_id === next.group_id ? snapshot : undefined,
          );
      });
    }
    return () => {
      active = false;
    };
  }, [urlGroupId, activeTeamId, loadBundle, selectFirstTask, refreshDirectory]);

  const activeTask = bundle?.group;
  const historyKey = bundle && directoryTaskKey(bundle);
  const confirmedId =
    activeNav === "tasks" &&
    taskSubView === "detail" &&
    !urlTaskError &&
    activeTask &&
    !activeTask.archived_at &&
    activeTask.group_kind !== "chat" &&
    activeTask.group_id === (urlGroupId ?? selectedGroupId)
      ? activeTask.group_id
      : null;
  useEffect(() => {
    if (historyKey && confirmedId)
      rememberDirectoryTask(historyKey, confirmedId);
  }, [historyKey, confirmedId]);

  // Board auto-refresh: poll lightweight /tasks summary every 3s when visible
  useEffect(() => {
    if (
      activeNav !== "tasks" ||
      (taskSubView !== "board" && !refreshDirectory) ||
      typeof aiTeamApi.listTasks !== "function"
    ) {
      return;
    }
    let disposed = false;
    let inFlight = false;
    let pendingFocusPoll = false;
    let timer: number | null = null;
    const reqTeamId = activeTeamId;
    const reqArchived = showArchived;

    const clearTimer = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };

    const scheduleNext = () => {
      clearTimer();
      if (
        disposed ||
        (typeof document !== "undefined" &&
          document.visibilityState !== "visible")
      ) {
        return;
      }
      timer = window.setTimeout(() => {
        void pollOnce();
      }, 3000);
    };

    const pollOnce = async () => {
      if (disposed) return;
      if (inFlight) {
        pendingFocusPoll = true;
        return;
      }
      if (
        typeof document !== "undefined" &&
        document.visibilityState !== "visible"
      ) {
        return;
      }
      clearTimer();
      inFlight = true;
      try {
        const res = await aiTeamApi.listTasks(
          reqTeamId,
          reqArchived || undefined,
        );
        if (disposed) return;
        if (
          reqTeamId &&
          res.active_team_id &&
          res.active_team_id !== reqTeamId
        ) {
          return;
        }
        setBundle((prev) => mergeTaskListPollIntoBundle(prev, res));
      } catch {
        // ignore transient poll failure
      } finally {
        inFlight = false;
        if (pendingFocusPoll && !disposed) {
          pendingFocusPoll = false;
          void pollOnce();
        } else {
          scheduleNext();
        }
      }
    };

    let lastFocusTriggerAt = 0;
    const onVisibleOrFocus = () => {
      if (
        typeof document === "undefined" ||
        document.visibilityState === "visible"
      ) {
        const now = Date.now();
        if (now - lastFocusTriggerAt < 250) return;
        lastFocusTriggerAt = now;
        void pollOnce();
      }
    };

    scheduleNext();
    document.addEventListener("visibilitychange", onVisibleOrFocus);
    window.addEventListener("focus", onVisibleOrFocus);

    return () => {
      disposed = true;
      clearTimer();
      document.removeEventListener("visibilitychange", onVisibleOrFocus);
      window.removeEventListener("focus", onVisibleOrFocus);
    };
  }, [activeNav, taskSubView, activeTeamId, showArchived, refreshDirectory]);

  const tasks = useMemo(() => bundle?.tasks ?? [], [bundle?.tasks]);
  useEffect(() => {
    onSyncSearchItems?.({
      tasks,
      requirements: bundle?.project_requirements ?? [],
      experiences: bundle?.team_experiences ?? [],
    });
  }, [
    tasks,
    bundle?.project_requirements,
    bundle?.team_experiences,
    onSyncSearchItems,
  ]);

  const navigateToTaskDetail = useCallback(
    (gid: string, preloaded?: AiTeamOverview) => {
      setUrlTaskError(null);
      lastUrlLoadedRef.current = gid;
      queryDefaultsRef.current.selectedGroupId = gid;
      setSelectedGroupId(gid);
      setTaskSubView("detail");
      if (preloaded) {
        setBundle(preloaded);
      }
      if (onSelectTaskUrl) {
        onSelectTaskUrl(gid);
      } else {
        onChangeNav("tasks");
      }
      if (!preloaded) {
        void loadBundle(gid, undefined, undefined, true);
      }
    },
    [loadBundle, onChangeNav, onSelectTaskUrl],
  );

  openFirstTask.current = navigateToTaskDetail;

  const returnToBoard = useCallback(
    (notifyNav = true) => {
      setUrlTaskError(null);
      queryDefaultsRef.current.selectedGroupId = null;
      setSelectedGroupId(null);
      setTaskSubView("board");
      if (notifyNav) {
        onChangeNav("tasks");
      }
    },
    [onChangeNav],
  );

  const openTasksBoardNav = useCallback(() => {
    onChangeNav("tasks");
    setTaskSubView("board");
  }, [onChangeNav]);

  const switchActiveTeam = useCallback(
    (teamId: string | null, draftUserId: number | null) => {
      setUrlTaskError(null);
      queryDefaultsRef.current.selectedGroupId = null;
      queryDefaultsRef.current.activeTeamId = teamId;
      setSelectedGroupId(null);
      setTaskSubView("board");
      setActiveTeamId(teamId);
      writeStoredActiveTeamId(draftUserId, teamId);
      if (urlGroupId) {
        onChangeNav("tasks");
      }
    },
    [onChangeNav, urlGroupId],
  );

  const toggleShowArchived = useCallback(
    (next: boolean) => {
      queryDefaultsRef.current.showArchived = next;
      setShowArchived(next);
      void loadBundle(undefined, undefined, next);
    },
    [loadBundle],
  );

  const applyOverviewSnapshot = useCallback((next: AiTeamOverview) => {
    setBundle(next);
  }, []);

  const patchAvailableRoles = useCallback((roles: AiTeamAvailableRole[]) => {
    setBundle((prev) => (prev ? { ...prev, available_roles: roles } : prev));
  }, []);

  const updateCodeSources = useCallback((items: AiTeamCodeSource[]) => {
    setBundle((prev) => (prev ? { ...prev, code_sources: items } : prev));
  }, []);

  const applyLiveTaskDetail = useCallback(
    (expectedGid: string, detail: AiTeamTaskDetail) => {
      setBundle((prev) =>
        mergeLiveTaskDetailIntoBundle(prev, detail, expectedGid),
      );
    },
    [],
  );

  const applySopRun = useCallback((run: TaskSopRun) => {
    setBundle((prev) =>
      prev?.sop_run?.run_id === run.run_id &&
      prev.sop_run.transitions.length <= run.transitions.length
        ? { ...prev, sop_run: run }
        : prev,
    );
  }, []);

  const applyPausedTaskDetail = useCallback(
    (gid: string, detail: AiTeamTaskDetail) => {
      setBundle((prev) => mergePausedTaskDetailIntoBundle(prev, detail, gid));
    },
    [],
  );

  const applyCodeSourceTaskDetail = useCallback((detail: AiTeamTaskDetail) => {
    setBundle((prev) => mergeBoundCodeSourceIntoBundle(prev, detail));
  }, []);

  return {
    toasts,
    toast,
    dismissToast,
    bundle,
    tasks,
    loading,
    activeTeamId,
    selectedGroupId,
    taskSubView,
    urlTaskError,
    boardStatusFilter,
    setBoardStatusFilter,
    expStatusFilter,
    setExpStatusFilter,
    searchQuery,
    setSearchQuery,
    showArchived,
    toggleShowArchived,
    loadBundle,
    navigateToTaskDetail,
    returnToBoard,
    openTasksBoardNav,
    switchActiveTeam,
    applyOverviewSnapshot,
    patchAvailableRoles,
    updateCodeSources,
    applyLiveTaskDetail,
    applySopRun,
    applyPausedTaskDetail,
    applyCodeSourceTaskDetail,
  };
}

export type WorkspaceOverviewController = ReturnType<
  typeof useWorkspaceOverviewState
>;
