import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AiTeamTaskSummary } from "../../../api/modules/octopBot";
import {
  clearTourSpotlights,
  filterTourSteps,
  highlightTourTargets,
  type TourStepDef,
  type TourStepId,
} from "../aiTeamUtils";
import { useAiTeamTourState } from "../useAiTeamTourState";
import {
  pickTourDetailCandidate,
  type TaskSubView,
  type WorkspaceNavView,
} from "./workspaceSelectors";

interface UseWorkspaceTourControllerParams {
  tourUserId: number | null;
  loading: boolean;
  urlGroupId?: string;
  activeNav: WorkspaceNavView;
  taskSubView: TaskSubView;
  tasks: AiTeamTaskSummary[];
  activeGroup: AiTeamTaskSummary | null;
  activeGroupId: string | null;
  mobile: boolean;
  narrowViewport: boolean;
  rightCollapsed: boolean;
  tourAnyModalOpen: boolean;
  canChatWithCallback: boolean;
  canTeamTasks: boolean;
  canTeamExp: boolean;
  onOpenChat?: () => void;
  onChangeNav: (next: WorkspaceNavView) => void;
  onOpenTaskDetail: (gid: string) => void;
  onReturnToBoard: () => void;
  onResetSelectedVersion: () => void;
  onExpandRightPanel: () => void;
  onOpenBlankNewTask: () => void;
}

