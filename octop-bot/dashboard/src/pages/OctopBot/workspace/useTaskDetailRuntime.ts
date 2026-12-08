import { useCallback, useEffect, useRef, useState } from "react";
import {
  aiTeamApi,
  type AiTeamDeliverableVersion,
  type AiTeamTaskDetail,
  type AiTeamTaskSummary,
} from "../../../api/modules/octopBot";
import type { LiveExecutionActivity } from "../aiTeam/DeliverableRightPanel";
import type { QaStreamingState } from "../aiTeam/TaskDetailMiddle";
import { distillExperienceSentence } from "../aiTeamUtils";
import { roomDraft } from "../GroupRoomDraft";
import type { ToastFn } from "../TeamAndRoleModals";
import {
  reduceLiveActivityFromEvent,
  reduceQaStreamingFromEvent,
} from "./workspaceReducers";
import {
  isRunningPipelineStage,
  type ComposerActionMode,
  type DocViewMode,
  type PendingAttachment,
  type RememberModalState,
  type TaskSubView,
  type WorkspaceNavView,
} from "./workspaceSelectors";

interface UseTaskDetailRuntimeParams {
  activeNav: WorkspaceNavView;
  taskSubView: TaskSubView;
  activeGroup: AiTeamTaskSummary | null;
  activeGroupId: string | null;
  activeTeamId: string | null;
  draftUserId: number | null;
  currentUserId: number;
  deliverableVersions: AiTeamDeliverableVersion[];
  canManageLlm: boolean;
  canTeamExp: boolean;
  toast: ToastFn;
  onApplyLiveTaskDetail: (
    expectedGid: string,
    detail: AiTeamTaskDetail,
  ) => void;
  onPromptRememberExperience: (state: RememberModalState) => void;
}

const LIVE_ONLY_EVENT_TYPES = new Set([
  "engine_started",
  "thinking_progress",
  "tool_progress",
  "tool_finished",
  "permission_blocked",
]);

const QA_STREAM_ONLY_EVENT_TYPES = new Set([
  "qa_started",
  "qa_delta",
  "qa_progress",
]);

