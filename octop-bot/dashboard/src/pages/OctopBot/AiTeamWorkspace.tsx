import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Drawer, Popconfirm } from "antd";
import {
  ChevronDown,
  Compass,
  Menu,
  Plus,
  Search,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import {
  aiTeamApi,
  type AiTeamCitationContext,
  type AiTeamCodeSource,
  type AiTeamDeliverableVersion,
  type AiTeamExecutionPlan,
  type AiTeamExperience,
  type AiTeamOverview,
  type AiTeamPipelineRole,
  type AiTeamRequirement,
  type AiTeamTaskSummary,
  type WorkspaceBot,
} from "../../api/modules/octopBot";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useIsMobile } from "../../hooks/useIsMobile";
import { canAccessKeys, navAllowed, userCan } from "../../utils/permissions";
import {
  clearTourSpotlights,
  DEFAULT_ROLES,
  distillExperienceSentence,
  filterTourSteps,
  highlightTourTargets,
  partitionUserPendingItems,
  readStoredActiveTeamId,
  resolvePreferredTeamId,
  RIGHT_PANEL_STORAGE_KEYS,
  taskStatusMeta,
  writeStoredActiveTeamId,
  type TourStepDef,
  type TourStepId,
} from "./aiTeamUtils";
import { useAiTeamTourState } from "./useAiTeamTourState";
import {
  DeliverableRightPanel,
  type LiveExecutionActivity,
} from "./aiTeam/DeliverableRightPanel";
import {
  ExperienceLibraryView,
  type ExpStatusFilter,
} from "./aiTeam/ExperienceLibraryView";
import { GuidedTourDock } from "./aiTeam/GuidedTourDock";
import {
  HumanAvatar,
  TaskBoardView,
  type BoardStatusFilter,
} from "./aiTeam/TaskBoardView";
import {
  TaskDetailMiddle,
  type QaStreamingState,
} from "./aiTeam/TaskDetailMiddle";
import type { CodeSourceSelection } from "./aiTeam/CodeSourcePicker";
import { GroupChannels } from "./GroupChannels";
import GroupFiles from "./GroupFiles";
import { roomDraft } from "./GroupRoomDraft";
import {
  ApproveExecutionModal,
  CitationProvenanceDrawer,
  CitePickerModal,
  ExperienceEditModal,
  ManualDeliverableModal,
  NewTaskModal,
  RememberExperienceModal,
  RequirementModal,
  RoleLibraryDrawer,
  TaskRolesModal,
  TeamManagementModal,
  TransferApproverModal,
  type ToastAction,
  type ToastFn,
} from "./TeamAndRoleModals";
import styles from "./AiTeamWorkspace.module.less";

interface ReqModalTargetPayload {
  mode: "confirm" | "edit";
  thread_id?: string;
  msg_pk?: number;
  project_id: string;
  req_id?: string;
  title: string;
  statement: string;
}

export type WorkspaceNavView = "tasks" | "exp";

export interface AiTeamWorkspaceProps {
  activeNav: WorkspaceNavView;
  onChangeNav: (next: WorkspaceNavView) => void;
  onOpenChat?: () => void;
  urlGroupId?: string;
  onSelectTaskUrl?: (groupId: string) => void;
  bots: WorkspaceBot[];
  onOpenSearch: () => void;
  onOpenCreateBot: () => void;
  onOpenCreateManaged: () => void;
  onOpenBotSettings: () => void;
  onRefreshNativeWorkspace: () => void;
  onSyncSearchItems?: (items: {
    tasks: AiTeamTaskSummary[];
    requirements?: AiTeamRequirement[];
    experiences: AiTeamExperience[];
  }) => void;
}

interface ToastMessage {
  id: number;
  text: string;
  tone: "info" | "success" | "warn" | "error";
  action?: ToastAction;
}

const FALLBACK_EXECUTION_PLAN: AiTeamExecutionPlan = {
  has_high_risk: false,
  steps: [
    {
      id: "act_doc",
      label: "归档最新版方案并同步给所有参与人",
      risk: "low",
      reversible: true,
      status: "pending",
      risk_note: "可随时撤回",
    },
    {
      id: "act_ticket",
      label: "按方案拆解并创建研发与测试任务单",
      risk: "medium",
      reversible: true,
      status: "pending",
      risk_note: "执行后可一键撤回删除",
    },
    {
      id: "act_notify",
      label: "发送完成通知给任务参与人",
      risk: "low",
      reversible: true,
      status: "pending",
      risk_note: "站内提醒，撤回后同步标记已取消",
    },
  ],
};

const EMPTY_LIST: never[] = [];