export function useWorkspaceTourController({
  tourUserId,
  loading,
  urlGroupId,
  activeNav,
  taskSubView,
  tasks,
  activeGroup,
  activeGroupId,
  mobile,
  narrowViewport,
  rightCollapsed,
  tourAnyModalOpen,
  canChatWithCallback,
  canTeamTasks,
  canTeamExp,
  onOpenChat,
  onChangeNav,
  onOpenTaskDetail,
  onReturnToBoard,
  onResetSelectedVersion,
  onExpandRightPanel,
  onOpenBlankNewTask,
}: UseWorkspaceTourControllerParams) {
  const {
    tourState,
    setMinimized: setTourMinimized,
    setActive: setTourActive,
    updateTour,
    markStepDone,
  } = useAiTeamTourState(tourUserId, true);

  const {
    active: tourActive,
    minimized: tourMinimized,
    stepIdx: tourStepIdx,
    completed: tourCompletedIds,
  } = tourState;

  const [tourWelcomeOpen, setTourWelcomeOpen] = useState(false);
  const [tourFinishOpen, setTourFinishOpen] = useState(false);
  const tourStepsRef = useRef<readonly TourStepDef[]>([]);
  const spotlightTimerRef = useRef<number | null>(null);
  const entryTourSyncedRef = useRef(false);

  const availableTourSteps = useMemo(
    () =>
      filterTourSteps({
        canChat: canChatWithCallback,
        canTeamTasks,
        canTeamExp,
      }),
    [canChatWithCallback, canTeamExp, canTeamTasks],
  );
  tourStepsRef.current = availableTourSteps;

  const markTourStepDone = useCallback(
    (stepId: TourStepId, advanceToStepId?: TourStepId) => {
      markStepDone(stepId, {
        advanceToStepId,
        steps: tourStepsRef.current,
      });
    },
    [markStepDone],
  );

  const firstActiveTask = useMemo(
    () => tasks.find((t) => !t.archived_at) ?? null,
    [tasks],
  );

  const hasDraftTask = useMemo(
    () =>
      Boolean(
        (activeGroup && activeGroup.current_version > 0) ||
          tasks.some((t) => !t.archived_at && t.current_version > 0),
      ),
    [activeGroup, tasks],
  );

  const safeTourIdx =
    availableTourSteps.length > 0
      ? Math.min(tourStepIdx, availableTourSteps.length - 1)
      : 0;
  const currentTourStep = availableTourSteps[safeTourIdx];
  const tourNeedsTaskFirst = Boolean(
    currentTourStep?.requiresDetail && !hasDraftTask,
  );
  const tourHasInProgressTask = Boolean(tourNeedsTaskFirst && firstActiveTask);
  const tourHasSavedProgress =
    safeTourIdx > 0 ||
    availableTourSteps.some((st) => tourCompletedIds.includes(st.id));

  const clearTourSpotlight = useCallback(() => {
    if (spotlightTimerRef.current !== null) {
      window.clearTimeout(spotlightTimerRef.current);
      spotlightTimerRef.current = null;
    }
    clearTourSpotlights();
  }, []);

  const highlightTourStepTarget = useCallback(
    (idx: number, focusTarget = false) => {
      const step = availableTourSteps[idx];
      if (!step) return;
      highlightTourTargets([step.targetAttr, ...(step.fallbackTargets ?? [])], {
        focusTarget,
        timerRef: spotlightTimerRef,
      });
    },
    [availableTourSteps],
  );

  const syncTourStepView = useCallback(
    (idx: number, userTriggeredFocus = false) => {
      const step = availableTourSteps[idx];
      if (!step) return;
      if (step.targetNav === "chat") {
        if (userTriggeredFocus && onOpenChat) {
          updateTour({
            active: true,
            minimized: false,
            stepIdx: idx,
          });
          onOpenChat();
          return;
        }
        highlightTourStepTarget(idx, false);
        return;
      }
      if (step.targetNav === "exp") {
        if (activeNav !== "exp") onChangeNav("exp");
      } else if (step.requiresDetail) {
        const candidate = pickTourDetailCandidate(tasks, activeGroup, step.id);
        if (!candidate) {
          if (userTriggeredFocus) {
            if (firstActiveTask) {
              if (activeNav !== "tasks") onChangeNav("tasks");
              onOpenTaskDetail(firstActiveTask.group_id);
            } else {
              onOpenBlankNewTask();
            }
          }
          return;
        }
        if (activeNav !== "tasks") onChangeNav("tasks");
        onResetSelectedVersion();
        if (
          taskSubView !== "detail" ||
          activeGroup?.group_id !== candidate.group_id
        ) {
          onOpenTaskDetail(candidate.group_id);
        }
        if (rightCollapsed) {
          onExpandRightPanel();
        }
        if (userTriggeredFocus && (mobile || narrowViewport)) {
          setTourMinimized(true);
        }
      } else {
        if (activeNav !== "tasks") onChangeNav("tasks");
        if (taskSubView !== "board") {
          onReturnToBoard();
        }
      }
      highlightTourStepTarget(idx, userTriggeredFocus);
    },
    [
      activeGroup,
      activeNav,
      availableTourSteps,
      firstActiveTask,
      highlightTourStepTarget,
      mobile,
      narrowViewport,
      onChangeNav,
      onExpandRightPanel,
      onOpenBlankNewTask,
      onOpenChat,
      onOpenTaskDetail,
      onResetSelectedVersion,
      onReturnToBoard,
      rightCollapsed,
      setTourMinimized,
      taskSubView,
      tasks,
      updateTour,
    ],
  );

  useEffect(() => {
    if (loading || entryTourSyncedRef.current) return;
    entryTourSyncedRef.current = true;
    if (!tourActive || tourMinimized || urlGroupId) return;
    if (currentTourStep && currentTourStep.targetNav !== "chat") {
      syncTourStepView(safeTourIdx, false);
    }
  }, [
    loading,
    tourActive,
    tourMinimized,
    urlGroupId,
    currentTourStep,
    safeTourIdx,
    syncTourStepView,
  ]);

  const handleStartTour = useCallback(() => {
    setTourWelcomeOpen(false);
    setTourFinishOpen(false);
    updateTour({
      active: true,
      minimized: false,
      stepIdx: 0,
    });
    syncTourStepView(0, false);
  }, [syncTourStepView, updateTour]);

  const handleRestartTour = useCallback(() => {
    setTourWelcomeOpen(false);
    setTourFinishOpen(false);
    updateTour({
      active: true,
      minimized: false,
      stepIdx: 0,
      completed: [],
    });
    syncTourStepView(0, false);
  }, [syncTourStepView, updateTour]);

  const handleResumeTour = useCallback(() => {
    setTourWelcomeOpen(false);
    setTourFinishOpen(false);
    updateTour({
      active: true,
      minimized: false,
      stepIdx: safeTourIdx,
    });
    syncTourStepView(safeTourIdx, false);
  }, [safeTourIdx, syncTourStepView, updateTour]);

  const handleGoToTourStep = useCallback(
    (idx: number) => {
      if (availableTourSteps.length === 0) return;
      const safeIdx = Math.max(0, Math.min(availableTourSteps.length - 1, idx));
      updateTour({
        active: true,
        minimized: false,
        stepIdx: safeIdx,
      });
      syncTourStepView(safeIdx, false);
    },
    [availableTourSteps.length, syncTourStepView, updateTour],
  );

  const handleSetTourActive = useCallback(
    (next: boolean) => {
      setTourActive(next);
      if (!next) {
        clearTourSpotlight();
      }
    },
    [clearTourSpotlight, setTourActive],
  );

  const handleTopBarTourClick = useCallback(() => {
    if (tourActive) {
      setTourMinimized(false);
    } else {
      setTourWelcomeOpen(true);
    }
  }, [setTourMinimized, tourActive]);

  const handleOpenInProgressTask = useCallback(() => {
    if (!firstActiveTask) return;
    if (activeNav !== "tasks") onChangeNav("tasks");
    onOpenTaskDetail(firstActiveTask.group_id);
  }, [activeNav, firstActiveTask, onChangeNav, onOpenTaskDetail]);

  const handleJumpToRulesFromTour = useCallback(() => {
    setTourFinishOpen(false);
    if (canTeamExp) onChangeNav("exp");
  }, [canTeamExp, onChangeNav]);

  const handleJumpToBoardFromTour = useCallback(() => {
    setTourFinishOpen(false);
    if (!canTeamTasks) return;
    onReturnToBoard();
  }, [canTeamTasks, onReturnToBoard]);

  useEffect(() => {
    if (!tourActive || tourMinimized || tourAnyModalOpen) {
      clearTourSpotlight();
      return;
    }
    highlightTourStepTarget(safeTourIdx, false);
    return clearTourSpotlight;
  }, [
    tourActive,
    tourMinimized,
    tourAnyModalOpen,
    safeTourIdx,
    activeNav,
    taskSubView,
    activeGroupId,
    rightCollapsed,
    clearTourSpotlight,
    highlightTourStepTarget,
  ]);

  return {
    availableTourSteps,
    tourActive,
    tourMinimized,
    safeTourIdx,
    currentTourStep,
    tourCompletedIds,
    tourWelcomeOpen,
    setTourWelcomeOpen,
    tourFinishOpen,
    setTourFinishOpen,
    tourNeedsTaskFirst,
    tourHasInProgressTask,
    tourHasSavedProgress,
    setTourMinimized,
    markTourStepDone,
    syncTourStepView,
    handleStartTour,
    handleRestartTour,
    handleResumeTour,
    handleGoToTourStep,
    handleSetTourActive,
    handleTopBarTourClick,
    handleOpenInProgressTask,
    handleJumpToRulesFromTour,
    handleJumpToBoardFromTour,
  };
}

export type WorkspaceTourController = ReturnType<
  typeof useWorkspaceTourController
>;