export function useTaskDetailRuntime({
  activeNav,
  taskSubView,
  activeGroup,
  activeGroupId,
  activeTeamId,
  draftUserId,
  currentUserId,
  deliverableVersions,
  canManageLlm,
  canTeamExp,
  toast,
  onApplyLiveTaskDetail,
  onPromptRememberExperience,
}: UseTaskDetailRuntimeParams) {
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [docModeByTask, setDocModeByTask] = useState<
    Record<string, DocViewMode>
  >({});
  const [onlyChangesByTask, setOnlyChangesByTask] = useState<
    Record<string, boolean>
  >({});
  const [composerModeByTask, setComposerModeByTask] = useState<
    Record<string, ComposerActionMode>
  >({});

  const [composerText, setComposerText] = useState("");
  const [pendingAttach, setPendingAttach] = useState<PendingAttachment | null>(
    null,
  );

  const [streamingDraft, setStreamingDraft] = useState("");
  const [liveActivity, setLiveActivity] =
    useState<LiveExecutionActivity | null>(null);
  const [qaStreaming, setQaStreaming] = useState<QaStreamingState | null>(null);
  const [countdownLeft, setCountdownLeft] = useState(8);

  useEffect(() => {
    if (!activeGroupId) {
      setComposerText("");
      return;
    }
    const saved = roomDraft(draftUserId, "ai-team:" + activeGroupId).read();
    setComposerText(saved.text || "");
  }, [activeGroupId, draftUserId]);

  const updateComposerText = useCallback(
    (next: string) => {
      setComposerText(next);
      if (activeGroupId) {
        roomDraft(draftUserId, "ai-team:" + activeGroupId).patch({
          text: next,
        });
      }
    },
    [activeGroupId, draftUserId],
  );

  // Sync local countdown display during 8-second post-approval undo buffer
  useEffect(() => {
    if (activeGroup?.pipeline_stage !== "exec_countdown") return;
    const initial = activeGroup.execution?.countdown_left ?? 8;
    setCountdownLeft(initial);
    const timer = window.setInterval(() => {
      setCountdownLeft((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [
    activeGroup?.group_id,
    activeGroup?.pipeline_stage,
    activeGroup?.execution?.countdown_until,
    activeGroup?.execution?.countdown_left,
  ]);

  const selectedVersionRef = useRef<number | null>(selectedVersion);
  selectedVersionRef.current = selectedVersion;

  // Stage transition notifications & remember-experience prompt
  const prevStageRef = useRef<{
    groupId: string;
    stage: string;
    version: number;
  } | null>(null);

  useEffect(() => {
    const gid = activeGroup?.group_id;
    const stage = activeGroup?.pipeline_stage;
    const curVersionNum = activeGroup?.current_version ?? 0;

    if (
      gid &&
      prevStageRef.current &&
      prevStageRef.current.groupId === gid &&
      prevStageRef.current.stage !== stage
    ) {
      const prev = prevStageRef.current.stage;
      const prevVerNum = prevStageRef.current.version;
      if (isRunningPipelineStage(prev) && stage === "awaiting_human") {
        const picked = selectedVersionRef.current;
        const followingLatest = picked === null || picked >= prevVerNum;
        if (followingLatest) {
          setSelectedVersion(null);
        }
        setStreamingDraft("");
        const ver = activeGroup?.current_version ?? 1;
        if (ver >= 2 && followingLatest) {
          setDocModeByTask((m) => ({ ...m, [gid]: "diff" }));
        }
        setComposerModeByTask((m) => ({ ...m, [gid]: "ask" }));
        toast(`第 ${ver} 版方案已生成，请大家核对确认`, "success");
      } else if (stage === "error") {
        setStreamingDraft("");
        toast(
          activeGroup?.error_message ||
            (canManageLlm
              ? "AI 未能完成，请检查模型配置或重试"
              : "AI 未能完成，请联系管理员检查模型连接，完成后在此重试"),
          "error",
        );
      } else if (
        (prev === "exec_countdown" || prev === "executing_actions") &&
        stage === "approved"
      ) {
        const revComments = deliverableVersions
          .map((v) => v.human_comment)
          .filter(Boolean);
        const approverId =
          activeGroup?.approver_user_id ?? activeGroup?.owner_user_id;
        if (
          revComments.length > 0 &&
          approverId === currentUserId &&
          canTeamExp
        ) {
          onPromptRememberExperience({
            groupId: gid,
            sentence: distillExperienceSentence(
              revComments[revComments.length - 1] || "",
            ),
          });
        } else {
          toast(
            `已完成「${activeGroup?.name || "任务"}」全部执行步骤`,
            "success",
          );
        }
      }
    }
    prevStageRef.current =
      gid && stage ? { groupId: gid, stage, version: curVersionNum } : null;

    if (!isRunningPipelineStage(stage)) {
      setStreamingDraft("");
    }
  }, [
    activeGroup?.group_id,
    activeGroup?.pipeline_stage,
    activeGroup?.current_version,
    activeGroup?.error_message,
    activeGroup?.name,
    activeGroup?.approver_user_id,
    activeGroup?.owner_user_id,
    currentUserId,
    deliverableVersions,
    canManageLlm,
    canTeamExp,
    toast,
    onPromptRememberExperience,
  ]);

  // Persistent detail SSE stream across ALL stages
  useEffect(() => {
    setStreamingDraft("");
    setLiveActivity(null);
    const gid = activeGroupId;
    if (activeNav !== "tasks" || taskSubView !== "detail" || !gid) {
      return;
    }

    let reconnectTimer: number | null = null;
    let disposed = false;
    let refreshing = false;
    let pendingRefresh = false;

    const refreshTask = async () => {
      if (disposed) return;
      if (refreshing) {
        pendingRefresh = true;
        return;
      }
      refreshing = true;
      try {
        const detail = await aiTeamApi.taskDetail(gid, activeTeamId);
        if (!disposed) {
          onApplyLiveTaskDetail(gid, detail);
        }
      } catch {
        // ignore transient refresh failure
      } finally {
        refreshing = false;
        if (pendingRefresh && !disposed) {
          pendingRefresh = false;
          void refreshTask();
        }
      }
    };

    let unsub: (() => void) | null = null;
    const connectSse = () => {
      if (disposed || typeof aiTeamApi.subscribeTaskEvents !== "function") {
        return;
      }
      unsub = aiTeamApi.subscribeTaskEvents(
        gid,
        {
          onEvent: (evt) => {
            if (evt.group_id && evt.group_id !== gid) return;
            if (evt.type === "draft_delta" || evt.type === "stage_delta") {
              if (typeof evt.delta === "string" && evt.delta) {
                setStreamingDraft((prev) => prev + evt.delta);
              }
              return;
            }
            if (LIVE_ONLY_EVENT_TYPES.has(evt.type)) {
              setLiveActivity((prev) => reduceLiveActivityFromEvent(prev, evt));
              return;
            }
            if (QA_STREAM_ONLY_EVENT_TYPES.has(evt.type)) {
              setQaStreaming((prev) => reduceQaStreamingFromEvent(prev, evt));
              return;
            }
            if (evt.type === "qa_finished") {
              setQaStreaming(null);
              void refreshTask();
              return;
            }
            if (evt.type === "qa_error") {
              setQaStreaming(null);
              if (evt.error_message) {
                toast(evt.error_message, "error");
              }
              void refreshTask();
              return;
            }
            if (evt.type === "stage_changed") {
              setStreamingDraft("");
              setLiveActivity((prev) => reduceLiveActivityFromEvent(prev, evt));
            }
            void refreshTask();
          },
          onError: () => {
            if (disposed) return;
            void refreshTask();
            reconnectTimer = window.setTimeout(connectSse, 1500);
          },
        },
        activeTeamId,
      );
    };

    let lastDetailFocusAt = 0;
    const onVisibleOrFocus = () => {
      if (
        typeof document === "undefined" ||
        document.visibilityState === "visible"
      ) {
        const now = Date.now();
        if (now - lastDetailFocusAt < 250) return;
        lastDetailFocusAt = now;
        void refreshTask();
      }
    };

    connectSse();
    document.addEventListener("visibilitychange", onVisibleOrFocus);
    window.addEventListener("focus", onVisibleOrFocus);

    return () => {
      setQaStreaming(null);
      disposed = true;
      unsub?.();
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      document.removeEventListener("visibilitychange", onVisibleOrFocus);
      window.removeEventListener("focus", onVisibleOrFocus);
    };
  }, [
    activeNav,
    taskSubView,
    activeGroupId,
    activeTeamId,
    toast,
    onApplyLiveTaskDetail,
  ]);

  const resetSelectedVersion = useCallback(() => {
    setSelectedVersion(null);
  }, []);

  const selectVersion = useCallback(
    (v: number | null) => {
      setSelectedVersion(v);
      if (activeGroupId && v) {
        setDocModeByTask((prev) => ({
          ...prev,
          [activeGroupId]: v >= 2 ? "diff" : "doc",
        }));
      }
    },
    [activeGroupId],
  );

  const changeDocMode = useCallback(
    (mode: DocViewMode) => {
      if (!activeGroupId) return;
      setDocModeByTask((prev) => ({
        ...prev,
        [activeGroupId]: mode,
      }));
    },
    [activeGroupId],
  );

  const toggleOnlyChanges = useCallback(() => {
    if (!activeGroupId) return;
    setOnlyChangesByTask((prev) => ({
      ...prev,
      [activeGroupId]: !prev[activeGroupId],
    }));
  }, [activeGroupId]);

  const changeComposerMode = useCallback(
    (mode: ComposerActionMode) => {
      if (!activeGroupId) return;
      setComposerModeByTask((prev) => ({
        ...prev,
        [activeGroupId]: mode,
      }));
    },
    [activeGroupId],
  );

  const applyManualDeliverableVersion = useCallback(
    (groupId: string, newVer: number) => {
      setSelectedVersion(newVer);
      setDocModeByTask((prev) => ({
        ...prev,
        [groupId]: newVer >= 2 ? "diff" : "doc",
      }));
    },
    [],
  );

  const clearStreamingDraft = useCallback(() => {
    setStreamingDraft("");
  }, []);

  const startOptimisticQaStream = useCallback((state: QaStreamingState) => {
    setQaStreaming(state);
  }, []);

  const clearQaStreaming = useCallback(() => {
    setQaStreaming(null);
  }, []);

  const activeComposerMode: ComposerActionMode = activeGroupId
    ? composerModeByTask[activeGroupId] ?? "ask"
    : "ask";

  return {
    selectedVersion,
    docModeByTask,
    onlyChangesByTask,
    activeComposerMode,
    composerText,
    updateComposerText,
    pendingAttach,
    setPendingAttach,
    streamingDraft,
    clearStreamingDraft,
    liveActivity,
    qaStreaming,
    startOptimisticQaStream,
    clearQaStreaming,
    countdownLeft,
    resetSelectedVersion,
    selectVersion,
    changeDocMode,
    toggleOnlyChanges,
    changeComposerMode,
    applyManualDeliverableVersion,
  };
}

export type TaskDetailRuntimeController = ReturnType<
  typeof useTaskDetailRuntime
>;