export default function AiTeamWorkspace({
  activeNav,
  onChangeNav,
  onOpenChat,
  urlGroupId,
  onSelectTaskUrl,
  bots,
  onOpenSearch,
  onOpenCreateBot,
  onOpenCreateManaged,
  onOpenBotSettings,
  onRefreshNativeWorkspace,
  onSyncSearchItems,
}: AiTeamWorkspaceProps) {
  const authUser = useCurrentUser();
  const mobile = useIsMobile();

  const [bundle, setBundle] = useState<AiTeamOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTeamId, setActiveTeamId] = useState<string | null>(() =>
    readStoredActiveTeamId(authUser?.id ?? null),
  );
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(
    urlGroupId ?? null,
  );
  const [taskSubView, setTaskSubView] = useState<"board" | "detail">(() =>
    urlGroupId ? "detail" : "board",
  );
  const [boardStatusFilter, setBoardStatusFilter] =
    useState<BoardStatusFilter>("pending");
  const [expStatusFilter, setExpStatusFilter] =
    useState<ExpStatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [docModeByTask, setDocModeByTask] = useState<
    Record<string, "doc" | "diff">
  >({});
  const [onlyChangesByTask, setOnlyChangesByTask] = useState<
    Record<string, boolean>
  >({});
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const [rightCollapsed, setRightCollapsed] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(RIGHT_PANEL_STORAGE_KEYS.collapsed);
      if (saved !== null) return saved === "1";
    } catch {
      // ignore
    }
    return typeof window !== "undefined" && window.innerWidth <= 920;
  });
  const [rightWidth, setRightWidth] = useState<number | null>(() => {
    try {
      const saved = localStorage.getItem(RIGHT_PANEL_STORAGE_KEYS.width);
      const parsed = saved ? Number(saved) : NaN;
      return Number.isFinite(parsed) && parsed >= 340 ? parsed : null;
    } catch {
      return null;
    }
  });
  const [resizing, setResizing] = useState(false);
  const appWindowRef = useRef<HTMLDivElement>(null);

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastSeq = useRef(1);
  const toast: ToastFn = useCallback((text, tone = "info", action) => {
    const id = toastSeq.current++;
    setToasts((prev) => [...prev.slice(-3), { id, text, tone, action }]);
    window.setTimeout(
      () => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      },
      action ? 6800 : 4000,
    );
  }, []);

  const [composerText, setComposerText] = useState("");
  const [pendingAttach, setPendingAttach] = useState<{
    name: string;
    content: string;
  } | null>(null);
  const [sendingMsg, setSendingMsg] = useState(false);

  const [taskDrawer, setTaskDrawer] = useState<null | "files" | "channels">(
    null,
  );
  const [teamsModalOpen, setTeamsModalOpen] = useState(false);
  const [rolesDrawerOpen, setRolesDrawerOpen] = useState(false);
  const [taskRolesModalOpen, setTaskRolesModalOpen] = useState(false);
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [newTaskPrefill, setNewTaskPrefill] = useState<{
    name?: string;
    goal?: string;
    input_content?: string;
  } | null>(null);
  const [citeDrawerMsgPk, setCiteDrawerMsgPk] = useState<number | null>(null);
  const [citePickerOpen, setCitePickerOpen] = useState(false);
  const [reqModalTarget, setReqModalTarget] =
    useState<ReqModalTargetPayload | null>(null);
  const [expEditTarget, setExpEditTarget] = useState<AiTeamExperience | null>(
    null,
  );
  const [manualEditOpen, setManualEditOpen] = useState(false);
  const [approveModalOpen, setApproveModalOpen] = useState(false);
  const [transferApproverOpen, setTransferApproverOpen] = useState(false);
  const [rememberModalState, setRememberModalState] = useState<{
    groupId: string;
    sentence: string;
  } | null>(null);
  const tourUserId = authUser?.id ?? bundle?.current_user?.id ?? null;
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
  const markTourStepDone = useCallback(
    (stepId: TourStepId, advanceToStepId?: TourStepId) => {
      markStepDone(stepId, {
        advanceToStepId,
        steps: tourStepsRef.current,
      });
    },
    [markStepDone],
  );

  const [approvingTask, setApprovingTask] = useState(false);
  const [pausingTask, setPausingTask] = useState(false);
  const [resumingTask, setResumingTask] = useState(false);
  const [streamingDraft, setStreamingDraft] = useState("");
  const [liveActivity, setLiveActivity] =
    useState<LiveExecutionActivity | null>(null);
  const [qaStreaming, setQaStreaming] = useState<QaStreamingState | null>(null);
  const [composerModeByTask, setComposerModeByTask] = useState<
    Record<string, "ask" | "revise">
  >({});
  const [countdownLeft, setCountdownLeft] = useState(8);
  const [showArchived, setShowArchived] = useState(false);
  const [narrowViewport, setNarrowViewport] = useState(
    () => typeof window !== "undefined" && window.innerWidth <= 920,
  );
  const [urlTaskError, setUrlTaskError] = useState<string | null>(null);
  const loadSeqRef = useRef(0);

  const loadBundle = useCallback(
    async (
      gid?: string | null,
      tid?: string | null,
      includeArchivedOverride?: boolean,
      strictUrlTarget = false,
    ) => {
      const seq = ++loadSeqRef.current;
      const incArch = includeArchivedOverride ?? showArchived;
      try {
        if (strictUrlTarget && gid) {
          let detail;
          try {
            detail = await aiTeamApi.taskDetail(gid);
          } catch (err) {
            if (seq !== loadSeqRef.current) return null;
            const msg =
              err instanceof Error && err.message
                ? err.message
                : "任务不存在或你没有权限查看该任务";
            setUrlTaskError(msg);
            setSelectedGroupId(null);
            try {
              const fallbackOv = await aiTeamApi.overview(
                undefined,
                tid !== undefined ? tid : activeTeamId,
                false,
                incArch || undefined,
              );
              if (seq === loadSeqRef.current) {
                setBundle({ ...fallbackOv, group: null });
              }
            } catch {
              if (tid === undefined && activeTeamId) {
                writeStoredActiveTeamId(authUser?.id ?? null, null);
                setActiveTeamId(null);
              }
            }
            return null;
          }
          if (seq !== loadSeqRef.current) return null;
          setUrlTaskError(null);
          const taskTeamId =
            detail.group.user_group_id ||
            (tid !== undefined ? tid : activeTeamId) ||
            null;
          if (taskTeamId && taskTeamId !== activeTeamId) {
            setActiveTeamId(taskTeamId);
            writeStoredActiveTeamId(authUser?.id ?? null, taskTeamId);
          }
          const ov = await aiTeamApi.overview(
            undefined,
            taskTeamId,
            false,
            incArch || undefined,
          );
          if (seq !== loadSeqRef.current) return null;
          const mergedRequests = [
            ...(ov.human_requests ?? []).filter((r) => r.group_id !== gid),
            ...(detail.human_requests ?? []),
          ];
          const mergedTasks = ov.tasks.some(
            (t) => t.group_id === detail.group.group_id,
          )
            ? ov.tasks.map((t) =>
                t.group_id === detail.group.group_id ? detail.group : t,
              )
            : [detail.group, ...ov.tasks];
          const merged: AiTeamOverview = {
            ...ov,
            group: detail.group,
            group_messages: detail.group_messages,
            group_citations: detail.group_citations,
            stale_requirement_ids: detail.stale_requirement_ids,
            deliverable_versions: detail.deliverable_versions,
            team_experiences: detail.team_experiences,
            human_requests: mergedRequests,
            tasks: mergedTasks,
          };
          setBundle(merged);
          setSelectedGroupId(detail.group.group_id);
          return merged;
        }

        const requestedGid = gid ?? selectedGroupId ?? undefined;
        const effectiveTid = tid !== undefined ? tid : activeTeamId;
        let res: AiTeamOverview;
        try {
          res = await aiTeamApi.overview(
            requestedGid,
            effectiveTid,
            false,
            incArch || undefined,
          );
        } catch (overviewErr) {
          if (tid === undefined && activeTeamId) {
            writeStoredActiveTeamId(authUser?.id ?? null, null);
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
          setSelectedGroupId(res.group.group_id);
        }
        if (tid === undefined) {
          const preferredTeamId = resolvePreferredTeamId(
            authUser?.id ?? res.current_user?.id ?? null,
            res.teams ?? [],
            res.active_team_id,
          );
          if (preferredTeamId && preferredTeamId !== activeTeamId) {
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
    [selectedGroupId, activeTeamId, showArchived, toast, authUser?.id],
  );

  const lastUrlLoadedRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (urlGroupId) {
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
      void loadBundle(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlGroupId, activeTeamId]);

  useEffect(() => {
    if (!rolesDrawerOpen && !newTaskOpen && !taskRolesModalOpen) return;
    void aiTeamApi
      .roles(activeTeamId)
      .then((roles) =>
        setBundle((prev) =>
          prev ? { ...prev, available_roles: roles } : prev,
        ),
      )
      .catch(() => {
        // ignore
      });
  }, [rolesDrawerOpen, newTaskOpen, taskRolesModalOpen, bots.length, activeTeamId]);

  const openTaskDetail = useCallback(
    (gid: string, preloaded?: AiTeamOverview) => {
      setUrlTaskError(null);
      lastUrlLoadedRef.current = gid;
      setSelectedGroupId(gid);
      setTaskSubView("detail");
      setSelectedVersion(null);
      setMobileSidebarOpen(false);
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

  const selectTask = useCallback(
    (gid: string) => {
      openTaskDetail(gid);
    },
    [openTaskDetail],
  );

  const expectedGroupId =
    taskSubView === "detail"
      ? urlGroupId || selectedGroupId || null
      : selectedGroupId;
  const activeGroup =
    bundle?.group &&
    (!expectedGroupId || bundle.group.group_id === expectedGroupId)
      ? bundle.group
      : null;
  const activeGroupId = activeGroup?.group_id ?? null;
  const switchingTask =
    activeNav === "tasks" &&
    taskSubView === "detail" &&
    !urlTaskError &&
    Boolean(expectedGroupId) &&
    bundle?.group?.group_id !== expectedGroupId;
  const draftUserId = authUser?.id ?? bundle?.current_user?.id ?? null;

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

  const toggleRightCollapsed = useCallback((next?: boolean) => {
    setRightCollapsed((prev) => {
      const val = typeof next === "boolean" ? next : !prev;
      try {
        localStorage.setItem(
          RIGHT_PANEL_STORAGE_KEYS.collapsed,
          val ? "1" : "0",
        );
      } catch {
        // ignore
      }
      return val;
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (activeNav !== "tasks") return;
      if (
        (e.altKey && e.key === "]") ||
        ((e.ctrlKey || e.metaKey) && e.key === "\\")
      ) {
        e.preventDefault();
        toggleRightCollapsed();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeNav, toggleRightCollapsed]);

  useEffect(() => {
    if (!resizing) return;
    let rafId: number | null = null;
    const onMove = (e: PointerEvent) => {
      const rect = appWindowRef.current?.getBoundingClientRect();
      if (!rect || window.innerWidth <= 920) return;
      const clientX = e.clientX;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        const maxW = Math.floor(rect.width * 0.62);
        const next = Math.max(
          340,
          Math.min(maxW, Math.round(rect.right - clientX)),
        );
        setRightWidth(next);
      });
    };
    const onUp = () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      setResizing(false);
      setRightWidth((cur) => {
        if (cur) {
          try {
            localStorage.setItem(RIGHT_PANEL_STORAGE_KEYS.width, String(cur));
          } catch {
            // ignore
          }
        }
        return cur;
      });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [resizing]);

  useEffect(() => {
    const onResize = () => {
      setNarrowViewport(window.innerWidth <= 920);
      const rect = appWindowRef.current?.getBoundingClientRect();
      if (!rect) return;
      if (window.innerWidth <= 920) {
        setRightCollapsed(true);
        return;
      }
      setRightWidth((cur) => {
        if (!cur) return null;
        const maxW = Math.floor(rect.width * 0.62);
        return Math.max(340, Math.min(maxW, cur));
      });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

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

  const canManageAdmin = canAccessKeys(authUser, "admin");
  const canManageLlm = canAccessKeys(authUser, ["providers", "ollama_models"]);
  const canChat = !authUser || navAllowed(authUser, "chat");
  const canTeamTasks = !authUser || navAllowed(authUser, "octop-bot");
  const canTeamExp = !authUser || navAllowed(authUser, "octop-bot-exp");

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
      if (
        (prev === "planning" || prev === "executing" || prev === "checking") &&
        stage === "awaiting_human"
      ) {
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
        const revComments = (bundle?.deliverable_versions ?? [])
          .map((v) => v.human_comment)
          .filter(Boolean);
        const approverId =
          activeGroup?.approver_user_id ?? activeGroup?.owner_user_id;
        const myId = bundle?.current_user?.id ?? authUser?.id ?? 0;
        if (revComments.length > 0 && approverId === myId && canTeamExp) {
          setRememberModalState({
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

    if (stage !== "planning" && stage !== "executing" && stage !== "checking") {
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
    authUser?.id,
    bundle?.current_user?.id,
    bundle?.deliverable_versions,
    canManageLlm,
    canTeamExp,
    toast,
  ]);

  // Board auto-refresh: poll lightweight /tasks summary every 3s when visible (chained after completion)
  useEffect(() => {
    if (
      activeNav !== "tasks" ||
      taskSubView !== "board" ||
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
        setBundle((prev) =>
          prev
            ? {
                ...prev,
                current_user: res.current_user ?? prev.current_user,
                active_team_id: res.active_team_id ?? prev.active_team_id,
                teams: res.teams ?? prev.teams,
                demo_mode: res.demo_mode ?? prev.demo_mode,
                tasks: res.tasks,
                human_requests: res.human_requests ?? prev.human_requests,
                pending_collaborations:
                  res.pending_collaborations ?? prev.pending_collaborations,
              }
            : prev,
        );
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

    void pollOnce();
    document.addEventListener("visibilitychange", onVisibleOrFocus);
    window.addEventListener("focus", onVisibleOrFocus);

    return () => {
      disposed = true;
      clearTimer();
      document.removeEventListener("visibilitychange", onVisibleOrFocus);
      window.removeEventListener("focus", onVisibleOrFocus);
    };
  }, [activeNav, taskSubView, activeTeamId, showArchived]);

  // Persistent detail SSE stream across ALL stages (including awaiting_human collaborator sign-off & revisions)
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
        if (disposed) return;
        setBundle((prev) => {
          if (!prev) return prev;
          if (prev.group && prev.group.group_id !== gid) return prev;
          const otherReqs = (prev.human_requests ?? []).filter(
            (r) => r.group_id !== detail.group.group_id,
          );
          const nextReqs =
            detail.human_requests !== undefined
              ? [...otherReqs, ...detail.human_requests]
              : prev.human_requests;
          const nextTasks = prev.tasks.some(
            (t) => t.group_id === detail.group.group_id,
          )
            ? prev.tasks.map((t) =>
                t.group_id === detail.group.group_id ? detail.group : t,
              )
            : [detail.group, ...prev.tasks];
          return {
            ...prev,
            group: detail.group,
            group_messages: detail.group_messages,
            group_citations: detail.group_citations,
            stale_requirement_ids: detail.stale_requirement_ids,
            deliverable_versions: detail.deliverable_versions,
            team_experiences: detail.team_experiences,
            human_requests: nextReqs,
            tasks: nextTasks,
          };
        });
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
            if (evt.type === "engine_started") {
              setLiveActivity({
                runner: evt.runner || undefined,
                stage: evt.stage || undefined,
                roleName: evt.role_name || undefined,
                thinking: "",
                tools: [],
                totalToolEvents: 0,
              });
              return;
            }
            if (evt.type === "thinking_progress") {
              const snippet =
                typeof evt.text === "string" ? evt.text.trim() : "";
              if (!snippet) return;
              setLiveActivity((prev) => ({
                runner: prev?.runner,
                stage: evt.stage || prev?.stage,
                roleName: evt.role_name || prev?.roleName,
                thinking: snippet,
                tools: prev?.tools ?? [],
                totalToolEvents: prev?.totalToolEvents ?? 0,
              }));
              return;
            }
            if (
              evt.type === "tool_progress" ||
              evt.type === "tool_finished" ||
              evt.type === "permission_blocked"
            ) {
              const rawStatus = String(evt.status || "").toLowerCase();
              const status: "running" | "completed" | "failed" =
                evt.type === "permission_blocked" || rawStatus === "failed"
                  ? "failed"
                  : evt.type === "tool_finished" || rawStatus === "completed"
                  ? "completed"
                  : "running";
              const title =
                evt.type === "permission_blocked"
                  ? `已拦截受限操作: ${evt.title || "tool"}`
                  : String(evt.title || evt.kind || "tool");
              const callId =
                String(evt.call_id || "").trim() ||
                `${evt.stage || "stage"}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
              setLiveActivity((prev) => {
                const prevTools = prev?.tools ?? [];
                const idx = prevTools.findIndex((t) => t.id === callId);
                let nextTools: typeof prevTools;
                let nextCount = prev?.totalToolEvents ?? 0;
                if (idx >= 0) {
                  nextTools = prevTools.map((t, i) =>
                    i === idx
                      ? {
                          ...t,
                          title: title || t.title,
                          status,
                          ts: evt.ts ?? Date.now(),
                        }
                      : t,
                  );
                } else {
                  nextCount += 1;
                  nextTools = [
                    ...prevTools.slice(-11),
                    {
                      id: callId,
                      stage: String(evt.stage || prev?.stage || ""),
                      roleName: evt.role_name || prev?.roleName,
                      title,
                      status,
                      ts: evt.ts ?? Date.now(),
                    },
                  ];
                }
                return {
                  runner: prev?.runner,
                  stage: evt.stage || prev?.stage,
                  roleName: evt.role_name || prev?.roleName,
                  thinking: prev?.thinking,
                  tools: nextTools,
                  totalToolEvents: nextCount,
                };
              });
              return;
            }
            if (evt.type === "qa_started") {
              setQaStreaming({
                agentId: String(evt.agent_id || "ai-executor"),
                roleName: String(evt.role_name || "工作 AI"),
                text: "",
              });
              return;
            }
            if (evt.type === "qa_delta") {
              const delta = typeof evt.delta === "string" ? evt.delta : "";
              if (!delta) return;
              setQaStreaming((prev) => ({
                agentId: prev?.agentId || String(evt.agent_id || "ai-executor"),
                roleName: prev?.roleName || String(evt.role_name || "工作 AI"),
                text: (prev?.text || "") + delta,
                progress: prev?.progress,
              }));
              return;
            }
            if (evt.type === "qa_progress") {
              const progressText =
                typeof evt.title === "string" && evt.title.trim()
                  ? `只读核对：${evt.title.trim()}`
                  : typeof evt.text === "string" && evt.text.trim()
                  ? evt.text.trim()
                  : "";
              if (!progressText) return;
              setQaStreaming((prev) => ({
                agentId: prev?.agentId || String(evt.agent_id || "ai-executor"),
                roleName: prev?.roleName || String(evt.role_name || "工作 AI"),
                text: prev?.text || "",
                progress: progressText,
              }));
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
              const nextStage = String(evt.pipeline_stage || "");
              if (
                nextStage === "planning" ||
                nextStage === "executing" ||
                nextStage === "checking"
              ) {
                setLiveActivity((prev) =>
                  prev
                    ? {
                        ...prev,
                        stage: nextStage,
                        thinking: "",
                        tools: [],
                        totalToolEvents: 0,
                      }
                    : null,
                );
              } else {
                setLiveActivity(null);
              }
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
  }, [activeNav, taskSubView, activeGroupId, activeTeamId]);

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

  const versions = useMemo(
    () => bundle?.deliverable_versions ?? [],
    [bundle?.deliverable_versions],
  );
  const activeRoles: AiTeamPipelineRole[] =
    activeGroup?.pipeline_roles && activeGroup.pipeline_roles.length > 0
      ? activeGroup.pipeline_roles
      : DEFAULT_ROLES;

  const latestVer: AiTeamDeliverableVersion | null = versions[0] ?? null;
  const curVer: AiTeamDeliverableVersion | null = useMemo(() => {
    if (!versions.length) return null;
    if (selectedVersion !== null) {
      const hit = versions.find((v) => v.version === selectedVersion);
      if (hit) return hit;
    }
    return versions[0];
  }, [versions, selectedVersion]);

  const prevVer: AiTeamDeliverableVersion | null = useMemo(() => {
    if (!curVer) return null;
    return versions.find((v) => v.version === curVer.version - 1) ?? null;
  }, [versions, curVer]);

  const isLatestVersion = Boolean(
    curVer && latestVer && curVer.version === latestVer.version,
  );
  const currentUserId = bundle?.current_user?.id ?? authUser?.id ?? 0;
  const currentUserName =
    bundle?.current_user?.display_name ||
    authUser?.display_name ||
    authUser?.username ||
    "我";
  const currentUserRoleTitle =
    bundle?.current_user?.role_title || bundle?.current_user?.job_title || "";

  const approverId =
    activeGroup?.approver_user_id ?? activeGroup?.owner_user_id ?? 0;
  const isTaskApprover = Boolean(activeGroup && approverId === currentUserId);

  const groupCitations = bundle?.group_citations ?? EMPTY_LIST;
  const staleReqIds = bundle?.stale_requirement_ids ?? EMPTY_LIST;
  const staleReqSet = useMemo(() => new Set(staleReqIds), [staleReqIds]);
  const humanRequests = bundle?.human_requests ?? EMPTY_LIST;
  const pendingCollaborations = bundle?.pending_collaborations ?? EMPTY_LIST;
  const users = bundle?.users ?? [];

  const activeDocMode: "doc" | "diff" = useMemo(() => {
    if (!activeGroupId) return "doc";
    const explicit = docModeByTask[activeGroupId];
    if (explicit) return explicit;
    return curVer && curVer.version >= 2 && prevVer ? "diff" : "doc";
  }, [activeGroupId, docModeByTask, curVer, prevVer]);

  const activeOnlyChanges = Boolean(
    activeGroupId && onlyChangesByTask[activeGroupId],
  );

  // Compute pending count badge for current user (canonical SSOT shared with TaskBoardView)
  const myPendingCount = useMemo(
    () =>
      partitionUserPendingItems({
        tasks,
        humanRequests,
        pendingCollaborations,
        userId: currentUserId,
      }).totalPendingCount,
    [tasks, humanRequests, pendingCollaborations, currentUserId],
  );

  const activeRuleCount = useMemo(() => {
    const rCnt = (bundle?.project_requirements ?? []).filter(
      (r) => r.status === "active",
    ).length;
    const eCnt = (bundle?.team_experiences ?? []).filter(
      (e) => e.status === "published",
    ).length;
    return rCnt + eCnt;
  }, [bundle?.project_requirements, bundle?.team_experiences]);

  /* ── Action Handlers ── */

  const activeComposerMode: "ask" | "revise" = activeGroupId
    ? composerModeByTask[activeGroupId] ?? "ask"
    : "ask";

  const handleSendTaskMessage = async (overrideText?: string) => {
    if (!activeGroup || sendingMsg || pausingTask || resumingTask || qaStreaming)
      return;
    const text = (overrideText ?? composerText).trim();
    if (!text && !pendingAttach) return;
    const stage = activeGroup.pipeline_stage;
    const isExecStage =
      stage === "exec_countdown" ||
      stage === "executing_actions" ||
      stage === "exec_stopped";
    const useQaMode =
      Boolean(curVer) &&
      stage !== "need_info" &&
      !isExecStage &&
      !activeGroup.archived_at &&
      activeComposerMode === "ask";

    setSendingMsg(true);
    try {
      if (useQaMode) {
        const responder =
          [...activeRoles].reverse().find((r) => r.role_slot === "executor") ||
          activeRoles[activeRoles.length - 1];
        setQaStreaming({
          agentId: responder?.agent_id || "ai-executor",
          roleName: responder?.name || "工作 AI",
          text: "",
        });
        await aiTeamApi.askTaskQuestion(activeGroup.group_id, {
          text,
          version: curVer?.version ?? null,
          attachment_name: pendingAttach?.name ?? null,
          attachment_content: pendingAttach?.content ?? null,
        });
        if (!overrideText) updateComposerText("");
        setPendingAttach(null);
        await loadBundle(activeGroup.group_id);
      } else {
        const res = await aiTeamApi.postTaskMessage(activeGroup.group_id, {
          text,
          attachment_name: pendingAttach?.name ?? null,
          attachment_content: pendingAttach?.content ?? null,
        });
        if (!overrideText) updateComposerText("");
        setPendingAttach(null);
        await loadBundle(activeGroup.group_id);
        if (res.conflict) {
          toast("大家意见不一致，请先在卡片中选定统一方案", "warn");
        } else if (res.llm_error) {
          toast(res.llm_error, "error");
        } else if (curVer) {
          markTourStepDone("revise_diff");
          toast("已提交修改意见，AI 正在按意见生成新版…", "info");
        }
      }
    } catch (err) {
      if (useQaMode) setQaStreaming(null);
      toast(err instanceof Error ? err.message : "发送失败", "error");
    } finally {
      setSendingMsg(false);
    }
  };

  const handleSubmitRevision = async (comment: string) => {
    const latestVersion = versions[0]?.version ?? curVer?.version;
    if (!activeGroup || !latestVersion) return;
    try {
      const res = await aiTeamApi.rejectDeliverable(
        activeGroup.group_id,
        latestVersion,
        comment,
      );
      await loadBundle(activeGroup.group_id);
      if (res.conflict) {
        toast("发现意见不一致，请先在左侧卡片选定统一方案", "warn");
      } else {
        markTourStepDone("revise_diff");
        toast("已提交修改意见，AI 正在按意见生成新版…", "info");
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "提交修改意见失败", "error");
    }
  };

  const handleAdoptQaAsRevision = (answerText: string) => {
    const clean = answerText.trim();
    if (!clean) return;
    const comment = `请结合以下问答结论修改并完善报告：\n${clean.slice(0, 1200)}`;
    void handleSubmitRevision(comment);
  };

  const handleConfirmApprovedWithPlan = async (confirmedHighRisk: boolean) => {
    if (!activeGroup || !curVer || approvingTask) return;
    setApprovingTask(true);
    const gid = activeGroup.group_id;
    try {
      await aiTeamApi.approveDeliverable(
        gid,
        curVer.version,
        confirmedHighRisk,
      );
      setApproveModalOpen(false);
      markTourStepDone("confirm_approve");
      await loadBundle(gid);
      toast("已批准！8 秒后由 AI 开始执行，点错可立即撤销", "warn", {
        label: "立即撤销",
        onClick: () => {
          void handleCancelExecCountdown(gid);
        },
      });
    } catch (err) {
      toast(err instanceof Error ? err.message : "确认失败", "error");
    } finally {
      setApprovingTask(false);
    }
  };

  const handleStartExecNow = async () => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.startExecutionNow(activeGroup.group_id);
      await loadBundle(activeGroup.group_id);
    } catch (err) {
      toast(err instanceof Error ? err.message : "启动执行失败", "error");
    }
  };

  const handleCancelExecCountdown = async (gidOverride?: string) => {
    const gid = gidOverride || activeGroup?.group_id;
    if (!gid) return;
    try {
      await aiTeamApi.cancelExecution(gid);
      await loadBundle(gid);
      toast("已成功拦截！AI 未执行任何操作", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "撤销失败", "error");
    }
  };

  const handleEmergencyStopExec = async () => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.stopExecution(activeGroup.group_id);
      await loadBundle(activeGroup.group_id);
      toast("已紧急停止 AI 执行，后续未执行步骤已全部拦截", "warn");
    } catch (err) {
      toast(err instanceof Error ? err.message : "停止失败", "error");
    }
  };

  const handleRollbackExec = async () => {
    if (!activeGroup) return;
    try {
      const res = await aiTeamApi.rollbackExecution(activeGroup.group_id);
      await loadBundle(activeGroup.group_id);
      toast(
        res.irreversible_count > 0
          ? `已撤回 ${res.reverted_count} 项可恢复操作，另有 ${res.irreversible_count} 项不可自动撤回，请核对影响`
          : `已撤回全部 ${res.reverted_count} 项操作，任务已退回修改`,
        res.irreversible_count > 0 ? "warn" : "success",
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : "撤回失败", "error");
    }
  };

  const handleQuickConfirmCollaborator = async (gid: string) => {
    try {
      await aiTeamApi.manageCollaborator(gid, { action: "confirm" });
      markTourStepDone("confirm_approve");
      await loadBundle(activeGroup?.group_id ?? undefined);
      toast("已确认你负责的部分没问题 ✓", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "确认失败", "error");
    }
  };

  const handleCodeSourcesChanged = useCallback((items: AiTeamCodeSource[]) => {
    setBundle((prev) => (prev ? { ...prev, code_sources: items } : prev));
  }, []);

  const handleBindTaskCodeSource = async (next: CodeSourceSelection | null) => {
    if (!activeGroup) return;
    try {
      const detail = await aiTeamApi.bindTaskCodeSource(activeGroup.group_id, {
        code_source_id: next ? next.source_id : "",
        code_branch: next?.branch || "",
        code_subdirectory: next?.subdirectory || "",
      });
      setBundle((prev) => {
        if (!prev) return prev;
        const nextTasks = prev.tasks.map((t) =>
          t.group_id === detail.group.group_id ? detail.group : t,
        );
        return {
          ...prev,
          group: detail.group,
          group_messages: detail.group_messages,
          tasks: nextTasks,
        };
      });
      toast(
        next
          ? `已关联代码项目「${detail.group.code_source?.name || ""}」`
          : "已取消代码项目关联",
        "success",
      );
    } catch (err) {
      toast(
        err instanceof Error ? err.message : "更新代码项目关联失败",
        "error",
      );
      throw err;
    }
  };

  const handleInviteCollaborator = async (targetUserId: number) => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.manageCollaborator(activeGroup.group_id, {
        action: "add",
        user_id: targetUserId,
      });
      await loadBundle(activeGroup.group_id);
      toast("已邀请同事参与修改和确认", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "邀请失败", "error");
    }
  };

  const handleRemoveCollaborator = async (targetUserId: number) => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.manageCollaborator(activeGroup.group_id, {
        action: "remove",
        user_id: targetUserId,
      });
      await loadBundle(activeGroup.group_id);
      toast("已移出参与人名单", "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "移除失败", "error");
    }
  };

  const handleSetApprover = async (targetUserId: number) => {
    if (!activeGroup) return;
    try {
      const res = await aiTeamApi.setApprover(
        activeGroup.group_id,
        targetUserId,
      );
      setTransferApproverOpen(false);
      await loadBundle(activeGroup.group_id);
      toast(`已指定 ${res.approver_name} 作为最终确认人`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "指定失败", "error");
    }
  };

  const handleResolveConflict = async (chosenOption: string) => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.resolveConflict(activeGroup.group_id, chosenOption);
      await loadBundle(activeGroup.group_id);
      toast("意见已统一，AI 正在更新方案…", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "处理失败", "error");
    }
  };

  const handleReplyHumanRequest = async (
    requestId: string,
    answer: string,
    saveAsRule: boolean,
  ) => {
    try {
      const res = await aiTeamApi.replyHumanRequest(requestId, {
        answer,
        save_as_rule: saveAsRule,
      });
      if (saveAsRule) markTourStepDone("team_rules");
      await loadBundle(activeGroup?.group_id ?? undefined);
      toast(
        saveAsRule
          ? "已答复并记为团队要求，AI 正在自动修改方案"
          : "已答复，AI 正在自动修改方案",
        "success",
        res.group_id
          ? {
              label: "查看改稿 →",
              onClick: () => selectTask(res.group_id),
            }
          : undefined,
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : "答复失败", "error");
    }
  };

  const handleCreateHumanRequest = async (
    targetUserId: number,
    question: string,
  ) => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.createHumanRequest({
        group_id: activeGroup.group_id,
        target_user_id: targetUserId,
        question,
      });
      await loadBundle(activeGroup.group_id);
      toast("已发给同事确认，会出现在他的「待你处理」中", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "发送问题失败", "error");
    }
  };

  const handlePauseTask = async () => {
    if (!activeGroup || pausingTask) return;
    setPausingTask(true);
    const gid = activeGroup.group_id;
    try {
      const detail = await aiTeamApi.pauseTask(gid);
      setStreamingDraft("");
      if (detail?.group) {
        setBundle((prev) => {
          if (!prev) return prev;
          const nextTasks = prev.tasks.some(
            (t) => t.group_id === detail.group.group_id,
          )
            ? prev.tasks.map((t) =>
                t.group_id === detail.group.group_id ? detail.group : t,
              )
            : [detail.group, ...prev.tasks];
          return {
            ...prev,
            group: prev.group?.group_id === gid ? detail.group : prev.group,
            group_messages:
              prev.group?.group_id === gid
                ? detail.group_messages
                : prev.group_messages,
            deliverable_versions:
              prev.group?.group_id === gid
                ? detail.deliverable_versions
                : prev.deliverable_versions,
            tasks: nextTasks,
          };
        });
      }
      await loadBundle(gid);
      toast("任务已暂停", "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "暂停失败", "error");
    } finally {
      setPausingTask(false);
    }
  };

  const handleResumeTask = async () => {
    if (!activeGroup || resumingTask) return;
    setResumingTask(true);
    const gid = activeGroup.group_id;
    try {
      await aiTeamApi.resumeTask(gid);
      await loadBundle(gid);
      toast("任务已继续，AI 正在生成", "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "继续任务失败", "error");
    } finally {
      setResumingTask(false);
    }
  };

  const handleRetryTask = async () => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.retryTask(activeGroup.group_id);
      await loadBundle(activeGroup.group_id);
      toast("正在重新执行…", "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "重试失败", "error");
    }
  };

  const handleSyncStaleRequirement = async (reqId: string) => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.syncRequirement(activeGroup.group_id, reqId);
      await loadBundle(activeGroup.group_id);
      toast("正在按最新团队要求自动改一版…", "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "同步失败", "error");
    }
  };

  const handleManageReqRef = async (
    action: "attach" | "detach",
    reqId: string,
  ) => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.manageRequirementRef(activeGroup.group_id, action, reqId);
      await loadBundle(activeGroup.group_id);
      toast(
        action === "attach"
          ? "已加入本任务参考要求"
          : "本次任务不再参考这条要求",
        "info",
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : "操作失败", "error");
    }
  };

  const handleRenameTask = async (newName: string) => {
    if (!activeGroup) return;
    try {
      const res = await aiTeamApi.updateTaskSettings(activeGroup.group_id, {
        name: newName,
      });
      setBundle(res);
    } catch (err) {
      toast(err instanceof Error ? err.message : "重命名失败", "error");
    }
  };

  const handleUpdateTaskRoles = async (
    memberAgentIds: string[],
    options?: { resumeAfterSave?: boolean },
  ) => {
    if (!activeGroup) return;
    const gid = activeGroup.group_id;
    try {
      const res = await aiTeamApi.updateTaskSettings(gid, {
        member_agent_ids: memberAgentIds,
      });
      setBundle(res);
      if (options?.resumeAfterSave) {
        setResumingTask(true);
        try {
          await aiTeamApi.resumeTask(gid);
          await loadBundle(gid);
          toast("已更新 AI 分工并继续执行", "success");
        } finally {
          setResumingTask(false);
        }
      } else {
        toast(
          activeGroup.pipeline_stage === "paused"
            ? "已更新本任务 AI 分工，点「继续任务」即可按新分工执行"
            : "已更新本任务 AI 分工，下次修订或重试时生效",
          "success",
        );
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "调整 AI 分工失败", "error");
      throw err;
    }
  };

  const handleArchiveToggle = async (archived: boolean) => {
    if (!activeGroup) return;
    const gid = activeGroup.group_id;
    try {
      await aiTeamApi.archiveTask(gid, archived);
      toast(archived ? "已归档任务" : "已取消归档", "info", {
        label: "撤销",
        onClick: () => {
          void aiTeamApi
            .archiveTask(gid, !archived)
            .then(() => loadBundle(gid));
        },
      });
      if (archived && !showArchived) {
        setUrlTaskError(null);
        setSelectedGroupId(null);
        setTaskSubView("board");
        if (urlGroupId) {
          onChangeNav("tasks");
        }
        await loadBundle(null);
      } else {
        await loadBundle(gid);
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "归档失败", "error");
    }
  };

  const handleDeleteTask = async () => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.deleteTask(activeGroup.group_id);
      setUrlTaskError(null);
      setSelectedGroupId(null);
      setTaskSubView("board");
      if (urlGroupId) {
        onChangeNav("tasks");
      }
      await loadBundle(null);
      toast("已删除任务", "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "删除任务失败", "error");
    }
  };

  const handleDisableExperience = async (exp: AiTeamExperience) => {
    const gid = activeGroup?.group_id;
    await aiTeamApi.disableExperience(exp.exp_id);
    await loadBundle(gid);
    toast(`已停用经验「${exp.title}」`, "info", {
      label: "撤销",
      onClick: () => {
        void aiTeamApi
          .publishExperience(exp.exp_id, {})
          .then(() => loadBundle(gid));
      },
    });
  };

  /* ── Mobile Navigation Drawer ── */
  const sidebarContent = (
    <aside className={styles.sidebar}>
      <div className={styles.userHead}>
        <HumanAvatar userId={currentUserId} name={currentUserName} size="lg" />
        <div className={styles.userInfo}>
          <div className={styles.userName}>{currentUserName}</div>
          <div className={styles.userSub}>
            {currentUserRoleTitle || "团队成员"} ·{" "}
            {bundle?.current_user?.team_name || "协作团队"}
          </div>
        </div>
        {canTeamTasks && (
          <button
            type="button"
            className={styles.newTaskIconBtn}
            aria-label="新建任务"
            onClick={() => {
              setNewTaskPrefill(null);
              setNewTaskOpen(true);
              setMobileSidebarOpen(false);
            }}
          >
            <Plus size={16} />
          </button>
        )}
      </div>

      <nav className={styles.navStack} aria-label="核心空间">
        {canChat && onOpenChat && (
          <button
            type="button"
            className={styles.navTile}
            onClick={() => {
              setMobileSidebarOpen(false);
              onOpenChat();
            }}
          >
            <span className={styles.navTileLabel}>
              <span className={`${styles.navDot} ${styles.dotPurple}`} />
              对话
            </span>
          </button>
        )}

        {canTeamTasks && (
          <button
            type="button"
            className={`${styles.navTile} ${
              activeNav === "tasks" ? styles.navTileActive : ""
            }`}
            onClick={() => {
              onChangeNav("tasks");
              setTaskSubView("board");
              setMobileSidebarOpen(false);
            }}
          >
            <span className={styles.navTileLabel}>
              <span className={`${styles.navDot} ${styles.dotBlue}`} />
              团队任务
            </span>
            {myPendingCount > 0 && (
              <span className={`${styles.cntPill} ${styles.cntPillAmber}`}>
                {myPendingCount}
              </span>
            )}
          </button>
        )}

        {canTeamExp && (
          <button
            type="button"
            className={`${styles.navTile} ${
              activeNav === "exp" ? styles.navTileActive : ""
            }`}
            onClick={() => {
              onChangeNav("exp");
              setMobileSidebarOpen(false);
            }}
          >
            <span className={styles.navTileLabel}>
              <span className={`${styles.navDot} ${styles.dotGreen}`} />
              团队要求
            </span>
            <span className={styles.cntPill}>{activeRuleCount}</span>
          </button>
        )}
      </nav>

      {canTeamTasks && (
        <>
          <div className={styles.secHead}>
            <span>最近任务</span>
            <span>{tasks.length}</span>
          </div>
          <div className={styles.taskList}>
            {tasks.map((task) => {
              const active =
                activeNav === "tasks" &&
                taskSubView === "detail" &&
                activeGroup?.group_id === task.group_id;
              const st = taskStatusMeta(task.pipeline_stage, task);
              const toneCls =
                st.tone === "amber"
                  ? styles.toneAmber
                  : st.tone === "green"
                  ? styles.toneGreen
                  : st.tone === "red"
                  ? styles.toneRed
                  : styles.toneBlue;
              return (
                <button
                  key={task.group_id}
                  type="button"
                  className={`${styles.taskRow} ${
                    active ? styles.taskRowActive : ""
                  }`}
                  onClick={() => selectTask(task.group_id)}
                >
                  {active && <span className={styles.activeBar} />}
                  <span className={styles.taskName}>{task.name}</span>
                  <span className={`${styles.statusText} ${toneCls}`}>
                    {st.label}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </aside>
  );

  const attachedReqIds = useMemo(
    () =>
      new Set(
        groupCitations
          .map((c) => c.requirement_id)
          .filter((x): x is string => Boolean(x)),
      ),
    [groupCitations],
  );

  const isWide = activeNav !== "tasks" || taskSubView === "board";
  const windowClass = [
    styles.appWindow,
    mobile
      ? styles.mobileMode
      : isWide
      ? styles.wideMode
      : rightCollapsed
      ? styles.rightCollapsed
      : "",
  ]
    .filter(Boolean)
    .join(" ");

  const canChannels = userCan(authUser, "channels");

  const tourAnyModalOpen = Boolean(
    mobileSidebarOpen ||
      taskDrawer ||
      teamsModalOpen ||
      rolesDrawerOpen ||
      taskRolesModalOpen ||
      newTaskOpen ||
      citeDrawerMsgPk !== null ||
      citePickerOpen ||
      reqModalTarget ||
      expEditTarget ||
      manualEditOpen ||
      approveModalOpen ||
      transferApproverOpen ||
      rememberModalState,
  );

  const firstActiveTask = useMemo(
    () => tasks.find((t) => !t.archived_at) ?? null,
    [tasks],
  );
  const pickTourDetailTask = useCallback(
    (stepId?: TourStepId) => {
      const unarchived = tasks.filter(
        (t) => !t.archived_at && t.current_version > 0,
      );
      if (stepId === "confirm_approve") {
        if (
          activeGroup &&
          activeGroup.current_version > 0 &&
          activeGroup.pipeline_stage === "awaiting_human"
        ) {
          return activeGroup;
        }
        return (
          unarchived.find((t) => t.pipeline_stage === "awaiting_human") ??
          (activeGroup &&
          activeGroup.current_version > 0 &&
          activeGroup.pipeline_stage !== "approved"
            ? activeGroup
            : null) ??
          unarchived.find((t) => t.pipeline_stage !== "approved") ??
          (activeGroup && activeGroup.current_version > 0
            ? activeGroup
            : null) ??
          unarchived[0] ??
          null
        );
      }
      if (
        activeGroup &&
        activeGroup.current_version > 0 &&
        activeGroup.pipeline_stage !== "approved"
      ) {
        return activeGroup;
      }
      return (
        unarchived.find(
          (t) => t.revision_count > 0 && t.pipeline_stage !== "approved",
        ) ??
        unarchived.find((t) => t.pipeline_stage !== "approved") ??
        (activeGroup && activeGroup.current_version > 0 ? activeGroup : null) ??
        unarchived[0] ??
        null
      );
    },
    [activeGroup, tasks],
  );

  const hasDraftTask = useMemo(
    () =>
      Boolean(
        (activeGroup && activeGroup.current_version > 0) ||
          tasks.some((t) => !t.archived_at && t.current_version > 0),
      ),
    [activeGroup, tasks],
  );
  const availableTourSteps = useMemo(
    () =>
      filterTourSteps({
        canChat: canChat && Boolean(onOpenChat),
        canTeamTasks,
        canTeamExp,
      }),
    [canChat, onOpenChat, canTeamExp, canTeamTasks],
  );
  tourStepsRef.current = availableTourSteps;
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

  const spotlightTimerRef = useRef<number | null>(null);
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
      } else if (step.targetNav === "exp") {
        if (activeNav !== "exp") onChangeNav("exp");
      } else if (step.requiresDetail) {
        const candidate = pickTourDetailTask(step.id);
        if (!candidate) {
          if (userTriggeredFocus) {
            if (firstActiveTask) {
              if (activeNav !== "tasks") onChangeNav("tasks");
              openTaskDetail(firstActiveTask.group_id);
            } else {
              setNewTaskPrefill(null);
              setNewTaskOpen(true);
            }
          }
          return;
        }
        if (activeNav !== "tasks") onChangeNav("tasks");
        setSelectedVersion(null);
        if (
          taskSubView !== "detail" ||
          activeGroup?.group_id !== candidate.group_id
        ) {
          openTaskDetail(candidate.group_id);
        }
        if (rightCollapsed) {
          toggleRightCollapsed(false);
        }
        if (userTriggeredFocus && (mobile || narrowViewport)) {
          setTourMinimized(true);
        }
      } else {
        if (activeNav !== "tasks") onChangeNav("tasks");
        if (taskSubView !== "board") {
          setUrlTaskError(null);
          setSelectedGroupId(null);
          setTaskSubView("board");
          onChangeNav("tasks");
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
      onOpenChat,
      openTaskDetail,
      pickTourDetailTask,
      rightCollapsed,
      setTourMinimized,
      taskSubView,
      toggleRightCollapsed,
      updateTour,
    ],
  );

  // If entering AiTeamWorkspace with an already-active tour (e.g. continuing from Chat),
  // align the view once data finishes loading.
  const entryTourSyncedRef = useRef(false);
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

  return (
    <MotionConfig reducedMotion="user">
      <div
        className={`${styles.root} ${resizing ? styles.resizing : ""}`}
        style={
          !mobile && !isWide && !rightCollapsed && rightWidth
            ? ({
                ["--right-w" as string]: `${rightWidth}px`,
              } as React.CSSProperties)
            : undefined
        }
      >
        {/* Top-Center Frosted Pill Toasts */}
        <div className={styles.toastStack}>
          <AnimatePresence>
            {toasts.map((item) => (
              <motion.div
                key={item.id}
                initial={{ opacity: 0, y: -12, scale: 0.95 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -8, scale: 0.95 }}
                transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                className={`${styles.toastItem} ${
                  item.action ? styles.toastItemInteractive : ""
                } ${
                  item.tone === "success"
                    ? styles.toastSuccess
                    : item.tone === "warn"
                    ? styles.toastWarn
                    : item.tone === "error"
                    ? styles.toastError
                    : styles.toastInfo
                }`}
              >
                <span>{item.text}</span>
                {item.action && (
                  <button
                    type="button"
                    className={styles.toastUndoBtn}
                    onClick={() => {
                      item.action?.onClick();
                      setToasts((prev) => prev.filter((t) => t.id !== item.id));
                    }}
                  >
                    {item.action.label}
                  </button>
                )}
              </motion.div>
            ))}
          </AnimatePresence>
        </div>

        {/* Unified 58px Workspace Chrome Bar */}
        <header className={styles.stageBar}>
          <div className={styles.stageLeft}>
            {mobile && (
              <button
                type="button"
                className={styles.stageBtn}
                aria-label="打开导航菜单"
                onClick={() => setMobileSidebarOpen(true)}
              >
                <Menu size={15} />
              </button>
            )}

            <span className={styles.stageBrand}>
              {activeNav === "exp"
                ? "团队要求"
                : taskSubView === "detail"
                ? "任务详情"
                : "团队任务"}
            </span>

            <button
              type="button"
              className={styles.stageBtn}
              aria-label={`${
                bundle?.current_user?.team_name || "产品研发团队"
              } ▾`}
              onClick={() => setTeamsModalOpen(true)}
            >
              <Users size={14} />
              <span className={styles.teamBtnLabel}>
                {bundle?.current_user?.team_name || "产品研发团队"}
              </span>
              <ChevronDown
                size={13}
                aria-hidden="true"
                className={styles.stageChevron}
              />
            </button>

            {users.length > 0 && (
              <button
                type="button"
                className={`${styles.stageBtn} ${styles.stageAvatarBtn} ${styles.hideOnNarrow}`}
                title="查看团队成员职责分工"
                onClick={() => setTeamsModalOpen(true)}
              >
                <span className={styles.avatarStack}>
                  {users.slice(0, 4).map((u) => (
                    <HumanAvatar
                      key={u.id}
                      userId={u.id}
                      name={u.display_name || u.username}
                      roleTitle={u.role_title || u.job_title}
                    />
                  ))}
                </span>
                <span className={styles.stageMemberMeta}>
                  {users.length} 人 ·{" "}
                  {bundle?.available_roles?.length || DEFAULT_ROLES.length} AI
                </span>
              </button>
            )}
          </div>

          <div className={styles.stageRight}>
            <div className={`${styles.searchWrap} ${styles.hideOnNarrow}`}>
              <Search size={14} className={styles.searchIcon} />
              <input
                type="text"
                className={styles.searchInput}
                placeholder={
                  activeNav === "exp" ? "搜索要求或经验…" : "搜索任务或要求…"
                }
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {searchQuery ? (
                <button
                  type="button"
                  className={styles.searchClear}
                  aria-label="清空搜索"
                  onClick={() => setSearchQuery("")}
                >
                  <X size={12} />
                </button>
              ) : (
                <button
                  type="button"
                  className={styles.stageKbdBtn}
                  title="打开全局搜索 (Ctrl/Cmd + K)"
                  onClick={onOpenSearch}
                >
                  ⌘K
                </button>
              )}
            </div>

            <button
              type="button"
              className={styles.stageBtn}
              aria-label="AI 分工"
              onClick={() => setRolesDrawerOpen(true)}
            >
              <Sparkles size={14} />
              <span className={styles.hideOnNarrow}>AI 分工</span>
            </button>

            {availableTourSteps.length > 0 && (
              <button
                type="button"
                data-tour-entry="top-bar"
                className={styles.stageBtn}
                aria-label="全程引导"
                onClick={() => {
                  if (tourActive) {
                    setTourMinimized(false);
                  } else {
                    setTourWelcomeOpen(true);
                  }
                }}
              >
                <Compass size={14} />
                <span className={styles.hideOnNarrow}>
                  {tourActive
                    ? `全程引导 ${safeTourIdx + 1}/${availableTourSteps.length}`
                    : "全程引导"}
                </span>
              </button>
            )}

            {activeNav === "exp"
              ? canTeamExp && (
                  <>
                    <span className={styles.stageDivider} aria-hidden="true" />

                    <Button
                      type="primary"
                      data-tour-target="create-rule-btn"
                      className={styles.stagePrimaryCta}
                      icon={<Plus size={14} />}
                      onClick={() =>
                        setReqModalTarget({
                          mode: "confirm",
                          project_id: "default",
                          title: "",
                          statement: "",
                        })
                      }
                    >
                      新增要求
                    </Button>
                  </>
                )
              : canTeamTasks && (
                  <>
                    <span className={styles.stageDivider} aria-hidden="true" />

                    <Button
                      type="primary"
                      data-tour-target="new-task-btn"
                      className={styles.stagePrimaryCta}
                      icon={<Plus size={14} />}
                      onClick={() => {
                        setNewTaskPrefill(null);
                        setNewTaskOpen(true);
                      }}
                    >
                      新建任务
                    </Button>
                  </>
                )}

            {bundle?.demo_mode && canManageAdmin && (
              <Popconfirm
                title="确认恢复初始示例数据？"
                description="将重置示例任务与团队要求（模型连接配置保留）。"
                okText="确认重置"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={() => {
                  void aiTeamApi
                    .seedDemo()
                    .then((res) => {
                      setBundle(res);
                      setTaskSubView("board");
                      toast("已恢复默认组织示例", "success");
                    })
                    .catch((e) =>
                      toast(
                        e instanceof Error ? e.message : "重置失败",
                        "error",
                      ),
                    );
                }}
              >
                <button
                  type="button"
                  className={`${styles.stageBtn} ${styles.hideOnNarrow}`}
                >
                  ↺ 重置
                </button>
              </Popconfirm>
            )}
          </div>
        </header>

        {/* Main Workspace Stage */}
        <div
          ref={appWindowRef}
          className={`${windowClass} ${
            !resizing ? styles.rightPanelSmooth : ""
          }`}
        >
          {mobile && (
            <Drawer
              open={mobileSidebarOpen}
              onClose={() => setMobileSidebarOpen(false)}
              placement="left"
              width={276}
              closable={false}
              styles={{ body: { padding: 0 } }}
            >
              {sidebarContent}
            </Drawer>
          )}

          {activeNav === "tasks" && taskSubView === "board" && (
            <TaskBoardView
              currentUser={bundle?.current_user ?? null}
              users={users}
              tasks={tasks}
              activeGroup={activeGroup}
              humanRequests={humanRequests}
              pendingCollaborations={pendingCollaborations}
              requirements={bundle?.project_requirements ?? []}
              experiences={bundle?.team_experiences ?? []}
              boardStatusFilter={boardStatusFilter}
              canManageLlm={canManageLlm}
              showArchived={showArchived}
              searchQuery={searchQuery}
              onToggleShowArchived={(next) => {
                setShowArchived(next);
                void loadBundle(undefined, undefined, next);
              }}
              onChangeFilter={setBoardStatusFilter}
              onSelectTask={selectTask}
              onQuickConfirmCollaborator={handleQuickConfirmCollaborator}
              onReplyHumanRequest={handleReplyHumanRequest}
              canSaveAsRule={canTeamExp}
              onJumpToRules={canTeamExp ? () => onChangeNav("exp") : undefined}
              onOpenNewTask={(prefillPrompt) => {
                setNewTaskPrefill(
                  prefillPrompt ? { goal: prefillPrompt } : null,
                );
                setNewTaskOpen(true);
              }}
            />
          )}

          {activeNav === "tasks" &&
            taskSubView === "detail" &&
            urlTaskError && (
              <section className={styles.widePane}>
                <div
                  style={{ padding: 32, maxWidth: 520, margin: "40px auto" }}
                >
                  <div className={styles.emptyBox}>
                    <div
                      style={{
                        fontSize: 15,
                        fontWeight: 700,
                        color: "var(--text-primary)",
                        marginBottom: 8,
                      }}
                    >
                      无法打开该任务
                    </div>
                    <div
                      style={{
                        fontSize: 13,
                        color: "var(--text-secondary)",
                        marginBottom: 16,
                      }}
                    >
                      {urlTaskError}
                    </div>
                    <Button
                      type="primary"
                      onClick={() => {
                        setUrlTaskError(null);
                        setSelectedGroupId(null);
                        setTaskSubView("board");
                        onChangeNav("tasks");
                      }}
                    >
                      返回团队任务看板
                    </Button>
                  </div>
                </div>
              </section>
            )}

          {activeNav === "tasks" &&
            taskSubView === "detail" &&
            !urlTaskError &&
            switchingTask && (
              <section className={styles.widePane}>
                <div
                  style={{ padding: 32, maxWidth: 520, margin: "40px auto" }}
                >
                  <div className={styles.emptyBox}>正在加载目标任务详情…</div>
                </div>
              </section>
            )}

          {activeNav === "tasks" &&
            taskSubView === "detail" &&
            !urlTaskError &&
            !switchingTask && (
              <>
                <TaskDetailMiddle
                  loading={loading}
                  currentUserId={currentUserId}
                  currentUserDisplayName={currentUserName}
                  users={users}
                  activeGroup={activeGroup}
                  activeRoles={activeRoles}
                  curVer={curVer}
                  canChannels={canChannels}
                  canManageLlm={canManageLlm}
                  rightCollapsed={rightCollapsed}
                  messages={bundle?.group_messages ?? []}
                  groupCitations={groupCitations}
                  requirements={bundle?.project_requirements ?? []}
                  staleReqIds={staleReqIds}
                  humanRequests={humanRequests}
                  composerText={composerText}
                  composerMode={activeComposerMode}
                  onChangeComposerMode={(mode) => {
                    if (!activeGroupId) return;
                    setComposerModeByTask((prev) => ({
                      ...prev,
                      [activeGroupId]: mode,
                    }));
                  }}
                  qaStreaming={qaStreaming}
                  onAdoptQaAsRevision={handleAdoptQaAsRevision}
                  pendingAttach={pendingAttach}
                  sendingMsg={sendingMsg}
                  pausingTask={pausingTask}
                  resumingTask={resumingTask}
                  countdownLeft={countdownLeft}
                  onBackToBoard={() => {
                    setUrlTaskError(null);
                    setSelectedGroupId(null);
                    setTaskSubView("board");
                    onChangeNav("tasks");
                  }}
                  onExpandRightPanel={() => toggleRightCollapsed(false)}
                  onRenameTask={handleRenameTask}
                  onOpenTransferApprover={() => setTransferApproverOpen(true)}
                  onArchiveToggle={handleArchiveToggle}
                  onDeleteTask={handleDeleteTask}
                  onOpenTaskDrawer={setTaskDrawer}
                  onInviteCollaborator={handleInviteCollaborator}
                  onRemoveCollaborator={handleRemoveCollaborator}
                  onDetachRequirement={(reqId) =>
                    handleManageReqRef("detach", reqId)
                  }
                  onSyncStaleRequirement={handleSyncStaleRequirement}
                  onResolveConflict={handleResolveConflict}
                  onReplyHumanRequest={handleReplyHumanRequest}
                  canSaveAsRule={canTeamExp}
                  onCreateHumanRequest={handleCreateHumanRequest}
                  onPauseTask={handlePauseTask}
                  onResumeTask={handleResumeTask}
                  onRetryTask={handleRetryTask}
                  onOpenLlmConfig={onOpenBotSettings}
                  onStartExecNow={handleStartExecNow}
                  onCancelExecCountdown={() => handleCancelExecCountdown()}
                  onEmergencyStopExec={handleEmergencyStopExec}
                  onRollbackExec={handleRollbackExec}
                  onOpenCiteDrawer={setCiteDrawerMsgPk}
                  onOpenCitePicker={() => setCitePickerOpen(true)}
                  onUpdateComposerText={updateComposerText}
                  onSetPendingAttach={setPendingAttach}
                  onSendMessage={(text) => void handleSendTaskMessage(text)}
                  onOpenNewTask={() => {
                    setNewTaskPrefill(null);
                    setNewTaskOpen(true);
                  }}
                  onOpenEditTaskRoles={() => setTaskRolesModalOpen(true)}
                  activeTeamId={activeTeamId ?? bundle?.active_team_id ?? null}
                  codeSources={bundle?.code_sources}
                  onCodeSourcesChanged={handleCodeSourcesChanged}
                  onBindCodeSource={handleBindTaskCodeSource}
                  toast={toast}
                />

                <AnimatePresence>
                  {narrowViewport && !rightCollapsed && (
                    <motion.div
                      key="mobile-right-backdrop"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.18 }}
                      className={styles.mobileRightBackdrop}
                      onClick={() => toggleRightCollapsed(true)}
                    />
                  )}
                </AnimatePresence>

                <DeliverableRightPanel
                  currentUserId={currentUserId}
                  currentUserDisplayName={currentUserName}
                  activeGroup={activeGroup}
                  activeRoles={activeRoles}
                  versions={versions}
                  curVer={curVer}
                  prevVer={prevVer}
                  isLatestVersion={isLatestVersion}
                  isTaskApprover={isTaskApprover}
                  rightCollapsed={rightCollapsed}
                  docMode={activeDocMode}
                  onlyChanges={activeOnlyChanges}
                  resizing={resizing}
                  approving={approvingTask}
                  pausingTask={pausingTask}
                  resumingTask={resumingTask}
                  streamingDraft={streamingDraft}
                  liveActivity={liveActivity}
                  countdownLeft={countdownLeft}
                  groupCitations={groupCitations}
                  staleReqSet={staleReqSet}
                  humanRequests={humanRequests}
                  onToggleRightCollapsed={toggleRightCollapsed}
                  onSelectVersion={(v) => {
                    setSelectedVersion(v);
                    if (activeGroupId && v) {
                      setDocModeByTask((prev) => ({
                        ...prev,
                        [activeGroupId]: v >= 2 ? "diff" : "doc",
                      }));
                    }
                  }}
                  onChangeDocMode={(mode) => {
                    if (!activeGroupId) return;
                    if (mode === "diff") markTourStepDone("revise_diff");
                    setDocModeByTask((prev) => ({
                      ...prev,
                      [activeGroupId]: mode,
                    }));
                  }}
                  onToggleOnlyChanges={() => {
                    if (!activeGroupId) return;
                    setOnlyChangesByTask((prev) => ({
                      ...prev,
                      [activeGroupId]: !prev[activeGroupId],
                    }));
                  }}
                  onSetResizing={setResizing}
                  onResetWidth={() => {
                    setRightWidth(null);
                    try {
                      localStorage.removeItem(RIGHT_PANEL_STORAGE_KEYS.width);
                    } catch {
                      // ignore
                    }
                    toast("已恢复默认宽度", "info");
                  }}
                  onOpenManualEdit={() => setManualEditOpen(true)}
                  onOpenCiteDrawer={setCiteDrawerMsgPk}
                  onConfirmCollaborator={() =>
                    activeGroup
                      ? handleQuickConfirmCollaborator(activeGroup.group_id)
                      : Promise.resolve()
                  }
                  onRequestApprove={() => setApproveModalOpen(true)}
                  onPauseTask={handlePauseTask}
                  onResumeTask={handleResumeTask}
                  canEditRoles={Boolean(
                    activeGroup &&
                      !activeGroup.archived_at &&
                      activeGroup.pipeline_stage !== "approved" &&
                      activeGroup.pipeline_stage !== "exec_countdown" &&
                      activeGroup.pipeline_stage !== "executing_actions" &&
                      activeGroup.pipeline_stage !== "exec_stopped" &&
                      (currentUserId ===
                        (activeGroup.approver_user_id ??
                          activeGroup.owner_user_id) ||
                        currentUserId ===
                          (activeGroup.creator_user_id ??
                            activeGroup.owner_user_id)),
                  )}
                  onOpenEditTaskRoles={() => setTaskRolesModalOpen(true)}
                  onStartExecNow={handleStartExecNow}
                  onCancelExecCountdown={() => handleCancelExecCountdown()}
                  onEmergencyStopExec={handleEmergencyStopExec}
                  onRollbackExec={handleRollbackExec}
                  toast={toast}
                />
              </>
            )}

          {activeNav === "exp" && (
            <ExperienceLibraryView
              currentUserId={currentUserId}
              requirements={bundle?.project_requirements ?? []}
              experiences={bundle?.team_experiences ?? []}
              statusFilter={expStatusFilter}
              searchQuery={searchQuery}
              onChangeFilter={setExpStatusFilter}
              onEditRequirement={(req) =>
                setReqModalTarget({
                  mode: "edit",
                  project_id: req.project_id,
                  req_id: req.req_id,
                  title: req.title,
                  statement: req.statement,
                })
              }
              onEditExperience={setExpEditTarget}
              onDisableExperience={handleDisableExperience}
              onReload={() => loadBundle()}
              toast={toast}
            />
          )}
        </div>

        {/* Drawers & Modals */}
        {taskDrawer === "files" && activeGroup && (
          <GroupFiles
            id={activeGroup.group_id}
            onClose={() => setTaskDrawer(null)}
          />
        )}
        {taskDrawer === "channels" && activeGroup && (
          <Drawer
            open
            onClose={() => setTaskDrawer(null)}
            title="外部渠道绑定"
            width={460}
          >
            <GroupChannels groupId={activeGroup.group_id} />
          </Drawer>
        )}

        <TeamManagementModal
          open={teamsModalOpen}
          onClose={() => setTeamsModalOpen(false)}
          teams={bundle?.teams ?? []}
          members={users}
          activeTeamId={activeTeamId ?? bundle?.active_team_id ?? null}
          onSelectTeam={(tid) => {
            setUrlTaskError(null);
            setSelectedGroupId(null);
            setTaskSubView("board");
            setActiveTeamId(tid);
            writeStoredActiveTeamId(draftUserId, tid);
            if (urlGroupId) {
              onChangeNav("tasks");
            }
          }}
          onChanged={() => {
            void loadBundle(null, activeTeamId);
            onRefreshNativeWorkspace();
          }}
          toast={toast}
        />

        <RoleLibraryDrawer
          open={rolesDrawerOpen}
          onClose={() => setRolesDrawerOpen(false)}
          roles={bundle?.available_roles ?? []}
          activeTeamId={activeTeamId ?? bundle?.active_team_id ?? null}
          hasRunningTask={Boolean(
            activeGroup &&
              (activeGroup.pipeline_stage === "planning" ||
                activeGroup.pipeline_stage === "executing" ||
                activeGroup.pipeline_stage === "checking"),
          )}
          onCreateNativeBot={onOpenCreateBot}
          onCreateManagedBot={onOpenCreateManaged}
          onChanged={() => {
            void loadBundle();
            onRefreshNativeWorkspace();
          }}
          toast={toast}
        />

        <TaskRolesModal
          open={taskRolesModalOpen && Boolean(activeGroup)}
          taskName={activeGroup?.name ?? ""}
          stage={activeGroup?.pipeline_stage}
          currentRoles={activeRoles}
          availableRoles={bundle?.available_roles ?? []}
          pausingTask={pausingTask}
          resumingTask={resumingTask}
          onPauseTask={handlePauseTask}
          onSaveRoles={handleUpdateTaskRoles}
          onOpenRoleLibrary={() => setRolesDrawerOpen(true)}
          onClose={() => setTaskRolesModalOpen(false)}
        />

        <NewTaskModal
          open={newTaskOpen}
          onClose={() => setNewTaskOpen(false)}
          currentUserId={currentUserId}
          users={users}
          availableRoles={bundle?.available_roles ?? []}
          codeSources={bundle?.code_sources}
          onCodeSourcesChanged={handleCodeSourcesChanged}
          activeTeamId={activeTeamId ?? bundle?.active_team_id ?? null}
          prefill={newTaskPrefill}
          onCreated={(res) => {
            markTourStepDone(
              "create_task",
              tourActive && currentTourStep?.id === "create_task"
                ? "revise_diff"
                : undefined,
            );
            if (res.group?.group_id) {
              openTaskDetail(res.group.group_id, res);
              toggleRightCollapsed(false);
            } else {
              setBundle(res);
              onChangeNav("tasks");
              setTaskSubView("board");
            }
          }}
          toast={toast}
        />

        <ApproveExecutionModal
          open={approveModalOpen}
          taskName={activeGroup?.name || "当前任务"}
          plan={activeGroup?.execution_plan ?? FALLBACK_EXECUTION_PLAN}
          approving={approvingTask}
          onClose={() => setApproveModalOpen(false)}
          onConfirm={(confirmedHighRisk) =>
            void handleConfirmApprovedWithPlan(confirmedHighRisk)
          }
        />

        <TransferApproverModal
          open={transferApproverOpen}
          currentApproverId={approverId}
          users={users}
          onClose={() => setTransferApproverOpen(false)}
          onSelectApprover={handleSetApprover}
        />

        <RememberExperienceModal
          open={Boolean(rememberModalState)}
          userName={currentUserName}
          initialSentence={rememberModalState?.sentence || ""}
          onClose={() => setRememberModalState(null)}
          onSave={async (sentence) => {
            const gid = rememberModalState?.groupId;
            setRememberModalState(null);
            await aiTeamApi.createExperience({
              title: sentence.slice(0, 20),
              statement: sentence,
              source_group_id: gid,
              team_id: activeTeamId,
            });
            await loadBundle(gid);
            markTourStepDone("team_rules");
            toast(`已记为 ${currentUserName} 总结的经验！`, "success");
          }}
        />

        <CitationProvenanceDrawer
          msgPk={citeDrawerMsgPk}
          onClose={() => setCiteDrawerMsgPk(null)}
          onEditRequirement={
            canTeamExp
              ? (ctx: AiTeamCitationContext) => {
                  setCiteDrawerMsgPk(null);
                  setReqModalTarget({
                    mode: ctx.requirement ? "edit" : "confirm",
                    thread_id: ctx.thread_id,
                    msg_pk: ctx.msg_pk,
                    project_id: ctx.project_id,
                    req_id: ctx.requirement?.req_id,
                    title: ctx.requirement?.title || ctx.thread_title,
                    statement:
                      ctx.requirement?.statement ||
                      ctx.context_messages.find((m) => m.is_target)?.text ||
                      "",
                  });
                }
              : undefined
          }
        />

        <RequirementModal
          target={reqModalTarget}
          activeTeamId={activeTeamId}
          onClose={() => setReqModalTarget(null)}
          onDone={() => {
            markTourStepDone("team_rules");
            void loadBundle();
          }}
          toast={toast}
        />

        <ExperienceEditModal
          exp={expEditTarget}
          onClose={() => setExpEditTarget(null)}
          onSaved={() => {
            markTourStepDone("team_rules");
            void loadBundle();
          }}
          toast={toast}
        />

        <CitePickerModal
          open={citePickerOpen}
          requirements={bundle?.project_requirements ?? []}
          attachedReqIds={attachedReqIds}
          onClose={() => setCitePickerOpen(false)}
          onAttachReq={(reqId) => handleManageReqRef("attach", reqId)}
        />

        {availableTourSteps.length > 0 && (
          <GuidedTourDock
            steps={availableTourSteps}
            placement={
              activeNav === "tasks" && taskSubView === "detail"
                ? "detail"
                : "workspace"
            }
            canChat={canChat && Boolean(onOpenChat)}
            canTeamTasks={canTeamTasks}
            canTeamExp={canTeamExp}
            tourActive={tourActive}
            tourMinimized={tourMinimized}
            tourStepIdx={safeTourIdx}
            tourCompletedIds={tourCompletedIds}
            tourWelcomeOpen={tourWelcomeOpen}
            tourFinishOpen={tourFinishOpen}
            occluded={tourAnyModalOpen}
            needsTaskFirst={tourNeedsTaskFirst}
            hasInProgressTask={tourHasInProgressTask}
            hasSavedProgress={tourHasSavedProgress}
            onSetMinimized={setTourMinimized}
            onSetActive={(next) => {
              setTourActive(next);
              if (!next) {
                clearTourSpotlight();
              }
            }}
            onSetWelcomeOpen={setTourWelcomeOpen}
            onSetFinishOpen={setTourFinishOpen}
            onStartTour={handleStartTour}
            onRestartTour={handleRestartTour}
            onResumeTour={handleResumeTour}
            onGoToStep={handleGoToTourStep}
            onFocusStepTarget={(idx) => syncTourStepView(idx, true)}
            onOpenNewTask={() => {
              if (!canTeamTasks) return;
              setNewTaskPrefill(null);
              setNewTaskOpen(true);
            }}
            onOpenInProgressTask={() => {
              if (!firstActiveTask) return;
              if (activeNav !== "tasks") onChangeNav("tasks");
              openTaskDetail(firstActiveTask.group_id);
            }}
            onOpenChat={onOpenChat}
            onJumpToRules={() => {
              setTourFinishOpen(false);
              if (canTeamExp) onChangeNav("exp");
            }}
            onJumpToBoard={() => {
              setTourFinishOpen(false);
              if (!canTeamTasks) return;
              setUrlTaskError(null);
              setSelectedGroupId(null);
              setTaskSubView("board");
              onChangeNav("tasks");
            }}
          />
        )}

        <ManualDeliverableModal
          open={manualEditOpen}
          task={activeGroup}
          latestVersion={latestVer}
          onClose={() => setManualEditOpen(false)}
          onSubmitted={async (newVer) => {
            setSelectedVersion(newVer);
            if (activeGroup) {
              setDocModeByTask((prev) => ({
                ...prev,
                [activeGroup.group_id]: newVer >= 2 ? "diff" : "doc",
              }));
              await loadBundle(activeGroup.group_id);
            }
          }}
          toast={toast}
        />
      </div>
    </MotionConfig>
  );
}
