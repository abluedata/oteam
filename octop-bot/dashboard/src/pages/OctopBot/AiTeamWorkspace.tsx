import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Drawer, Popconfirm, Tooltip } from "antd";
import { Compass, Menu, Plus, Search, Settings2, Sparkles, Users } from "lucide-react";
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import {
  aiTeamApi,
  type AiTeamCitationContext,
  type AiTeamDeliverableVersion,
  type AiTeamExperience,
  type AiTeamOverview,
  type AiTeamPipelineRole,
  type AiTeamPublicMessage,
  type AiTeamTaskSummary,
  type BotGroup,
  type WorkspaceBot,
} from "../../api/modules/octopBot";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useIsMobile } from "../../hooks/useIsMobile";
import { isBotOnlyDesktop } from "../../utils/desktopBridge";
import { userCan } from "../../utils/permissions";
import type { EmbeddedMessageSlotMeta } from "../Chat/ChatRouteContext";
import {
  DEFAULT_ROLES,
  fmtYuan,
  RIGHT_PANEL_STORAGE_KEYS,
  taskStatusMeta,
  TOUR_STEPS,
  TOUR_STORAGE_KEYS,
} from "./aiTeamUtils";
import { DeliverableRightPanel } from "./aiTeam/DeliverableRightPanel";
import {
  ExperienceLibraryView,
  type ExpStatusFilter,
} from "./aiTeam/ExperienceLibraryView";
import { GuidedTourDock } from "./aiTeam/GuidedTourDock";
import {
  MyAiUnifiedView,
  type ReqModalTargetPayload,
} from "./aiTeam/MyAiUnifiedView";
import { TaskBoardView, type BoardStatusFilter } from "./aiTeam/TaskBoardView";
import {
  TaskDetailMiddle,
  type LiveExecState,
} from "./aiTeam/TaskDetailMiddle";
import { TeamDialogueView } from "./aiTeam/TeamDialogueView";
import { GroupChannels } from "./GroupChannels";
import GroupFiles from "./GroupFiles";
import GroupMemory from "./GroupMemory";
import { roomDraft } from "./GroupRoomDraft";
import ReferenceDialog from "./ReferenceDialog";
import {
  CitationProvenanceDrawer,
  CitePickerModal,
  ExperienceEditModal,
  LlmConfigModal,
  ManualDeliverableModal,
  NewTaskModal,
  RejectDeliverableModal,
  RequirementModal,
  RoleLibraryDrawer,
  TaskSettingsModal,
  TeamManagementModal,
  type ToastAction,
  type ToastFn,
} from "./TeamAndRoleModals";
import styles from "./AiTeamWorkspace.module.less";

export type WorkspaceNavView = "tasks" | "myai" | "team" | "exp" | "chatRoom";

export interface AiTeamWorkspaceProps {
  activeNav: WorkspaceNavView;
  onChangeNav: (next: WorkspaceNavView) => void;
  urlGroupId?: string;
  onSelectTaskUrl?: (groupId: string) => void;
  bots: WorkspaceBot[];
  selectedBot?: WorkspaceBot | null;
  selectedThreadId?: string;
  selectedChatGroup?: BotGroup | null;
  nativeBotDirectory?: React.ReactNode;
  renderNativeBotChat?: (slots: {
    extraHeaderControls: React.ReactNode;
    renderMessageBadge: (msg: EmbeddedMessageSlotMeta) => React.ReactNode;
    renderMessageFooter: (msg: EmbeddedMessageSlotMeta) => React.ReactNode;
  }) => React.ReactNode;
  nativeGroupRoom?: React.ReactNode;
  onOpenSearch: () => void;
  onOpenCreateBot: () => void;
  onOpenCreateManaged: () => void;
  onOpenCreateFreeGroup: () => void;
  onOpenBotSettings: () => void;
  onRefreshNativeWorkspace: () => void;
  onSyncSearchItems?: (items: {
    tasks: AiTeamTaskSummary[];
    experiences: AiTeamExperience[];
  }) => void;
}

interface ToastMessage {
  id: number;
  text: string;
  tone: "info" | "success" | "warn" | "error";
  action?: ToastAction;
}

export default function AiTeamWorkspace({
  activeNav,
  onChangeNav,
  urlGroupId,
  onSelectTaskUrl,
  bots,
  selectedBot,
  selectedThreadId,
  selectedChatGroup,
  nativeBotDirectory,
  renderNativeBotChat,
  nativeGroupRoom,
  onOpenSearch,
  onOpenCreateBot,
  onOpenCreateManaged,
  onOpenCreateFreeGroup,
  onOpenBotSettings,
  onRefreshNativeWorkspace,
  onSyncSearchItems,
}: AiTeamWorkspaceProps) {
  const authUser = useCurrentUser();
  const mobile = useIsMobile();
  const standalone = isBotOnlyDesktop();

  const [bundle, setBundle] = useState<AiTeamOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTeamId, setActiveTeamId] = useState<string | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(
    urlGroupId ?? null,
  );
  const [taskSubView, setTaskSubView] = useState<"board" | "detail">(() =>
    urlGroupId ? "detail" : "board",
  );
  const [boardStatusFilter, setBoardStatusFilter] =
    useState<BoardStatusFilter>("all");
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [rightTab, setRightTab] = useState<"doc" | "audit" | "basis">("doc");
  const [diffVisible, setDiffVisible] = useState(false);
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
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 4200);
  }, []);

  const [composerText, setComposerText] = useState("");
  const [pendingAttach, setPendingAttach] = useState<{
    name: string;
    content: string;
  } | null>(null);
  const [sendingMsg, setSendingMsg] = useState(false);

  const [liveExec, setLiveExec] = useState<LiveExecState>({
    active: false,
    stageIndex: 0,
    revealedCount: 999,
  });
  const liveTimerRef = useRef<number | null>(null);

  const [taskDrawer, setTaskDrawer] = useState<
    null | "files" | "memory" | "channels"
  >(null);
  const [refDialogOpen, setRefDialogOpen] = useState(false);
  const [teamsModalOpen, setTeamsModalOpen] = useState(false);
  const [rolesDrawerOpen, setRolesDrawerOpen] = useState(false);
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [newTaskPrefill, setNewTaskPrefill] = useState<{
    name?: string;
    project_id?: string;
    goal?: string;
    input_content?: string;
    acceptance_criteria?: string;
  } | null>(null);
  const [citeDrawerMsgPk, setCiteDrawerMsgPk] = useState<number | null>(null);
  const [citePickerOpen, setCitePickerOpen] = useState(false);
  const [rejectModalOpen, setRejectModalOpen] = useState(false);
  const [reqModalTarget, setReqModalTarget] =
    useState<ReqModalTargetPayload | null>(null);
  const [expEditTarget, setExpEditTarget] = useState<AiTeamExperience | null>(
    null,
  );
  const [llmModalOpen, setLlmModalOpen] = useState(false);
  const [taskSettingsOpen, setTaskSettingsOpen] = useState(false);
  const [manualEditOpen, setManualEditOpen] = useState(false);
  const [resumingTask, setResumingTask] = useState(false);
  const [approvingTask, setApprovingTask] = useState(false);
  const [streamingDraft, setStreamingDraft] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [narrowViewport, setNarrowViewport] = useState(
    () => typeof window !== "undefined" && window.innerWidth <= 920,
  );

  const [selectedMyAiThreadId, setSelectedMyAiThreadId] = useState<
    string | null
  >(null);
  const [nativeThreadProjectId, setNativeThreadProjectId] =
    useState("default");
  // Private-by-default privacy posture
  const [nativeThreadPublic, setNativeThreadPublic] = useState(false);

  const [teamProjFilter, setTeamProjFilter] = useState("all");
  const [teamSearch, setTeamSearch] = useState("");
  const [teamPublicList, setTeamPublicList] = useState<AiTeamPublicMessage[]>(
    [],
  );
  const [expStatusFilter, setExpStatusFilter] =
    useState<ExpStatusFilter>("all");

  const [tourActive, setTourActive] = useState<boolean>(() => {
    try {
      return localStorage.getItem(TOUR_STORAGE_KEYS.active) === "1";
    } catch {
      return false;
    }
  });
  const [tourStepIdx, setTourStepIdx] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem(TOUR_STORAGE_KEYS.step) || "0");
      return Number.isFinite(n) && n >= 0 && n < TOUR_STEPS.length ? n : 0;
    } catch {
      return 0;
    }
  });
  const [tourMinimized, setTourMinimized] = useState<boolean>(() => {
    try {
      return localStorage.getItem(TOUR_STORAGE_KEYS.minimized) === "1";
    } catch {
      return false;
    }
  });
  const [tourWelcomeOpen, setTourWelcomeOpen] = useState(false);
  const [tourFinishOpen, setTourFinishOpen] = useState(false);
  const [tourBusy, setTourBusy] = useState(false);
  const [tourCompletedIds, setTourCompletedIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(TOUR_STORAGE_KEYS.completed);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed.filter((x): x is string => typeof x === "string")
        : [];
    } catch {
      return [];
    }
  });

  const latestBundleRef = useRef<AiTeamOverview | null>(null);
  useEffect(() => {
    latestBundleRef.current = bundle;
  }, [bundle]);

  const loadBundle = useCallback(
    async (
      gid?: string | null,
      tid?: string | null,
      includeArchivedOverride?: boolean,
    ) => {
      const incArch = includeArchivedOverride ?? showArchived;
      try {
        const res = incArch
          ? await aiTeamApi.overview(
              gid ?? selectedGroupId ?? undefined,
              tid !== undefined ? tid : activeTeamId,
              true,
              true,
            )
          : await aiTeamApi.overview(
              gid ?? selectedGroupId ?? undefined,
              tid !== undefined ? tid : activeTeamId,
            );
        setBundle(res);
        setTeamPublicList(res.public_threads || []);
        if (res.group?.group_id) {
          setSelectedGroupId(res.group.group_id);
        }
        if (res.active_team_id && tid === undefined && !activeTeamId) {
          setActiveTeamId(res.active_team_id);
        }
        if (res.my_ai_threads?.length && !selectedMyAiThreadId) {
          setSelectedMyAiThreadId(res.my_ai_threads[0].thread_id);
        }
        return res;
      } catch (err) {
        toast(
          err instanceof Error ? err.message : "加载智能组织工作台失败",
          "error",
        );
        return null;
      } finally {
        setLoading(false);
      }
    },
    [selectedGroupId, activeTeamId, selectedMyAiThreadId, showArchived, toast],
  );

  useEffect(() => {
    if (urlGroupId) {
      setSelectedGroupId(urlGroupId);
      setTaskSubView("detail");
    } else {
      setTaskSubView("board");
    }
    void loadBundle(urlGroupId ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlGroupId, activeTeamId]);

  useEffect(() => {
    if (!rolesDrawerOpen && !newTaskOpen && !taskSettingsOpen) return;
    void aiTeamApi
      .roles(activeTeamId)
      .then((roles) =>
        setBundle((prev) => (prev ? { ...prev, available_roles: roles } : prev)),
      )
      .catch(() => {
        // ignore transient refresh failure
      });
  }, [rolesDrawerOpen, newTaskOpen, taskSettingsOpen, bots.length, activeTeamId]);

  const selectTask = useCallback(
    (gid: string) => {
      setSelectedGroupId(gid);
      setTaskSubView("detail");
      setDiffVisible(false);
      setRightTab("doc");
      setSelectedVersion(null);
      setLiveExec({ active: false, stageIndex: 0, revealedCount: 999 });
      onChangeNav("tasks");
      onSelectTaskUrl?.(gid);
      setMobileSidebarOpen(false);
      void loadBundle(gid);
    },
    [loadBundle, onChangeNav, onSelectTaskUrl],
  );

  const activeGroup = bundle?.group ?? null;
  const activeGroupId = activeGroup?.group_id ?? null;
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
        roomDraft(draftUserId, "ai-team:" + activeGroupId).patch({ text: next });
      }
    },
    [activeGroupId, draftUserId],
  );

  const toggleRightCollapsed = useCallback((next?: boolean) => {
    setRightCollapsed((prev) => {
      const val = typeof next === "boolean" ? next : !prev;
      try {
        localStorage.setItem(RIGHT_PANEL_STORAGE_KEYS.collapsed, val ? "1" : "0");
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

  useEffect(() => {
    if (activeNav !== "team") return;
    const handle = window.setTimeout(() => {
      void aiTeamApi
        .publicThreads({
          project_id: teamProjFilter === "all" ? undefined : teamProjFilter,
          q: teamSearch.trim() || undefined,
          team_id: activeTeamId,
        })
        .then((rows) => setTeamPublicList(rows))
        .catch(() => {
          // keep cached list on transient error
        });
    }, 180);
    return () => window.clearTimeout(handle);
  }, [activeNav, teamProjFilter, teamSearch, activeTeamId]);

  const triggerLiveExecAnimation = useCallback(
    (roleCount: number, totalMsgs: number) => {
      if (liveTimerRef.current) window.clearInterval(liveTimerRef.current);
      const stages = Math.max(1, roleCount);
      let idx = 0;
      setLiveExec({
        active: true,
        stageIndex: 0,
        revealedCount: Math.max(1, totalMsgs - stages + 1),
      });
      liveTimerRef.current = window.setInterval(() => {
        idx += 1;
        if (idx >= stages) {
          if (liveTimerRef.current) window.clearInterval(liveTimerRef.current);
          liveTimerRef.current = null;
          setLiveExec({ active: false, stageIndex: stages, revealedCount: 999 });
        } else {
          setLiveExec({
            active: true,
            stageIndex: idx,
            revealedCount: Math.max(1, totalMsgs - stages + idx + 1),
          });
        }
      }, 850);
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (liveTimerRef.current) window.clearInterval(liveTimerRef.current);
    };
  }, []);

  // SSE stream with automatic lightweight polling fallback (NO bundle.group_messages in deps!)
  const prevRunningRef = useRef<{ groupId: string; stage: string } | null>(null);
  useEffect(() => {
    const gid = activeGroup?.group_id;
    const stage = activeGroup?.pipeline_stage;
    const isRunningStage =
      stage === "planning" || stage === "executing" || stage === "checking";

    if (!gid || !isRunningStage) {
      setStreamingDraft("");
      if (
        gid &&
        prevRunningRef.current &&
        prevRunningRef.current.groupId === gid &&
        (prevRunningRef.current.stage === "planning" ||
          prevRunningRef.current.stage === "executing" ||
          prevRunningRef.current.stage === "checking")
      ) {
        if (stage === "awaiting_human") {
          setSelectedVersion(null);
          const hasLlmErr = (latestBundleRef.current?.group_messages ?? []).some(
            (m) => m.slot.startsWith("system:llm_error"),
          );
          toast(
            hasLlmErr
              ? `任务已完成（存在模型调用降级告警，v${activeGroup?.current_version ?? 1} 待测试）`
              : `任务流水线执行完成，v${activeGroup?.current_version ?? 1} 已提交待测试 ✓`,
            hasLlmErr ? "warn" : "success",
          );
        } else if (stage === "halted") {
          toast("流水线已停止或触发熔断，请人工接管", "warn");
        }
      }
      prevRunningRef.current = gid && stage ? { groupId: gid, stage } : null;
      return;
    }

    setStreamingDraft("");
    prevRunningRef.current = { groupId: gid, stage };
    let pollTimer: number | null = null;
    let disposed = false;

    const refreshTask = async () => {
      try {
        const detail = await aiTeamApi.taskDetail(gid, activeTeamId);
        if (disposed) return;
        setBundle((prev) =>
          prev
            ? {
                ...prev,
                group: detail.group,
                group_messages: detail.group_messages,
                group_citations: detail.group_citations,
                stale_requirement_ids: detail.stale_requirement_ids,
                deliverable_versions: detail.deliverable_versions,
                team_experiences: detail.team_experiences,
                tasks: prev.tasks.map((t) =>
                  t.group_id === detail.group.group_id ? detail.group : t,
                ),
              }
            : prev,
        );
      } catch {
        try {
          const ov = await aiTeamApi.overview(gid, activeTeamId);
          if (!disposed) setBundle(ov);
        } catch {
          // ignore transient error; next tick/event retries
        }
      }
    };

    const startFallbackPolling = () => {
      if (disposed || pollTimer !== null) return;
      pollTimer = window.setInterval(() => {
        void refreshTask();
      }, 1200);
    };

    const unsub =
      typeof aiTeamApi.subscribeTaskEvents === "function"
        ? aiTeamApi.subscribeTaskEvents(
            gid,
            {
              onEvent: (evt) => {
                if (evt.type === "draft_delta") {
                  if (typeof evt.delta === "string" && evt.delta) {
                    setStreamingDraft((prev) => prev + evt.delta);
                  }
                } else {
                  void refreshTask();
                }
              },
              onError: startFallbackPolling,
            },
            activeTeamId,
          )
        : null;

    if (!unsub) {
      startFallbackPolling();
    }

    return () => {
      disposed = true;
      unsub?.();
      if (pollTimer !== null) window.clearInterval(pollTimer);
    };
  }, [
    activeGroup?.group_id,
    activeGroup?.pipeline_stage,
    activeGroup?.current_version,
    activeTeamId,
    toast,
  ]);

  const skipLiveExec = () => {
    if (liveTimerRef.current) window.clearInterval(liveTimerRef.current);
    liveTimerRef.current = null;
    setLiveExec({ active: false, stageIndex: 99, revealedCount: 999 });
  };

  useEffect(() => {
    try {
      localStorage.setItem(TOUR_STORAGE_KEYS.active, tourActive ? "1" : "0");
      localStorage.setItem(TOUR_STORAGE_KEYS.step, String(tourStepIdx));
      localStorage.setItem(
        TOUR_STORAGE_KEYS.minimized,
        tourMinimized ? "1" : "0",
      );
      localStorage.setItem(
        TOUR_STORAGE_KEYS.completed,
        JSON.stringify(tourCompletedIds),
      );
    } catch {
      // ignore
    }
  }, [tourActive, tourStepIdx, tourMinimized, tourCompletedIds]);

  const syncViewForTourStep = useCallback(
    (stepIndex: number) => {
      const step = TOUR_STEPS[stepIndex];
      if (!step) return;
      onChangeNav(step.navTarget);
      if (step.navTarget === "tasks" && step.subViewTarget) {
        setTaskSubView(step.subViewTarget);
      }
      if (step.rightTabTarget) {
        toggleRightCollapsed(false);
        setRightTab(step.rightTabTarget);
      }
    },
    [onChangeNav, toggleRightCollapsed],
  );

  const goToTourStep = useCallback(
    (nextIndex: number) => {
      const clamped = Math.max(0, Math.min(TOUR_STEPS.length - 1, nextIndex));
      setTourStepIdx(clamped);
      syncViewForTourStep(clamped);
    },
    [syncViewForTourStep],
  );

  useEffect(() => {
    document
      .querySelectorAll(".ai-team-tour-spotlight")
      .forEach((el) => el.classList.remove("ai-team-tour-spotlight"));
    if (!tourActive || tourMinimized) return;
    const step = TOUR_STEPS[tourStepIdx];
    if (!step) return;
    const el =
      document.querySelector(`[data-tour-target="${step.targetAttr}"]`) ??
      (step.fallbackTargetAttr
        ? document.querySelector(
            `[data-tour-target="${step.fallbackTargetAttr}"]`,
          )
        : null);
    if (el) {
      el.classList.add("ai-team-tour-spotlight");
      if (typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }
    return () => {
      document
        .querySelectorAll(".ai-team-tour-spotlight")
        .forEach((node) => node.classList.remove("ai-team-tour-spotlight"));
    };
  }, [
    tourActive,
    tourMinimized,
    tourStepIdx,
    activeNav,
    taskSubView,
    rightTab,
    rightCollapsed,
    bundle,
  ]);

  const tourNotify = useCallback(
    (eventId: (typeof TOUR_STEPS)[number]["id"]) => {
      if (!tourActive) return;
      const cur = TOUR_STEPS[tourStepIdx];
      if (!cur || cur.id !== eventId) return;
      setTourCompletedIds((prev) =>
        prev.includes(eventId) ? prev : [...prev, eventId],
      );
      if (tourStepIdx + 1 >= TOUR_STEPS.length) {
        setTourActive(false);
        setTourFinishOpen(true);
        toast("🎉 已完成智能组织 7 步全流程闭环！", "success");
      } else {
        const nextIdx = tourStepIdx + 1;
        setTourStepIdx(nextIdx);
        syncViewForTourStep(nextIdx);
      }
    },
    [tourActive, tourStepIdx, syncViewForTourStep, toast],
  );

  const jumpToRightTab = useCallback(
    (tab: "doc" | "audit" | "basis") => {
      onChangeNav("tasks");
      setTaskSubView("detail");
      toggleRightCollapsed(false);
      setRightTab(tab);
    },
    [onChangeNav, toggleRightCollapsed],
  );

  const tasks = useMemo(() => bundle?.tasks ?? [], [bundle?.tasks]);
  useEffect(() => {
    onSyncSearchItems?.({
      tasks,
      experiences: bundle?.team_experiences ?? [],
    });
  }, [tasks, bundle?.team_experiences, onSyncSearchItems]);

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
  const isTaskOwner = Boolean(
    activeGroup && activeGroup.owner_user_id === currentUserId,
  );

  const groupCitations = bundle?.group_citations ?? [];
  const staleReqSet = useMemo(
    () => new Set(bundle?.stale_requirement_ids ?? []),
    [bundle?.stale_requirement_ids],
  );
  const taskExperiences = useMemo(() => {
    if (!activeGroup) return [];
    return (bundle?.team_experiences ?? []).filter(
      (e) => e.source_group_id === activeGroup.group_id,
    );
  }, [bundle?.team_experiences, activeGroup]);
  const taskCandidateExps = taskExperiences.filter(
    (e) => e.status === "candidate",
  );
  const allCandidateExps = (bundle?.team_experiences ?? []).filter(
    (e) => e.status === "candidate",
  );
  const openTasksCount = tasks.filter(
    (t) => t.pipeline_stage !== "approved",
  ).length;
  const basisCount =
    groupCitations.length + (curVer?.experiences?.length ?? 0);

  const handleSendTaskMessage = async (overrideText?: string) => {
    if (!activeGroup) return;
    const text = (overrideText ?? composerText).trim();
    if (!text && !pendingAttach) return;
    setSendingMsg(true);
    try {
      const res = await aiTeamApi.postTaskMessage(activeGroup.group_id, {
        text,
        attachment_name: pendingAttach?.name ?? null,
        attachment_content: pendingAttach?.content ?? null,
      });
      if (!overrideText) updateComposerText("");
      setPendingAttach(null);
      const refreshed = await loadBundle(activeGroup.group_id);
      if (res.llm_error) {
        toast(`模型调用失败已降级：${res.llm_error}`, "warn");
      }
      if (res.generated_version && refreshed) {
        triggerLiveExecAnimation(
          activeRoles.length,
          refreshed.group_messages.length,
        );
        if (!res.llm_error) {
          toast(
            `已自动生成 v${res.generated_version.version} 并进入「待测试」`,
            "success",
          );
        }
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "发送消息失败", "error");
    } finally {
      setSendingMsg(false);
    }
  };

  const handleApprove = async () => {
    if (!activeGroup || !curVer || approvingTask) return;
    setApprovingTask(true);
    try {
      await aiTeamApi.approveDeliverable(activeGroup.group_id, curVer.version);
      toast(`已完成人工验收，v${curVer.version} 已锁定归档 ✓`, "success");
      await loadBundle(activeGroup.group_id);
      tourNotify("deliverable_approved");
    } catch (err) {
      toast(err instanceof Error ? err.message : "验收失败", "error");
    } finally {
      setApprovingTask(false);
    }
  };

  const handleReject = async (comment: string) => {
    if (!activeGroup || !curVer) return;
    try {
      const res = await aiTeamApi.rejectDeliverable(
        activeGroup.group_id,
        curVer.version,
        comment,
        true,
        true,
      );
      const refreshed = await loadBundle(activeGroup.group_id);
      if (res.pipeline_stage === "halted") {
        toast(res.halted_reason || "已触发修订/预算熔断，转人工接管", "warn");
      } else if (res.async_running || res.pipeline_stage === "checking") {
        toast(
          `已退回 v${curVer.version}，正在后台自动修订并提炼团队经验...`,
          "info",
        );
        tourNotify("deliverable_rejected");
      } else {
        if (res.llm_error) {
          toast(`模型调用失败已降级：${res.llm_error}`, "warn");
        }
        if (refreshed) {
          triggerLiveExecAnimation(
            activeRoles.length,
            refreshed.group_messages.length,
          );
        }
        setSelectedVersion(res.new_version ?? null);
        if (!res.llm_error) {
          toast(
            `已退回 v${curVer.version}，自动修订生成 v${res.new_version} 并提炼 1 条经验候选`,
            "success",
          );
        }
        tourNotify("deliverable_rejected");
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "退回失败", "error");
    }
  };

  const handleAttachCitation = async (msgPk: number) => {
    if (!activeGroup) {
      toast("请先在「任务工作台」选择一个任务", "warn");
      return;
    }
    try {
      const res = await aiTeamApi.attachCitation(activeGroup.group_id, msgPk);
      toast(`已将 ${res.citation_code} 关联为当前任务可溯源依据`, "success");
      await loadBundle(activeGroup.group_id);
      tourNotify("citation_attached");
    } catch (err) {
      toast(err instanceof Error ? err.message : "关联依据失败", "error");
    }
  };

  const handleResumeHalted = async () => {
    if (!activeGroup || resumingTask) return;
    setResumingTask(true);
    try {
      const res = await aiTeamApi.resumeTask(activeGroup.group_id, true);
      setBundle(res);
      toast("已解除熔断，正在后台重新执行流水线...", "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "恢复执行失败", "error");
    } finally {
      setResumingTask(false);
    }
  };

  const handleDisableExperience = async (exp: AiTeamExperience) => {
    try {
      await aiTeamApi.disableExperience(exp.exp_id);
      await loadBundle(activeGroup?.group_id);
      toast(`已停用经验 #${exp.exp_id}`, "warn", {
        label: "撤销",
        onClick: () => {
          void aiTeamApi
            .publishExperience(exp.exp_id, {})
            .then(() => {
              toast(`已恢复经验 #${exp.exp_id}`, "success");
              return loadBundle(activeGroup?.group_id);
            })
            .catch((e) =>
              toast(e instanceof Error ? e.message : "恢复失败", "error"),
            );
        },
      });
    } catch (err) {
      toast(err instanceof Error ? err.message : "停用经验失败", "error");
    }
  };

  const handleArchiveToggle = async (archived: boolean) => {
    if (!activeGroup) return;
    const gid = activeGroup.group_id;
    try {
      await aiTeamApi.archiveTask(gid, archived);
      toast(
        archived ? "任务已归档（保留全部审计与经验记录）" : "已取消任务归档",
        "success",
        {
          label: "撤销",
          onClick: () => {
            void aiTeamApi.archiveTask(gid, !archived).then(() => {
              toast("已撤销归档变更", "info");
              return loadBundle(gid);
            });
          },
        },
      );
      if (archived && !showArchived) {
        setSelectedGroupId(null);
        setTaskSubView("board");
        await loadBundle(null);
      } else {
        await loadBundle(gid);
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "归档操作失败", "error");
    }
  };

  const runTourAssist = async () => {
    const step = TOUR_STEPS[tourStepIdx];
    if (!step) return;
    setTourBusy(true);
    try {
      if (step.id === "team_roles_ready") {
        setRolesDrawerOpen(true);
        toast("已打开「角色与提示词库」，可自由定制 1~N 个 AI 角色", "success");
        tourNotify("team_roles_ready");
      } else if (step.id === "requirement_updated") {
        onChangeNav("myai");
        let targetThread = bundle?.my_ai_threads?.[0];
        if (!targetThread) {
          targetThread = await aiTeamApi.createMyAiThread({
            title: "新需求梳理 · 客户 A 会员积分系统",
            project_id: "customer-a",
            visibility: "public",
            team_id: activeTeamId,
          });
        }
        setSelectedMyAiThreadId(targetThread.thread_id);
        const msgRes = await aiTeamApi.postMyAiMessage(
          targetThread.thread_id,
          "新需求约束：会员积分系统须支持积分获取、核销、过期提醒，且所有核销接口必须具备幂等防重校验。",
        );
        await aiTeamApi.confirmRequirement({
          thread_id: targetThread.thread_id,
          msg_pk: msgRes.user_message.msg_pk,
          title: "会员积分核销幂等与过期提醒约束",
          statement:
            "会员积分系统须支持积分获取、核销、过期提醒，且所有核销接口必须具备幂等防重校验。",
          project_id: "customer-a",
          team_id: activeTeamId,
        });
        await loadBundle();
        toast("已在「我的 AI」写入并确认为 Tier-2 正式需求约束", "success");
        tourNotify("requirement_updated");
      } else if (step.id === "task_created") {
        const res = await aiTeamApi.createTask({
          name: "客户 A 会员积分系统需求方案",
          project_id: "customer-a",
          goal: "输出客户 A 会员积分系统正式需求说明，覆盖获取、核销、过期与对账",
          input_doc_name: "会员积分访谈纪要.md",
          input_content:
            "1. 消费 1 元积 1 分；2. 核销须支持幂等防重与并发锁；3. 积分到期前 7 天自动提醒。",
          acceptance_criteria: "每项核心能力附带可测试验收条件与异常边界",
          budget_limit_cents: 2500,
          team_id: activeTeamId || undefined,
        });
        setBundle(res);
        if (res.group?.group_id) {
          setSelectedGroupId(res.group.group_id);
          onSelectTaskUrl?.(res.group.group_id);
        }
        onChangeNav("tasks");
        setTaskSubView("detail");
        toggleRightCollapsed(false);
        setRightTab("doc");
        setSelectedVersion(null);
        triggerLiveExecAnimation(
          res.group?.pipeline_roles?.length || 3,
          res.group_messages.length,
        );
        toast("已发起「客户 A 会员积分系统需求方案」并产出 v1", "success");
        tourNotify("task_created");
      } else if (step.id === "citation_attached") {
        onChangeNav("team");
        let targetGroupId: string | null =
          activeGroup?.group_id ?? tasks[0]?.group_id ?? null;
        if (!targetGroupId) {
          const created = await aiTeamApi.createTask({
            name: "客户 A 会员积分系统需求方案",
            project_id: "customer-a",
            goal: "输出客户 A 会员积分系统正式需求说明，覆盖获取、核销、过期与对账",
            input_doc_name: "会员积分访谈纪要.md",
            input_content:
              "1. 消费 1 元积 1 分；2. 核销须支持幂等防重与并发锁；3. 积分到期前 7 天自动提醒。",
            acceptance_criteria: "每项核心能力附带可测试验收条件与异常边界",
            budget_limit_cents: 2500,
            team_id: activeTeamId || undefined,
          });
          setBundle(created);
          targetGroupId = created.group?.group_id ?? null;
          if (targetGroupId) {
            setSelectedGroupId(targetGroupId);
            onSelectTaskUrl?.(targetGroupId);
          }
        }
        let targetMsgPk =
          teamPublicList[0]?.msg_pk ?? bundle?.public_threads?.[0]?.msg_pk;
        if (!targetMsgPk) {
          const th = await aiTeamApi.createMyAiThread({
            title: "团队公开要求 · 会员积分规范",
            project_id: "customer-a",
            visibility: "public",
            team_id: activeTeamId,
          });
          const msgRes = await aiTeamApi.postMyAiMessage(
            th.thread_id,
            "新需求约束：所有积分核销接口必须具备幂等防重校验。",
          );
          targetMsgPk = msgRes.user_message.msg_pk;
        }
        if (targetGroupId && targetMsgPk) {
          const res = await aiTeamApi.attachCitation(targetGroupId, targetMsgPk);
          await loadBundle(targetGroupId);
          toast(`已将 ${res.citation_code} 关联为当前任务可溯源依据`, "success");
        }
        tourNotify("citation_attached");
      } else if (step.id === "deliverable_rejected") {
        onChangeNav("tasks");
        setTaskSubView("detail");
        toggleRightCollapsed(false);
        setRightTab("doc");
        let targetGroup = activeGroup;
        let targetVer = curVer;
        if (!targetGroup || !targetVer || targetGroup.pipeline_stage === "approved") {
          const created = await aiTeamApi.createTask({
            name: "客户 A 会员积分系统需求方案",
            project_id: "customer-a",
            goal: "输出客户 A 会员积分系统正式需求说明，覆盖获取、核销、过期与对账",
            input_doc_name: "会员积分访谈纪要.md",
            input_content:
              "1. 消费 1 元积 1 分；2. 核销须支持幂等防重与并发锁；3. 积分到期前 7 天自动提醒。",
            acceptance_criteria: "每项核心能力附带可测试验收条件与异常边界",
            budget_limit_cents: 2500,
            team_id: activeTeamId || undefined,
          });
          setBundle(created);
          targetGroup = created.group;
          targetVer = created.deliverable_versions?.[0] ?? null;
          if (targetGroup) {
            setSelectedGroupId(targetGroup.group_id);
            onSelectTaskUrl?.(targetGroup.group_id);
          }
        }
        if (targetGroup && targetVer) {
          const rej = await aiTeamApi.rejectDeliverable(
            targetGroup.group_id,
            targetVer.version,
            "请补充积分核销接口的并发幂等与异常重试验收条件",
            true,
            false,
          );
          const refreshed = await loadBundle(targetGroup.group_id);
          if (refreshed) {
            triggerLiveExecAnimation(
              targetGroup.pipeline_roles?.length || 3,
              refreshed.group_messages.length,
            );
          }
          setSelectedVersion(rej.new_version ?? null);
          toast(`已退回并修订生成 v${rej.new_version}，同时提炼 1 条经验候选`, "success");
        }
        tourNotify("deliverable_rejected");
      } else if (step.id === "deliverable_approved") {
        onChangeNav("tasks");
        setTaskSubView("detail");
        toggleRightCollapsed(false);
        setRightTab("doc");
        if (prevVer) setDiffVisible(true);
        if (activeGroup && curVer && activeGroup.pipeline_stage !== "approved") {
          await aiTeamApi.approveDeliverable(activeGroup.group_id, curVer.version);
          await loadBundle(activeGroup.group_id);
          toast(`已完成行级 Diff 核验并批准验收 v${curVer.version} ✓`, "success");
        }
        tourNotify("deliverable_approved");
      } else if (step.id === "experience_published") {
        const targetExp = taskCandidateExps[0] ?? allCandidateExps[0];
        if (targetExp) {
          await aiTeamApi.publishExperience(targetExp.exp_id, {});
          await loadBundle(activeGroup?.group_id);
          toast(`已审核发布团队经验 #${targetExp.exp_id}，全流程闭环完成！`, "success");
        } else {
          toast("当前暂无待审核候选经验，已完成全流程演示", "info");
        }
        tourNotify("experience_published");
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "引导协助执行失败", "error");
    } finally {
      setTourBusy(false);
    }
  };

  const usedCents = activeGroup?.budget_used_cents ?? 0;
  const limitCents = activeGroup?.budget_limit_cents ?? 2500;
  const budgetPct = Math.min(
    100,
    Math.round((usedCents / Math.max(1, limitCents)) * 100),
  );
  const budgetColor =
    budgetPct >= 90
      ? "var(--accent-red)"
      : budgetPct >= 70
      ? "var(--accent-amber)"
      : "var(--accent-blue)";

  const sidebarContent = (
    <aside className={styles.sidebar}>
      <div className={styles.userHead}>
        <div className={styles.userAvatar}>
          {bundle?.current_user?.initial ||
            (authUser?.display_name || authUser?.username || "U")
              .slice(0, 1)
              .toUpperCase()}
        </div>
        <div className={styles.userInfo}>
          <div className={styles.userName}>
            {bundle?.current_user?.display_name ||
              authUser?.display_name ||
              authUser?.username ||
              "当前成员"}
          </div>
          <div className={styles.userSub}>
            {bundle?.current_user?.job_title || "团队成员"} ·{" "}
            {bundle?.current_user?.team_name || "独立工作区"}
          </div>
        </div>
        <Tooltip title="发起新的团队交付任务（支持自定义角色）">
          <button
            type="button"
            className={styles.newTaskIconBtn}
            data-tour-target={mobile ? "new-task-btn" : undefined}
            aria-label="新建任务"
            onClick={() => {
              setNewTaskPrefill(null);
              setNewTaskOpen(true);
            }}
          >
            <Plus size={16} />
          </button>
        </Tooltip>
      </div>

      <nav className={styles.navGrid} aria-label="核心导航">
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
            组织看板
          </span>
          <span className={styles.cntPill}>{openTasksCount}</span>
        </button>

        <button
          type="button"
          data-tour-target={mobile ? "nav-myai" : undefined}
          className={`${styles.navTile} ${
            activeNav === "myai" ? styles.navTileActive : ""
          }`}
          onClick={() => {
            onChangeNav("myai");
            setMobileSidebarOpen(false);
          }}
        >
          <span className={styles.navTileLabel}>
            <span className={`${styles.navDot} ${styles.dotPurple}`} />
            我的 AI
          </span>
          <span className={styles.cntPill}>
            {(bundle?.my_ai_threads?.length ?? 0) + bots.length}
          </span>
        </button>

        <button
          type="button"
          className={`${styles.navTile} ${
            activeNav === "team" ? styles.navTileActive : ""
          }`}
          onClick={() => {
            onChangeNav("team");
            setMobileSidebarOpen(false);
          }}
        >
          <span className={styles.navTileLabel}>
            <span className={`${styles.navDot} ${styles.dotGreen}`} />
            团队对话
          </span>
          <span className={styles.cntPill}>
            {bundle?.public_threads?.length ?? 0}
          </span>
        </button>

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
            <span className={`${styles.navDot} ${styles.dotAmber}`} />
            团队经验
          </span>
          <span
            className={`${styles.cntPill} ${
              allCandidateExps.length > 0 ? styles.cntPillAmber : ""
            }`}
          >
            {allCandidateExps.length}
          </span>
        </button>
      </nav>

      <div className={styles.secHead}>
        <span>团队任务流</span>
        <span>{tasks.length}</span>
      </div>
      <div className={styles.taskList}>
        {tasks.length === 0 ? (
          <div style={{ padding: "14px 8px", fontSize: 12.5, opacity: 0.68 }}>
            暂无团队任务，点击右上「+」发起
          </div>
        ) : (
          tasks.map((task) => {
            const active =
              activeNav === "tasks" && activeGroup?.group_id === task.group_id;
            const st = taskStatusMeta(task.pipeline_stage);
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
          })
        )}
      </div>

      <div className={styles.sbFooter}>
        <div className={styles.budgetBox}>
          <div className={styles.budgetRow}>
            <span>AI 预算上限</span>
            <strong>
              {fmtYuan(usedCents)} / {fmtYuan(limitCents)}
            </strong>
          </div>
          <div className={styles.budgetTrack}>
            <div
              className={styles.budgetFill}
              style={{
                transform: `scaleX(${budgetPct / 100})`,
                background: budgetColor,
              }}
            />
          </div>
          <button
            type="button"
            className={styles.sbBasisLink}
            onClick={() => jumpToRightTab("basis")}
          >
            <span>关联可溯源依据 {basisCount} 项</span>
            <span>查看 ›</span>
          </button>
        </div>
      </div>
    </aside>
  );

  const allMessages = bundle?.group_messages ?? [];
  const visibleMessages = liveExec.active
    ? allMessages.slice(0, liveExec.revealedCount)
    : allMessages;
  const citeAttachMsgIdx = useMemo(() => {
    const stage2Idx = visibleMessages.findIndex(
      (m) =>
        m.slot.startsWith("stage-2:") ||
        m.slot === "seed:exec" ||
        m.agent_id === "ai-executor",
    );
    if (stage2Idx >= 0) return stage2Idx;
    return visibleMessages.findIndex(
      (m) => m.role === "assistant" && !m.slot.startsWith("system:"),
    );
  }, [visibleMessages]);

  const activeMyAiThread = useMemo(
    () =>
      (bundle?.my_ai_threads ?? []).find(
        (th) => th.thread_id === selectedMyAiThreadId,
      ) ??
      bundle?.my_ai_threads?.[0] ??
      null,
    [bundle?.my_ai_threads, selectedMyAiThreadId],
  );

  useEffect(() => {
    if (!selectedThreadId || !bundle?.my_ai_threads) return;
    const hit = bundle.my_ai_threads.find(
      (th) => th.thread_id === selectedThreadId,
    );
    if (hit) {
      setNativeThreadProjectId(hit.project_id || "default");
      setNativeThreadPublic(hit.visibility === "public");
    } else {
      setNativeThreadPublic(false);
    }
  }, [selectedThreadId, bundle?.my_ai_threads]);

  const handleToggleNativeVisibility = async (isPublic: boolean) => {
    setNativeThreadPublic(isPublic);
    if (!selectedThreadId) {
      toast(
        isPublic
          ? "已预设为「团队公开只读」（发送首条消息后生效）"
          : "已预设为「仅自己可见」",
        "info",
      );
      return;
    }
    try {
      await aiTeamApi.patchThreadVisibility(selectedThreadId, {
        visibility: isPublic ? "public" : "private",
        project_id: nativeThreadProjectId || "default",
        team_id: activeTeamId,
      });
      toast(
        isPublic ? "当前会话已切换为「团队公开只读」" : "当前会话已设为「仅自己可见」",
        "success",
        {
          label: "撤销",
          onClick: () => void handleToggleNativeVisibility(!isPublic),
        },
      );
      await loadBundle();
    } catch (err) {
      toast(err instanceof Error ? err.message : "切换可见性失败", "error");
    }
  };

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

  const isBackendRunning =
    activeGroup?.pipeline_stage === "planning" ||
    activeGroup?.pipeline_stage === "executing" ||
    activeGroup?.pipeline_stage === "checking";
  const showExecStageBoard = liveExec.active || isBackendRunning;
  const canChannels = userCan(authUser, "channels");

  const allPublicProjectIds = useMemo(
    () =>
      Array.from(
        new Set((bundle?.public_threads ?? []).map((p) => p.project_id)),
      ),
    [bundle?.public_threads],
  );

  const knownProjects = useMemo(
    () =>
      Array.from(
        new Set(
          [...tasks.map((t) => t.project_id), ...allPublicProjectIds].filter(
            Boolean,
          ),
        ),
      ),
    [tasks, allPublicProjectIds],
  );
  const attachedMsgPks = useMemo(
    () => new Set(groupCitations.map((c) => c.msg_pk)),
    [groupCitations],
  );

  return (
    <MotionConfig reducedMotion="user">
      <div
        className={`${styles.root} ${resizing ? styles.resizing : ""}`}
        style={
          !mobile && !isWide && !rightCollapsed && rightWidth
            ? ({ ["--right-w" as string]: `${rightWidth}px` } as React.CSSProperties)
            : undefined
        }
      >
        <div className={styles.toastStack}>
          <AnimatePresence>
            {toasts.map((item) => (
              <motion.div
                key={item.id}
                initial={{ opacity: 0, y: -12, scale: 0.95 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -8, scale: 0.95 }}
                transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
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

      <header className={styles.stageBar}>
        <div className={styles.stageLeft}>
          {mobile && (
            <button
              type="button"
              className={styles.stageBtn}
              aria-label="打开导航侧栏"
              onClick={() => setMobileSidebarOpen(true)}
            >
              <Menu size={15} />
            </button>
          )}
          <span className={styles.stageBrand}>
            {activeNav === "myai"
              ? "我的 AI"
              : activeNav === "team"
              ? "团队对话"
              : activeNav === "exp"
              ? "团队经验"
              : activeNav === "chatRoom"
              ? `自由群 · ${selectedChatGroup?.name || "群聊"}`
              : taskSubView === "detail"
              ? "协作详情"
              : "组织看板"}
          </span>
          <button
            type="button"
            className={styles.stageBtn}
            onClick={() => setTeamsModalOpen(true)}
          >
            <Users size={14} />
            <span>{bundle?.current_user?.team_name || "通用 AI 团队"} ▾</span>
          </button>
        </div>

        <div className={styles.stageRight}>
          <button
            type="button"
            className={styles.stageBtn}
            data-tour-target="roles-btn"
            onClick={() => {
              setRolesDrawerOpen(true);
              tourNotify("team_roles_ready");
            }}
          >
            <Sparkles size={14} />
            <span className={styles.hideOnNarrow}>角色与提示词库</span>
          </button>
          <button
            type="button"
            className={styles.stageBtn}
            title="全局搜索（Ctrl/Cmd + K）"
            onClick={onOpenSearch}
          >
            <Search size={14} />
            <span className={styles.hideOnNarrow}>搜索</span>
            <kbd className={`${styles.stageKbd} ${styles.hideOnNarrow}`}>⌘K</kbd>
          </button>
          <button
            type="button"
            className={styles.stageBtn}
            onClick={() => {
              if (tourActive) {
                setTourMinimized(false);
              } else {
                setTourWelcomeOpen(true);
              }
            }}
          >
            <Compass size={14} />
            <span className={styles.hideOnNarrow}>全流程引导</span>
            {tourActive && (
              <span className={`${styles.stageTourBadge} ${styles.hideOnNarrow}`}>
                <span className={styles.stageTourDot} />
                {tourStepIdx + 1}/{TOUR_STEPS.length}
              </span>
            )}
          </button>
          {standalone && (
            <button
              type="button"
              className={styles.stageBtn}
              onClick={onOpenBotSettings}
            >
              <Settings2 size={14} />
              <span className={styles.hideOnNarrow}>
                {bundle?.llm_config?.enabled ? bundle.llm_config.model : "模型配置"}
              </span>
            </button>
          )}
          <span className={styles.stageDivider} aria-hidden="true" />
          <Button
            type="primary"
            className={styles.stagePrimaryCta}
            icon={<Plus size={14} />}
            data-tour-target={!mobile ? "new-task-btn" : undefined}
            onClick={() => {
              setNewTaskPrefill(null);
              setNewTaskOpen(true);
            }}
          >
            新建任务
          </Button>
          {bundle?.demo_mode && (
            <Popconfirm
              title="确认重置演示沙箱？"
              description="将清空当前演示任务并恢复初始样本（模型配置保留）。"
              okText="确认重置"
              cancelText="取消"
              okButtonProps={{ danger: true }}
              onConfirm={() => {
                void aiTeamApi
                  .seedDemo()
                  .then((res) => {
                    setBundle(res);
                    toast("演示沙箱环境已重置（LLM 配置已保留）", "success");
                  })
                  .catch((e) =>
                    toast(e instanceof Error ? e.message : "重置失败", "error"),
                  );
              }}
            >
              <button type="button" className={styles.stageBtn}>
                ↺ 重置
              </button>
            </Popconfirm>
          )}
        </div>
      </header>

      <div
        ref={appWindowRef}
        className={`${windowClass} ${!resizing ? styles.rightPanelSmooth : ""}`}
      >
        {mobile && (
          <Drawer
            open={mobileSidebarOpen}
            onClose={() => setMobileSidebarOpen(false)}
            placement="left"
            width={280}
            closable={false}
            styles={{ body: { padding: 0 } }}
          >
            {sidebarContent}
          </Drawer>
        )}

        {activeNav === "tasks" && taskSubView === "board" && (
          <TaskBoardView
            tasks={tasks}
            activeGroup={activeGroup}
            boardStatusFilter={boardStatusFilter}
            showArchived={showArchived}
            onToggleShowArchived={(next) => {
              setShowArchived(next);
              void loadBundle(undefined, undefined, next);
            }}
            onChangeFilter={setBoardStatusFilter}
            onSelectTask={selectTask}
          />
        )}

        {activeNav === "tasks" && taskSubView === "detail" && (
          <>
            <TaskDetailMiddle
              loading={loading}
              tasks={tasks}
              activeGroup={activeGroup}
              activeRoles={activeRoles}
              curVer={curVer}
              usedCents={usedCents}
              limitCents={limitCents}
              basisCount={basisCount}
              canChannels={canChannels}
              rightCollapsed={rightCollapsed}
              liveExec={liveExec}
              visibleMessages={visibleMessages}
              citeAttachMsgIdx={citeAttachMsgIdx}
              groupCitations={groupCitations}
              staleReqSet={staleReqSet}
              taskCandidateExps={taskCandidateExps}
              composerText={composerText}
              pendingAttach={pendingAttach}
              sendingMsg={sendingMsg}
              currentUserDisplayName={
                bundle?.current_user?.display_name || "当前成员"
              }
              onBackToBoard={() => setTaskSubView("board")}
              onSelectTask={selectTask}
              onJumpToRightTab={jumpToRightTab}
              onExpandRightPanel={() => toggleRightCollapsed(false)}
              onOpenTaskDrawer={setTaskDrawer}
              onOpenTaskSettings={() => setTaskSettingsOpen(true)}
              onOpenCiteDrawer={setCiteDrawerMsgPk}
              onSkipLiveExec={skipLiveExec}
              onOpenCitePicker={() => setCitePickerOpen(true)}
              onOpenRefDialog={() => setRefDialogOpen(true)}
              onUpdateComposerText={updateComposerText}
              onSetPendingAttach={setPendingAttach}
              onSendMessage={(text) => void handleSendTaskMessage(text)}
              onOpenNewTask={() => {
                setNewTaskPrefill(null);
                setNewTaskOpen(true);
              }}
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
              activeGroup={activeGroup}
              activeRoles={activeRoles}
              versions={versions}
              curVer={curVer}
              prevVer={prevVer}
              isLatestVersion={isLatestVersion}
              isTaskOwner={isTaskOwner}
              rightCollapsed={rightCollapsed}
              rightTab={rightTab}
              diffVisible={diffVisible}
              resizing={resizing}
              showExecStageBoard={showExecStageBoard}
              liveExec={liveExec}
              sendingMsg={sendingMsg}
              resuming={resumingTask}
              approving={approvingTask}
              streamingDraft={streamingDraft}
              onDisableExperience={handleDisableExperience}
              groupCitations={groupCitations}
              staleReqSet={staleReqSet}
              taskExperiences={taskExperiences}
              taskCandidateExps={taskCandidateExps}
              basisCount={basisCount}
              onToggleRightCollapsed={toggleRightCollapsed}
              onSetRightTab={setRightTab}
              onSelectVersion={(v) => {
                setSelectedVersion(v);
                setDiffVisible(false);
              }}
              onToggleDiff={() => setDiffVisible((v) => !v)}
              onSetResizing={setResizing}
              onResetWidth={() => {
                setRightWidth(null);
                try {
                  localStorage.removeItem(RIGHT_PANEL_STORAGE_KEYS.width);
                } catch {
                  // ignore
                }
                toast("已恢复右栏默认宽度", "info");
              }}
              onSkipLiveExec={skipLiveExec}
              onAdvanceExecuting={() =>
                void handleSendTaskMessage(
                  "请完成当前执行阶段并提交检查角色生成正式待测试交付物",
                )
              }
              onResumeHalted={() => void handleResumeHalted()}
              onOpenManualEdit={() => setManualEditOpen(true)}
              onOpenCiteDrawer={setCiteDrawerMsgPk}
              onOpenCitePicker={() => setCitePickerOpen(true)}
              onOpenRejectModal={() => setRejectModalOpen(true)}
              onApprove={() => void handleApprove()}
              onEditExperience={setExpEditTarget}
              onReloadGroup={(gid) => loadBundle(gid)}
              toast={toast}
            />
          </>
        )}

        {activeNav === "chatRoom" && (
          <section className={styles.widePane}>
            {nativeGroupRoom ?? (
              <div style={{ padding: 24 }}>
                <div className={styles.emptyBox}>
                  未找到对应的自由多 Bot 群聊房间。
                </div>
              </div>
            )}
          </section>
        )}

        {activeNav === "myai" && (
          <MyAiUnifiedView
            standalone={standalone}
            activeTeamId={activeTeamId}
            currentUserName={bundle?.current_user?.display_name || "我"}
            selectedBot={selectedBot}
            selectedThreadId={selectedThreadId}
            nativeBotDirectory={nativeBotDirectory}
            renderNativeBotChat={renderNativeBotChat}
            threads={bundle?.my_ai_threads ?? []}
            activeThread={activeMyAiThread}
            requirements={bundle?.project_requirements ?? []}
            nativeThreadProjectId={nativeThreadProjectId}
            nativeThreadPublic={nativeThreadPublic}
            onChangeNativeProjectId={setNativeThreadProjectId}
            onToggleNativeVisibility={(pub) =>
              void handleToggleNativeVisibility(pub)
            }
            onSelectThreadId={setSelectedMyAiThreadId}
            onOpenCreateFreeGroup={onOpenCreateFreeGroup}
            onOpenReqModal={setReqModalTarget}
            onReloadBundle={() => loadBundle()}
            toast={toast}
          />
        )}

        {activeNav === "team" && (
          <TeamDialogueView
            projectFilter={teamProjFilter}
            searchQuery={teamSearch}
            allProjectIds={allPublicProjectIds}
            publicList={teamPublicList}
            activeTaskName={activeGroup?.name ?? null}
            attachedMsgPks={attachedMsgPks}
            onChangeProjectFilter={setTeamProjFilter}
            onChangeSearchQuery={setTeamSearch}
            onAttachCitation={(pk) => handleAttachCitation(pk)}
            onOpenCiteDrawer={setCiteDrawerMsgPk}
          />
        )}

        {activeNav === "exp" && (
          <ExperienceLibraryView
            experiences={bundle?.team_experiences ?? []}
            statusFilter={expStatusFilter}
            onChangeFilter={setExpStatusFilter}
            onEditExperience={setExpEditTarget}
            onDisableExperience={handleDisableExperience}
            onReload={() => loadBundle()}
            toast={toast}
          />
        )}
      </div>

      <GuidedTourDock
        tourActive={tourActive}
        tourMinimized={tourMinimized}
        tourStepIdx={tourStepIdx}
        tourBusy={tourBusy}
        tourCompletedIds={tourCompletedIds}
        tourWelcomeOpen={tourWelcomeOpen}
        tourFinishOpen={tourFinishOpen}
        onSetMinimized={setTourMinimized}
        onSetActive={setTourActive}
        onSetWelcomeOpen={setTourWelcomeOpen}
        onSetFinishOpen={setTourFinishOpen}
        onStartTour={() => {
          setTourWelcomeOpen(false);
          setTourFinishOpen(false);
          setTourCompletedIds([]);
          setTourStepIdx(0);
          setTourMinimized(false);
          setTourActive(true);
          syncViewForTourStep(0);
        }}
        onGoToStep={goToTourStep}
        onSyncStepView={syncViewForTourStep}
        onRunAssist={() => void runTourAssist()}
        onJumpToExp={() => {
          setTourFinishOpen(false);
          onChangeNav("exp");
        }}
        onJumpToBoard={() => {
          setTourFinishOpen(false);
          onChangeNav("tasks");
          setTaskSubView("board");
        }}
      />

      {taskDrawer === "files" && activeGroup && (
        <GroupFiles
          id={activeGroup.group_id}
          onClose={() => setTaskDrawer(null)}
        />
      )}
      {taskDrawer === "memory" && activeGroup && (
        <GroupMemory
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
      {refDialogOpen && (
        <ReferenceDialog
          onClose={() => setRefDialogOpen(false)}
          onPick={(quoted) =>
            updateComposerText((composerText ? composerText + "\n" : "") + quoted)
          }
        />
      )}

      <TeamManagementModal
        open={teamsModalOpen}
        onClose={() => setTeamsModalOpen(false)}
        teams={bundle?.teams ?? []}
        activeTeamId={activeTeamId ?? bundle?.active_team_id ?? null}
        onSelectTeam={(tid) => setActiveTeamId(tid)}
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
        onCreateNativeBot={onOpenCreateBot}
        onCreateManagedBot={onOpenCreateManaged}
        onChanged={() => {
          void loadBundle();
          onRefreshNativeWorkspace();
        }}
        toast={toast}
      />
      <NewTaskModal
        open={newTaskOpen}
        onClose={() => setNewTaskOpen(false)}
        availableRoles={bundle?.available_roles ?? []}
        activeTeamId={activeTeamId ?? bundle?.active_team_id ?? null}
        prefill={newTaskPrefill}
        knownProjects={knownProjects}
        onCreated={(res) => {
          setBundle(res);
          if (res.group?.group_id) {
            setSelectedGroupId(res.group.group_id);
            onSelectTaskUrl?.(res.group.group_id);
          }
          onChangeNav("tasks");
          setTaskSubView("detail");
          toggleRightCollapsed(false);
          setRightTab("doc");
          setSelectedVersion(null);
          if (
            !res.async_running &&
            res.group?.pipeline_stage !== "need_info"
          ) {
            triggerLiveExecAnimation(
              res.group?.pipeline_roles?.length || 3,
              res.group_messages.length,
            );
          }
          tourNotify("task_created");
        }}
        toast={toast}
      />
      <CitationProvenanceDrawer
        msgPk={citeDrawerMsgPk}
        onClose={() => setCiteDrawerMsgPk(null)}
        onEditRequirement={(ctx: AiTeamCitationContext) => {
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
        }}
      />
      <RequirementModal
        target={reqModalTarget}
        onClose={() => setReqModalTarget(null)}
        onDone={() => {
          void loadBundle();
          tourNotify("requirement_updated");
        }}
        toast={toast}
      />
      <RejectDeliverableModal
        open={rejectModalOpen}
        version={curVer?.version ?? 1}
        revisionCount={activeGroup?.revision_count ?? 0}
        maxRevisions={activeGroup?.max_revisions ?? 2}
        onClose={() => setRejectModalOpen(false)}
        onConfirm={handleReject}
      />
      <ExperienceEditModal
        exp={expEditTarget}
        onClose={() => setExpEditTarget(null)}
        onSaved={() => {
          void loadBundle();
          tourNotify("experience_published");
        }}
        toast={toast}
      />
      <CitePickerModal
        open={citePickerOpen}
        publicThreads={bundle?.public_threads ?? []}
        onClose={() => setCitePickerOpen(false)}
        onPick={handleAttachCitation}
      />
      <LlmConfigModal
        open={llmModalOpen}
        config={bundle?.llm_config ?? null}
        onClose={() => setLlmModalOpen(false)}
        onSaved={() => void loadBundle()}
        toast={toast}
      />
      <TaskSettingsModal
        open={taskSettingsOpen}
        task={activeGroup}
        availableRoles={bundle?.available_roles ?? []}
        isOwner={isTaskOwner}
        onClose={() => setTaskSettingsOpen(false)}
        onSaved={(res) => {
          setBundle(res);
        }}
        onArchiveToggle={handleArchiveToggle}
        toast={toast}
      />
      <ManualDeliverableModal
        open={manualEditOpen}
        task={activeGroup}
        latestVersion={latestVer}
        onClose={() => setManualEditOpen(false)}
        onSubmitted={async (newVer) => {
          setSelectedVersion(newVer);
          if (activeGroup) {
            await loadBundle(activeGroup.group_id);
          }
        }}
        toast={toast}
      />
      </div>
    </MotionConfig>
  );
}
