import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Drawer, Input, Modal, Select, Space, Tag, Tooltip } from "antd";
import {
  ArrowLeft,
  Compass,
  Download,
  FileText,
  FolderOpen,
  History,
  Lock,
  Menu,
  MessageSquareQuote,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Radio,
  Search,
  Settings2,
  Sparkles,
  Users,
} from "lucide-react";
import {
  aiTeamApi,
  type AiTeamCitationContext,
  type AiTeamDeliverableVersion,
  type AiTeamExperience,
  type AiTeamOverview,
  type AiTeamPipelineRole,
  type AiTeamPublicMessage,
  type BotGroup,
  type WorkspaceBot,
} from "../../api/modules/octopBot";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useIsMobile } from "../../hooks/useIsMobile";
import { isBotOnlyDesktop } from "../../utils/desktopBridge";
import { userCan } from "../../utils/permissions";
import type { EmbeddedMessageSlotMeta } from "../Chat/ChatRouteContext";
import {
  computeLineDiff,
  exportDeliverableMd,
  fmtYuan,
  humanVersionStatusLabel,
  RIGHT_PANEL_STORAGE_KEYS,
  taskStatusMeta,
  TOUR_STEPS,
  TOUR_STORAGE_KEYS,
} from "./aiTeamUtils";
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
  NewTaskModal,
  RejectDeliverableModal,
  RequirementModal,
  RoleLibraryDrawer,
  TaskSettingsModal,
  TeamManagementModal,
  type ToastFn,
} from "./TeamAndRoleModals";
import styles from "./AiTeamWorkspace.module.less";

export type WorkspaceNavView = "tasks" | "myai" | "team" | "exp" | "chatRoom";

export interface AiTeamWorkspaceProps {
  /** Active top-level view controlled jointly with URL deep links in OctopBot/index.tsx. */
  activeNav: WorkspaceNavView;
  onChangeNav: (next: WorkspaceNavView) => void;
  /** Currently selected task group_id from URL or state. */
  urlGroupId?: string;
  onSelectTaskUrl?: (groupId: string) => void;
  /** Native Octop-Bot workspace entities & slots from OctopBot/index.tsx. */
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
  /** Native Octop-Bot dialogs & shortcuts wired by OctopBot/index.tsx. */
  onOpenSearch: () => void;
  onOpenCreateBot: () => void;
  onOpenCreateManaged: () => void;
  onOpenCreateFreeGroup: () => void;
  onOpenBotSettings: () => void;
  onRefreshNativeWorkspace: () => void;
}

interface ToastMessage {
  id: number;
  text: string;
  tone: "info" | "success" | "warn" | "error";
}

interface LiveExecState {
  active: boolean;
  stageIndex: number; // 0-based active role index
  revealedCount: number;
}

const DEFAULT_ROLES: AiTeamPipelineRole[] = [
  { agent_id: "ai-planner", name: "规划 AI", role_slot: "planner", order: 1 },
  { agent_id: "ai-executor", name: "执行 AI", role_slot: "executor", order: 2 },
  { agent_id: "ai-checker", name: "检查 AI", role_slot: "checker", order: 3 },
];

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
}: AiTeamWorkspaceProps) {
  const authUser = useCurrentUser();
  const mobile = useIsMobile();
  const standalone = isBotOnlyDesktop();

  // Core SQLite-backed ai-team bundle
  const [bundle, setBundle] = useState<AiTeamOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTeamId, setActiveTeamId] = useState<string | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(
    urlGroupId ?? null,
  );
  // Plan C: Organization Board Overview <-> Task Collaboration Detail
  const [taskSubView, setTaskSubView] = useState<"board" | "detail">(() =>
    urlGroupId ? "detail" : "board",
  );
  const [boardStatusFilter, setBoardStatusFilter] = useState<
    "all" | "running" | "need_info" | "awaiting_human" | "approved" | "halted"
  >("all");
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [rightTab, setRightTab] = useState<"doc" | "audit" | "basis">("doc");
  const [diffVisible, setDiffVisible] = useState(false);

  // Mobile sidebar drawer
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  // Collapsible & drag-resizable right panel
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

  // Top-center click-through toast stack (z-index 1120)
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastSeq = useRef(1);
  const toast: ToastFn = useCallback((text, tone = "info") => {
    const id = toastSeq.current++;
    setToasts((prev) => [...prev.slice(-3), { id, text, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 3400);
  }, []);

  // Task collaboration composer & attachments
  const [composerText, setComposerText] = useState("");
  const [pendingAttach, setPendingAttach] = useState<{
    name: string;
    content: string;
  } | null>(null);
  const [sendingMsg, setSendingMsg] = useState(false);

  // Live execution stage board (4 scenarios)
  const [liveExec, setLiveExec] = useState<LiveExecState>({
    active: false,
    stageIndex: 0,
    revealedCount: 999,
  });
  const liveTimerRef = useRef<number | null>(null);

  // Native task-top lightweight drawers (GroupFiles / GroupMemory / GroupChannels / ReferenceDialog)
  const [taskDrawer, setTaskDrawer] = useState<
    null | "files" | "memory" | "channels"
  >(null);
  const [refDialogOpen, setRefDialogOpen] = useState(false);

  // Team/Role/Task/Citation/Governance modals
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
  const [reqModalTarget, setReqModalTarget] = useState<{
    mode: "confirm" | "edit";
    thread_id: string;
    msg_pk: number;
    project_id: string;
    req_id?: string;
    title: string;
    statement: string;
  } | null>(null);
  const [expEditTarget, setExpEditTarget] = useState<AiTeamExperience | null>(
    null,
  );
  const [llmModalOpen, setLlmModalOpen] = useState(false);
  const [taskSettingsOpen, setTaskSettingsOpen] = useState(false);

  // Wide view states: My AI (project requirement threads by default on Web; native Bot directory on standalone)
  const [myAiSubMode, setMyAiSubMode] = useState<"bots" | "threads">(() =>
    standalone ? "bots" : "threads",
  );
  const [selectedMyAiThreadId, setSelectedMyAiThreadId] = useState<
    string | null
  >(null);
  const [myAiDraft, setMyAiDraft] = useState("");
  const [myAiSending, setMyAiSending] = useState(false);
  const [nativeThreadProjectId, setNativeThreadProjectId] =
    useState("customer-a");
  const [nativeThreadPublic, setNativeThreadPublic] = useState(true);

  const [teamProjFilter, setTeamProjFilter] = useState("all");
  const [teamSearch, setTeamSearch] = useState("");
  const [teamPublicList, setTeamPublicList] = useState<AiTeamPublicMessage[]>(
    [],
  );

  const [expStatusFilter, setExpStatusFilter] = useState<
    "all" | "candidate" | "published" | "disabled"
  >("all");

  // 5-Step "Develop a New Requirement" Guided Tour (production-safe)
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

  const loadBundle = useCallback(
    async (gid?: string | null, tid?: string | null) => {
      try {
        const res = await aiTeamApi.overview(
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
    [selectedGroupId, activeTeamId, selectedMyAiThreadId, toast],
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

  // Keep custom available_roles synced whenever a native Bot is created or Role/NewTask UI opens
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

  // Sync URL groupId when switching tasks -> enters Plan C detail workspace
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

  // Restore / persist composer draft per task via GroupRoomDraft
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

  // Persist right panel collapse & keyboard shortcut Alt+] / Ctrl+\ / Cmd+\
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

  // Drag-to-resize right panel + resize re-clamp
  useEffect(() => {
    if (!resizing) return;
    const onMove = (e: MouseEvent) => {
      const rect = appWindowRef.current?.getBoundingClientRect();
      if (!rect || window.innerWidth <= 920) return;
      const maxW = Math.floor(rect.width * 0.62);
      const next = Math.max(340, Math.min(maxW, Math.round(rect.right - e.clientX)));
      setRightWidth(next);
    };
    const onUp = () => {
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
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [resizing]);

  useEffect(() => {
    const onResize = () => {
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

  // Debounced 180ms team public dialogue search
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

  // Live execution stage animation helper
  const triggerLiveExecAnimation = useCallback((roleCount: number, totalMsgs: number) => {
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
  }, []);

  useEffect(() => {
    return () => {
      if (liveTimerRef.current) window.clearInterval(liveTimerRef.current);
    };
  }, []);

  const skipLiveExec = () => {
    if (liveTimerRef.current) window.clearInterval(liveTimerRef.current);
    liveTimerRef.current = null;
    setLiveExec({ active: false, stageIndex: 99, revealedCount: 999 });
  };

  // Tour state persistence & data-tour-target spotlight
  useEffect(() => {
    try {
      localStorage.setItem(TOUR_STORAGE_KEYS.active, tourActive ? "1" : "0");
      localStorage.setItem(TOUR_STORAGE_KEYS.step, String(tourStepIdx));
      localStorage.setItem(TOUR_STORAGE_KEYS.minimized, tourMinimized ? "1" : "0");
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
      if (step.navTarget === "myai") {
        setMyAiSubMode("threads");
      }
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
    myAiSubMode,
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

  // Jump helper: switch to tasks detail, expand right panel, focus specific right tab
  const jumpToRightTab = useCallback(
    (tab: "doc" | "audit" | "basis") => {
      onChangeNav("tasks");
      setTaskSubView("detail");
      toggleRightCollapsed(false);
      setRightTab(tab);
    },
    [onChangeNav, toggleRightCollapsed],
  );

  // Derived active task, pipeline roles, deliverable versions
  const tasks = useMemo(() => bundle?.tasks ?? [], [bundle?.tasks]);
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

  // Actions: send task message, advance executing task, approve, reject, attach citation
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
      if (res.generated_version && refreshed) {
        triggerLiveExecAnimation(
          activeRoles.length,
          refreshed.group_messages.length,
        );
        toast(
          `已自动生成 v${res.generated_version.version} 并进入「待测试」`,
          "success",
        );
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "发送消息失败", "error");
    } finally {
      setSendingMsg(false);
    }
  };

  const handleApprove = async () => {
    if (!activeGroup || !curVer) return;
    try {
      await aiTeamApi.approveDeliverable(activeGroup.group_id, curVer.version);
      toast(`已完成人工验收，v${curVer.version} 已锁定归档 ✓`, "success");
      await loadBundle(activeGroup.group_id);
      tourNotify("deliverable_approved");
    } catch (err) {
      toast(err instanceof Error ? err.message : "验收失败", "error");
    }
  };

  const handleReject = async (comment: string) => {
    if (!activeGroup || !curVer) return;
    try {
      const res = await aiTeamApi.rejectDeliverable(
        activeGroup.group_id,
        curVer.version,
        comment,
      );
      const refreshed = await loadBundle(activeGroup.group_id);
      if (res.pipeline_stage === "halted") {
        toast(res.halted_reason || "已触发修订/预算熔断，转人工接管", "warn");
      } else {
        if (refreshed) {
          triggerLiveExecAnimation(
            activeRoles.length,
            refreshed.group_messages.length,
          );
        }
        setSelectedVersion(res.new_version ?? null);
        toast(
          `已退回 v${curVer.version}，自动修订生成 v${res.new_version} 并提炼 1 条经验候选`,
          "success",
        );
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

  // Production-safe 1-click assist for the 7-step Intelligent Organization Guided Tour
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
        setMyAiSubMode("threads");
        let targetThread = bundle?.my_ai_threads?.[0];
        if (!targetThread) {
          targetThread = await aiTeamApi.createMyAiThread({
            title: "新需求梳理 · 客户 A 会员积分系统",
            project_id: "customer-a",
            visibility: "public",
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
          targetGroup = created.group ?? null;
          targetVer = created.deliverable_versions?.[0] ?? null;
          if (targetGroup) {
            setSelectedGroupId(targetGroup.group_id);
            onSelectTaskUrl?.(targetGroup.group_id);
          }
        }
        if (targetGroup && targetVer) {
          const res = await aiTeamApi.rejectDeliverable(
            targetGroup.group_id,
            targetVer.version,
            "请补充积分核销并发幂等失败时的错误码与重试退避验收条件",
          );
          const refreshed = await loadBundle(targetGroup.group_id);
          if (refreshed) {
            triggerLiveExecAnimation(
              (targetGroup.pipeline_roles?.length || 3),
              refreshed.group_messages.length,
            );
          }
          setSelectedVersion(res.new_version ?? null);
          toast(
            `已退回 v${targetVer.version}，自动修订生成 v${res.new_version} 并提炼 1 条经验候选`,
            "success",
          );
          tourNotify("deliverable_rejected");
        }
      } else if (step.id === "deliverable_approved") {
        onChangeNav("tasks");
        setTaskSubView("detail");
        toggleRightCollapsed(false);
        setRightTab("doc");
        setSelectedVersion(null);
        setDiffVisible(true);
        if (activeGroup && curVer) {
          if (activeGroup.pipeline_stage === "approved") {
            toast(`v${curVer.version} 已完成人工验收锁定`, "info");
            tourNotify("deliverable_approved");
          } else {
            await handleApprove();
          }
        } else {
          toast("请先创建一个带交付物的任务后再验收", "warn");
        }
      } else if (step.id === "experience_published") {
        jumpToRightTab("audit");
        const cand = taskCandidateExps[0] ?? allCandidateExps[0];
        if (cand) {
          await aiTeamApi.publishExperience(cand.exp_id);
          await loadBundle(activeGroup?.group_id);
          toast(`已审核发布经验 #${cand.exp_id}，后续任务将自动复用`, "success");
        } else {
          toast("当前暂无待审核候选经验，流程已闭环", "info");
        }
        tourNotify("experience_published");
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "引导协助执行失败", "error");
    } finally {
      setTourBusy(false);
    }
  };

  // Render inline markdown with clickable #M-xxx citation pills & .revBlock
  const renderMarkdownContent = (md: string) => {
    const lines = (md || "").split(/\r?\n/);
    const renderInline = (line: string, keyPrefix: string) => {
      const parts = line.split(/(#M-\d+)/g);
      return parts.map((part, idx) => {
        const match = /^#M-(\d+)$/.exec(part);
        if (match) {
          const pk = Number(match[1]);
          const cite = groupCitations.find((c) => c.msg_pk === pk);
          const isStale = Boolean(
            cite?.requirement_id && staleReqSet.has(cite.requirement_id),
          );
          return (
            <button
              key={`${keyPrefix}-${idx}`}
              type="button"
              className={`${styles.docCitePill} ${
                isStale ? styles.docCitePillStale : ""
              }`}
              onClick={() => setCiteDrawerMsgPk(pk)}
            >
              {isStale ? "⚠️ " : ""}
              {part}
            </button>
          );
        }
        return <span key={`${keyPrefix}-${idx}`}>{part}</span>;
      });
    };

    const nodes: React.ReactNode[] = [];
    let inRevBlock = false;
    let revLines: string[] = [];

    const flushRev = (key: string) => {
      if (!revLines.length) return;
      nodes.push(
        <div key={key} className={styles.revBlock}>
          {revLines.map((rl, rIdx) => (
            <div key={rIdx}>{renderInline(rl, `${key}-${rIdx}`)}</div>
          ))}
        </div>,
      );
      revLines = [];
      inRevBlock = false;
    };

    lines.forEach((raw, idx) => {
      const trimmed = raw.trim();
      if (trimmed.startsWith("### v") && trimmed.includes("修订")) {
        flushRev(`rev-pre-${idx}`);
        inRevBlock = true;
        revLines.push(trimmed.replace(/^###\s*/, ""));
        return;
      }
      if (inRevBlock) {
        if (!trimmed || trimmed.startsWith("## ")) {
          flushRev(`rev-${idx}`);
        } else {
          revLines.push(trimmed);
          return;
        }
      }
      if (trimmed.startsWith("# ")) {
        nodes.push(<h1 key={idx}>{renderInline(trimmed.slice(2), `h1-${idx}`)}</h1>);
      } else if (trimmed.startsWith("## ")) {
        nodes.push(<h2 key={idx}>{renderInline(trimmed.slice(3), `h2-${idx}`)}</h2>);
      } else if (trimmed.startsWith("### ")) {
        nodes.push(<h3 key={idx}>{renderInline(trimmed.slice(4), `h3-${idx}`)}</h3>);
      } else if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
        nodes.push(
          <div key={idx} style={{ paddingLeft: 14 }}>
            • {renderInline(trimmed.slice(2), `li-${idx}`)}
          </div>,
        );
      } else if (trimmed) {
        nodes.push(<p key={idx}>{renderInline(trimmed, `p-${idx}`)}</p>);
      }
    });
    flushRev("rev-end");
    return nodes;
  };

  // Highlight dynamic @<role> mentions in task messages
  const renderMessageText = (text: string) => {
    const names = activeRoles
      .map((r) => r.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .filter(Boolean);
    if (!names.length) return text;
    const regex = new RegExp(`(@(?:${names.join("|")}))`, "g");
    return text.split(regex).map((chunk, i) =>
      chunk.startsWith("@") ? (
        <span key={i} className={styles.mentionTag}>
          {chunk}
        </span>
      ) : (
        <span key={i}>{chunk}</span>
      ),
    );
  };

  // Left sidebar content (rendered inline on desktop, inside Drawer on mobile)
  const usedCents = activeGroup?.budget_used_cents ?? 0;
  const limitCents = activeGroup?.budget_limit_cents ?? 2500;
  const budgetPct = Math.min(100, Math.round((usedCents / Math.max(1, limitCents)) * 100));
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

      {/* 2x2 Fixed Core Navigation Grid (mobile drawer) */}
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

      {/* Single-line Team Task Stream (ONLY Task Name + 5 Converged Statuses) */}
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
              activeNav === "tasks" &&
              activeGroup?.group_id === task.group_id;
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

      {/* Compact Footer: Budget + Citations Jump Link */}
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
              style={{ width: `${budgetPct}%`, background: budgetColor }}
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

  // Determine first content-producing message index for attaching #M-xxx citation cards (NO ai-executor hardcode!)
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

  // Helper: render native BotChat slots when in My AI view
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
      setNativeThreadProjectId(hit.project_id || "customer-a");
      setNativeThreadPublic(hit.visibility === "public");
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
        project_id: nativeThreadProjectId || "customer-a",
      });
      toast(
        isPublic ? "当前会话已切换为「团队公开只读」" : "当前会话已设为「仅自己可见」",
        "success",
      );
      await loadBundle();
    } catch (err) {
      toast(err instanceof Error ? err.message : "切换可见性失败", "error");
    }
  };

  // Plan C board KPIs & filtered task cards
  const boardMetrics = useMemo(() => {
    let running = 0;
    let awaiting = 0;
    let attention = 0;
    let usedSum = 0;
    let limitSum = 0;
    for (const t of tasks) {
      const st = taskStatusMeta(t.pipeline_stage);
      if (st.label === "进行中") running += 1;
      else if (st.label === "待测试") awaiting += 1;
      else if (st.label === "待补充" || st.label === "已熔断") attention += 1;
      usedSum += t.budget_used_cents || 0;
      limitSum += t.budget_limit_cents || 2500;
    }
    return {
      running,
      awaiting,
      attention,
      usedSum,
      limitSum,
    };
  }, [tasks]);

  const filteredBoardTasks = useMemo(() => {
    if (boardStatusFilter === "all") return tasks;
    return tasks.filter((t) => {
      const label = taskStatusMeta(t.pipeline_stage).label;
      if (boardStatusFilter === "running") return label === "进行中";
      if (boardStatusFilter === "need_info") return label === "待补充";
      if (boardStatusFilter === "awaiting_human") return label === "待测试";
      if (boardStatusFilter === "approved") return label === "已完成";
      if (boardStatusFilter === "halted") return label === "已熔断";
      return true;
    });
  }, [tasks, boardStatusFilter]);

  // Build dynamic appWindow class & custom right-width variable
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

  const activeStageMeta = taskStatusMeta(activeGroup?.pipeline_stage);
  const activePillCls =
    activeStageMeta.tone === "amber"
      ? styles.pillAmber
      : activeStageMeta.tone === "green"
      ? styles.pillGreen
      : activeStageMeta.tone === "red"
      ? styles.pillRed
      : styles.pillBlue;

  const showExecStageBoard =
    liveExec.active || activeGroup?.pipeline_stage === "executing";

  const canChannels = userCan(authUser, "channels");

  return (
    <div
      className={styles.root}
      style={
        !mobile && !isWide && !rightCollapsed && rightWidth
          ? ({ ["--right-w" as string]: `${rightWidth}px` } as React.CSSProperties)
          : undefined
      }
    >
      {/* Top-center click-through Toast Stack (z-index 1120) */}
      <div className={styles.toastStack}>
        {toasts.map((item) => (
          <div
            key={item.id}
            className={`${styles.toastItem} ${
              item.tone === "success"
                ? styles.toastSuccess
                : item.tone === "warn"
                ? styles.toastWarn
                : item.tone === "error"
                ? styles.toastError
                : styles.toastInfo
            }`}
          >
            {item.text}
          </div>
        ))}
      </div>

      {/* Unified 58px Chrome Header (sub-pages moved to left MainLayout Octop Bot tree) */}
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
          </button>
          <button
            type="button"
            className={`${styles.stageBtn} ${styles.stageBtnPrimary}`}
            onClick={() => {
              if (tourActive) {
                setTourMinimized(false);
              } else {
                setTourWelcomeOpen(true);
              }
            }}
          >
            <Compass size={14} />
            <span className={styles.hideOnNarrow}>🧭 全流程引导</span>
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
          <Button
            type="primary"
            size="small"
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
            <button
              type="button"
              className={styles.stageBtn}
              onClick={() => {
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
              ↺ 重置
            </button>
          )}
        </div>
      </header>

      {/* Main Window */}
      <div ref={appWindowRef} className={windowClass}>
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

        {/* VIEW 1A: Plan C Organization Overview Board */}
        {activeNav === "tasks" && taskSubView === "board" && (
          <section className={styles.boardWrap}>
            <div className={styles.boardKpiStrip}>
              <div className={styles.boardKpiCard}>
                <span className={styles.boardKpiLabel}>进行中任务</span>
                <span
                  className={styles.boardKpiVal}
                  style={{ color: "var(--fn-color-info, #3b82f6)" }}
                >
                  {boardMetrics.running}
                </span>
              </div>
              <div className={styles.boardKpiCard}>
                <span className={styles.boardKpiLabel}>待测试确认</span>
                <span
                  className={styles.boardKpiVal}
                  style={{ color: "var(--accent-blue)" }}
                >
                  {boardMetrics.awaiting}
                </span>
              </div>
              <div className={styles.boardKpiCard}>
                <span className={styles.boardKpiLabel}>待补充 / 已熔断</span>
                <span
                  className={styles.boardKpiVal}
                  style={{ color: "var(--accent-amber)" }}
                >
                  {boardMetrics.attention}
                </span>
              </div>
              <div className={styles.boardKpiCard}>
                <span className={styles.boardKpiLabel}>团队任务总预算</span>
                <span className={styles.boardKpiVal}>
                  {fmtYuan(boardMetrics.usedSum)}{" "}
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 500,
                      color: "var(--text-muted)",
                    }}
                  >
                    / {fmtYuan(boardMetrics.limitSum)}
                  </span>
                </span>
              </div>
            </div>

            <div className={styles.boardFilterRow}>
              <div className={styles.boardFilterPills}>
                <span
                  style={{
                    fontSize: 13.5,
                    fontWeight: 700,
                    color: "var(--text-primary)",
                    marginRight: 6,
                  }}
                >
                  组织任务巡检看板
                </span>
                {(
                  [
                    ["all", "全部状态"],
                    ["running", "进行中"],
                    ["need_info", "待补充"],
                    ["awaiting_human", "待测试"],
                    ["approved", "已完成"],
                    ["halted", "已熔断"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={`${styles.boardFilterPill} ${
                      boardStatusFilter === key
                        ? styles.boardFilterPillActive
                        : ""
                    }`}
                    onClick={() => setBoardStatusFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                显示 {filteredBoardTasks.length} / {tasks.length} 个团队交付任务
              </span>
            </div>

            <div className={styles.boardGrid}>
              {filteredBoardTasks.length === 0 ? (
                <div className={styles.emptyBox} style={{ gridColumn: "1 / -1" }}>
                  {tasks.length === 0
                    ? "当前团队还没有交付任务。点击右上「新建任务」发起协作。"
                    : "当前筛选状态下暂无匹配任务。"}
                </div>
              ) : (
                filteredBoardTasks.map((task) => {
                  const st = taskStatusMeta(task.pipeline_stage);
                  const pillCls =
                    st.tone === "amber"
                      ? styles.pillAmber
                      : st.tone === "green"
                      ? styles.pillGreen
                      : st.tone === "red"
                      ? styles.pillRed
                      : styles.pillBlue;
                  const accentColor =
                    st.tone === "amber"
                      ? "var(--accent-amber)"
                      : st.tone === "green"
                      ? "var(--accent-green)"
                      : st.tone === "red"
                      ? "var(--accent-red)"
                      : "var(--accent-blue)";
                  const roleNames =
                    task.pipeline_roles && task.pipeline_roles.length > 0
                      ? task.pipeline_roles.map((r) => r.name).join(" → ")
                      : DEFAULT_ROLES.map((r) => r.name).join(" → ");
                  const selected = activeGroup?.group_id === task.group_id;
                  return (
                    <button
                      key={task.group_id}
                      type="button"
                      className={`${styles.boardCard} ${
                        selected ? styles.boardCardSelected : ""
                      }`}
                      onClick={() => selectTask(task.group_id)}
                    >
                      <div
                        className={styles.boardCardAccent}
                        style={{ background: accentColor }}
                      />
                      <div className={styles.boardCardBody}>
                        <div className={styles.boardCardHead}>
                          <span className={styles.boardCardTitle}>
                            {task.name}
                          </span>
                          <span className={`${styles.statusPill} ${pillCls}`}>
                            {st.label}
                          </span>
                        </div>
                        <div className={styles.boardCardPipeline}>
                          协作管线：{roleNames}
                        </div>
                        <div className={styles.boardCardMeta}>
                          <span className={styles.boardMetaChip}>
                            版本 v{task.current_version || 0}
                          </span>
                          <span className={styles.boardMetaChip}>
                            负责人：{task.owner_name}
                          </span>
                          <span className={styles.boardMetaChip}>
                            预算 {fmtYuan(task.budget_used_cents)} /{" "}
                            {fmtYuan(task.budget_limit_cents)}
                          </span>
                        </div>
                      </div>
                      <div className={styles.boardCardFoot}>
                        <span>
                          修订 {task.revision_count}/{task.max_revisions} 轮
                        </span>
                        <span className={styles.boardCardEnter}>
                          进入协作 ›
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </section>
        )}

        {/* VIEW 1B: Tasks Collaboration Detail (Middle Column + Collapsible/Resizable Right Panel) */}
        {activeNav === "tasks" && taskSubView === "detail" && (
          <>
            <section className={styles.midCol}>
              <div className={styles.colHeader}>
                <div className={styles.colTitleGroup}>
                  <div className={styles.colTitleRow}>
                    <button
                      type="button"
                      className={styles.iconChipBtn}
                      onClick={() => setTaskSubView("board")}
                      title="返回组织看板总览"
                    >
                      <ArrowLeft size={13} />
                      <span>看板</span>
                    </button>
                    <span className={styles.colTitle}>
                      {activeGroup?.name || (loading ? "加载中..." : "尚未选择交付任务")}
                    </span>
                    {activeGroup && (
                      <span className={`${styles.statusPill} ${activePillCls}`}>
                        {activeStageMeta.label}
                      </span>
                    )}
                    {tasks.length > 1 && activeGroup && (
                      <Select
                        size="small"
                        value={activeGroup.group_id}
                        style={{ minWidth: 168 }}
                        onChange={(gid) => selectTask(gid)}
                        options={tasks.map((t) => ({
                          value: t.group_id,
                          label: `${t.name} · ${taskStatusMeta(t.pipeline_stage).label}`,
                        }))}
                      />
                    )}
                  </div>
                  {activeGroup && (
                    <div className={styles.colSub}>
                      负责人：{activeGroup.owner_name} ·{" "}
                      {activeRoles.map((r) => r.name).join(" → ")} · 预算{" "}
                      {fmtYuan(usedCents)}/{fmtYuan(limitCents)} ·{" "}
                      <button
                        type="button"
                        style={{
                          border: "none",
                          background: "none",
                          padding: 0,
                          color: "var(--accent-blue)",
                          fontSize: 12,
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                        onClick={() => jumpToRightTab("basis")}
                      >
                        可溯源依据 {basisCount} 项 ›
                      </button>
                    </div>
                  )}
                </div>

                {/* Task-top 4 lightweight native icons + Expand Deliverable button when collapsed */}
                <div className={styles.taskActionIcons}>
                  {activeGroup && (
                    <>
                      <Tooltip title="群文件（原生 GroupFiles）">
                        <button
                          type="button"
                          className={styles.iconChipBtn}
                          aria-label="群文件"
                          onClick={() => setTaskDrawer("files")}
                        >
                          <FolderOpen size={14} />
                        </button>
                      </Tooltip>
                      <Tooltip title="群共享记忆（原生 GroupMemory）">
                        <button
                          type="button"
                          className={styles.iconChipBtn}
                          aria-label="群记忆"
                          onClick={() => setTaskDrawer("memory")}
                        >
                          <FileText size={14} />
                        </button>
                      </Tooltip>
                      {canChannels && (
                        <Tooltip title="外部 IM 渠道绑定（原生 GroupChannels）">
                          <button
                            type="button"
                            className={styles.iconChipBtn}
                            aria-label="外部渠道"
                            onClick={() => setTaskDrawer("channels")}
                          >
                            <Radio size={14} />
                          </button>
                        </Tooltip>
                      )}
                      <Tooltip title="任务设置与自定义角色编排">
                        <button
                          type="button"
                          className={styles.iconChipBtn}
                          aria-label="群设置"
                          onClick={() => setTaskSettingsOpen(true)}
                        >
                          <Settings2 size={14} />
                        </button>
                      </Tooltip>
                    </>
                  )}
                  {rightCollapsed && activeGroup && (
                    <button
                      type="button"
                      className={`${styles.iconChipBtn}`}
                      style={{
                        borderColor: "var(--accent-blue)",
                        color: "var(--accent-blue)",
                        fontWeight: 600,
                      }}
                      onClick={() => toggleRightCollapsed(false)}
                    >
                      <PanelRightOpen size={14} />
                      <span>
                        展开交付物
                        {curVer ? ` · v${curVer.version}` : ""}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {/* Single-line Dynamic 1~N Role Pipeline Stepper */}
              {activeGroup && (
                <div className={styles.pipelineBar}>
                  {activeRoles.map((role, idx) => {
                    const isDone =
                      activeGroup.pipeline_stage === "awaiting_human" ||
                      activeGroup.pipeline_stage === "approved" ||
                      activeGroup.pipeline_stage === "halted" ||
                      (liveExec.active && idx < liveExec.stageIndex) ||
                      (activeGroup.pipeline_stage === "executing" && idx === 0);
                    const isActive =
                      (liveExec.active && idx === liveExec.stageIndex) ||
                      (activeGroup.pipeline_stage === "executing" &&
                        idx === Math.min(1, activeRoles.length - 1)) ||
                      (activeGroup.pipeline_stage === "need_info" && idx === 0);
                    return (
                      <span
                        key={role.agent_id}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <span
                          className={`${styles.pipeStep} ${
                            isDone
                              ? styles.pipeDone
                              : isActive
                              ? styles.pipeActive
                              : ""
                          }`}
                        >
                          {idx + 1}. {role.name} {isDone ? "✓" : ""}
                        </span>
                        <span className={styles.pipeArrow}>→</span>
                      </span>
                    );
                  })}
                  <span
                    className={`${styles.pipeStep} ${
                      activeGroup.pipeline_stage === "approved"
                        ? styles.pipeDone
                        : activeGroup.pipeline_stage === "halted"
                        ? styles.pipeRed
                        : activeGroup.pipeline_stage === "awaiting_human" ||
                          activeGroup.pipeline_stage === "need_info"
                        ? styles.pipeWarn
                        : ""
                    }`}
                  >
                    {activeRoles.length + 1}. {activeStageMeta.label}
                  </span>
                </div>
              )}

              {/* Message Collaboration Feed */}
              <div className={styles.feed}>
                {!activeGroup ? (
                  <div className={styles.emptyBox}>
                    当前团队还没有交付任务。点击左栏顶部 <strong>+</strong>{" "}
                    按钮即可发起新任务，并自由选择参与的 AI 角色与默认系统提示词。
                  </div>
                ) : (
                  <>
                    {visibleMessages.map((msg, idx) => {
                      const isAlert = msg.slot.includes("req_alert");
                      const isHalt = msg.slot.startsWith("halt:");
                      const isHuman = msg.role === "user";
                      return (
                        <div key={msg.message_id} className={styles.msgItem}>
                          <div className={styles.msgMeta}>
                            <span className={styles.msgSender}>
                              {msg.sender_name}
                            </span>
                            <span className={styles.msgTime}>
                              {msg.time_label}
                            </span>
                          </div>
                          <div
                            className={`${styles.bubble} ${
                              isAlert
                                ? styles.bubbleAlert
                                : isHalt
                                ? styles.bubbleHalt
                                : isHuman
                                ? styles.bubbleHuman
                                : ""
                            }`}
                          >
                            {renderMessageText(msg.text)}
                          </div>

                          {/* Mount #M-xxx citation cards on first content-producing message */}
                          {idx === citeAttachMsgIdx &&
                            groupCitations.length > 0 && (
                              <div
                                style={{
                                  display: "flex",
                                  flexDirection: "column",
                                  gap: 8,
                                  marginTop: 4,
                                }}
                              >
                                {groupCitations.map((c) => {
                                  const isStale = Boolean(
                                    (c.requirement_id &&
                                      staleReqSet.has(c.requirement_id)) ||
                                      c.requirement_status === "revoked",
                                  );
                                  return (
                                    <div
                                      key={c.msg_pk}
                                      className={`${styles.citeCard} ${
                                        isStale ? styles.citeCardStale : ""
                                      }`}
                                      onClick={() => setCiteDrawerMsgPk(c.msg_pk)}
                                    >
                                      <div className={styles.citeHead}>
                                        <span>
                                          <strong>{c.owner_name}</strong> ·{" "}
                                          {c.requirement_status === "revoked"
                                            ? "⚠️ 要求已撤回"
                                            : isStale
                                            ? `⚠️ 已修订 v${c.requirement_version}`
                                            : "已确认项目要求"}
                                        </span>
                                        <span style={{ color: "var(--accent-blue)", fontWeight: 600 }}>
                                          {c.citation_code} · 查看原文溯源 ↗
                                        </span>
                                      </div>
                                      <div className={styles.citeQuote}>
                                        {c.quote_excerpt}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                        </div>
                      );
                    })}

                    {/* Dynamic Bottom Status Row */}
                    {liveExec.active && (
                      <div className={styles.typingRow}>
                        <span>
                          ⏳ 正在执行阶段 {liveExec.stageIndex + 1}/
                          {activeRoles.length}：
                          {activeRoles[liveExec.stageIndex]?.name || "工作 AI"}
                          ...
                        </span>
                        <Button size="small" type="link" onClick={skipLiveExec}>
                          跳过进度动画 ›
                        </Button>
                      </div>
                    )}
                    {!liveExec.active &&
                      activeGroup.pipeline_stage === "approved" && (
                        <div className={styles.typingRow}>
                          ✓ v{activeGroup.current_version} 已由负责人人工验收锁定归档。
                        </div>
                      )}
                    {!liveExec.active &&
                      activeGroup.pipeline_stage === "halted" && (
                        <div
                          className={styles.typingRow}
                          style={{
                            background: "var(--accent-red-bg)",
                            color: "var(--accent-red)",
                          }}
                        >
                          🛑 已触发修订轮次/预算熔断保护，自动循环已停止，请负责人人工接管。
                        </div>
                      )}
                    {!liveExec.active &&
                      (activeGroup.pipeline_stage === "need_info" ||
                        activeGroup.pipeline_stage === "executing") && (
                        <div className={styles.typingRow}>
                          💡 在下方补充说明或上传资料后，角色流水线将自动生成新版交付物并提交待测试。
                        </div>
                      )}
                    {!liveExec.active &&
                      activeGroup.pipeline_stage === "awaiting_human" &&
                      taskCandidateExps.length > 0 && (
                        <div
                          className={`${styles.typingRow} ${styles.typingRowClickable}`}
                          onClick={() => jumpToRightTab("audit")}
                        >
                          <span>
                            ✨ 本任务已提炼 {taskCandidateExps.length} 条待审核团队经验候选（未发布前不参与新任务匹配）
                          </span>
                          <strong style={{ color: "var(--accent-blue)" }}>
                            去审核 ›
                          </strong>
                        </div>
                      )}
                  </>
                )}
              </div>

              {/* Composer */}
              {activeGroup && (
                <div className={styles.composer}>
                  <div className={styles.composerToolbar}>
                    <div className={styles.composerLeftBtns}>
                      <label className={styles.miniBtn}>
                        📎 补充资料
                        <input
                          type="file"
                          accept=".txt,.md,.csv,.json"
                          style={{ display: "none" }}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (!f) return;
                            const reader = new FileReader();
                            reader.onload = () =>
                              setPendingAttach({
                                name: f.name,
                                content: String(reader.result || ""),
                              });
                            reader.readAsText(f);
                          }}
                        />
                      </label>
                      {activeRoles.map((r) => (
                        <button
                          key={r.agent_id}
                          type="button"
                          className={styles.miniBtn}
                          onClick={() =>
                            updateComposerText(
                              (composerText ? composerText + " " : "") +
                                `@${r.name} `,
                            )
                          }
                        >
                          @{r.name}
                        </button>
                      ))}
                      <button
                        type="button"
                        className={styles.miniBtn}
                        onClick={() => setCitePickerOpen(true)}
                      >
                        <MessageSquareQuote size={13} />+ 引用团队对话
                      </button>
                      <button
                        type="button"
                        className={styles.miniBtn}
                        onClick={() => setRefDialogOpen(true)}
                      >
                        <History size={13} />
                        跨 Bot 历史引用
                      </button>
                    </div>
                    {pendingAttach && (
                      <Tag
                        closable
                        color="blue"
                        onClose={() => setPendingAttach(null)}
                      >
                        📎 {pendingAttach.name}
                      </Tag>
                    )}
                  </div>
                  <div className={styles.composerInputRow}>
                    <textarea
                      className={styles.composerTextarea}
                      placeholder={`以 ${
                        bundle?.current_user?.display_name || "当前成员"
                      } 身份补充要求或 @指定角色（Enter 发送，Shift+Enter 换行）...`}
                      value={composerText}
                      onChange={(e) => updateComposerText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          void handleSendTaskMessage();
                        }
                      }}
                    />
                    <button
                      type="button"
                      className={styles.btnPrimary}
                      disabled={sendingMsg || (!composerText.trim() && !pendingAttach)}
                      onClick={() => void handleSendTaskMessage()}
                    >
                      {sendingMsg ? "发送中..." : "发送"}
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* Right Panel (Collapsed Rail OR Expanded 3-Tab Deliverable Panel) */}
            {rightCollapsed ? (
              <div
                className={styles.rightCollapsedRail}
                title="展开交付物审阅（Alt+]）"
                onClick={() => toggleRightCollapsed(false)}
              >
                <PanelRightOpen size={16} />
                <span className={styles.railDot} />
                <span className={styles.railVer}>
                  {curVer ? `v${curVer.version}` : "空"}
                </span>
                <span className={styles.railLabel}>展开交付物审阅</span>
              </div>
            ) : (
              <aside className={styles.rightCol}>
                <div
                  className={`${styles.colResizer} ${
                    resizing ? styles.colResizerActive : ""
                  }`}
                  title="拖拽调整宽度，双击恢复默认"
                  onMouseDown={() => setResizing(true)}
                  onDoubleClick={() => {
                    setRightWidth(null);
                    try {
                      localStorage.removeItem(RIGHT_PANEL_STORAGE_KEYS.width);
                    } catch {
                      // ignore
                    }
                    toast("已恢复右栏默认宽度", "info");
                  }}
                />
                <div className={styles.rightHeader}>
                  <select
                    className={styles.versionSelect}
                    aria-label="选择交付物版本"
                    value={curVer ? String(curVer.version) : ""}
                    disabled={!versions.length}
                    onChange={(e) => {
                      setSelectedVersion(Number(e.target.value));
                      setDiffVisible(false);
                    }}
                  >
                    {!activeGroup ? (
                      <option value="">无版本</option>
                    ) : !versions.length ? (
                      <option value="">暂无版本</option>
                    ) : (
                      versions.map((v) => (
                        <option key={v.version} value={String(v.version)}>
                          v{v.version} · {humanVersionStatusLabel(v.human_status)}
                        </option>
                      ))
                    )}
                  </select>
                  <Space size={6}>
                    {curVer && (
                      <Tooltip title="导出当前版本 Markdown">
                        <button
                          type="button"
                          className={styles.iconChipBtn}
                          onClick={() =>
                            exportDeliverableMd(
                              curVer.title,
                              curVer.version,
                              curVer.content_md,
                            )
                          }
                        >
                          <Download size={14} />
                          <span>导出 .md</span>
                        </button>
                      </Tooltip>
                    )}
                    <Tooltip title="收起交付物栏（Alt+]）">
                      <button
                        type="button"
                        className={styles.iconChipBtn}
                        aria-label="收起右栏"
                        onClick={() => toggleRightCollapsed(true)}
                      >
                        <PanelRightClose size={15} />
                      </button>
                    </Tooltip>
                  </Space>
                </div>

                {/* 3 Focused Tabs */}
                {activeGroup && (
                  <div className={styles.rightTabs}>
                    <button
                      type="button"
                      className={`${styles.rightTab} ${
                        rightTab === "doc" ? styles.rightTabActive : ""
                      }`}
                      onClick={() => setRightTab("doc")}
                    >
                      交付物正文
                    </button>
                    <button
                      type="button"
                      data-tour-target="rtab-audit"
                      className={`${styles.rightTab} ${
                        rightTab === "audit" ? styles.rightTabActive : ""
                      }`}
                      onClick={() => setRightTab("audit")}
                    >
                      经验与审计
                      {taskCandidateExps.length > 0 && (
                        <span className={`${styles.cntPill} ${styles.cntPillAmber}`}>
                          {taskCandidateExps.length}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      className={`${styles.rightTab} ${
                        rightTab === "basis" ? styles.rightTabActive : ""
                      }`}
                      onClick={() => setRightTab("basis")}
                    >
                      关联依据
                      <span className={styles.cntPill}>{basisCount}</span>
                    </button>
                  </div>
                )}

                <div className={styles.rightBody}>
                  {!activeGroup ? (
                    <div className={styles.emptyBox}>
                      选择左侧任务或新建交付任务后，可在此审阅版本正文、对比行级 Diff 并执行负责人专属{" "}
                      <code>human_only</code> 验收。
                    </div>
                  ) : rightTab === "doc" ? (
                    <div className={styles.docCanvas}>
                      {/* Live Execution Stage Board (.exec-stage-card) */}
                      {showExecStageBoard && (
                        <div className={styles.execStageCard}>
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              fontSize: 13,
                              fontWeight: 700,
                            }}
                          >
                            <span>⚡ 实时协同执行进度</span>
                            {liveExec.active ? (
                              <Button
                                size="small"
                                type="link"
                                onClick={skipLiveExec}
                              >
                                跳过进度动画 ›
                              </Button>
                            ) : (
                              <Button
                                size="small"
                                type="primary"
                                loading={sendingMsg}
                                onClick={() =>
                                  void handleSendTaskMessage(
                                    "请完成当前执行阶段并提交检查角色生成正式待测试交付物",
                                  )
                                }
                              >
                                ▶ 完成执行并提交检查
                              </Button>
                            )}
                          </div>
                          {activeRoles.map((r, idx) => {
                            const status = liveExec.active
                              ? idx < liveExec.stageIndex
                                ? "done"
                                : idx === liveExec.stageIndex
                                ? "active"
                                : "pending"
                              : idx === 0
                              ? "done"
                              : idx === Math.min(1, activeRoles.length - 1)
                              ? "active"
                              : "pending";
                            return (
                              <div key={r.agent_id} className={styles.execStageRow}>
                                <span>
                                  阶段 {idx + 1} · <strong>{r.name}</strong>
                                </span>
                                <Tag
                                  color={
                                    status === "done"
                                      ? "green"
                                      : status === "active"
                                      ? "blue"
                                      : "default"
                                  }
                                >
                                  {status === "done"
                                    ? "已完成 ✓"
                                    : status === "active"
                                    ? "执行中..."
                                    : "等待中"}
                                </Tag>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {!curVer ? (
                        <div className={styles.emptyBox}>
                          当前任务尚无交付物版本（处于「{activeStageMeta.label}」状态）。
                          <br />
                          请在中栏补充任务目标或上传参考资料，角色流水线将自动产出 v1 交付物。
                        </div>
                      ) : (
                        <>
                          <div className={styles.docHeaderRow}>
                            <div>
                              <div className={styles.docTitle}>
                                {curVer.title}
                              </div>
                              <div
                                style={{
                                  fontSize: 12,
                                  color: "var(--text-muted)",
                                  marginTop: 4,
                                }}
                              >
                                {curVer.page_summary} · SHA256{" "}
                                <code>{curVer.content_hash.slice(0, 10)}</code>
                              </div>
                            </div>
                            {prevVer && (
                              <button
                                type="button"
                                className={styles.miniBtn}
                                onClick={() => setDiffVisible((v) => !v)}
                              >
                                {diffVisible
                                  ? "返回正文视图"
                                  : `对比 v${prevVer.version} 变更`}
                              </button>
                            )}
                          </div>

                          {/* Provenance Line (.prov-line) */}
                          <div className={styles.provLine}>
                            <button
                              type="button"
                              className={styles.provLink}
                              onClick={() => setRightTab("basis")}
                            >
                              溯源引用 {groupCitations.length} 处
                            </button>
                            {(curVer.experiences ?? []).map((e) => (
                              <button
                                key={e.exp_id}
                                type="button"
                                className={styles.provLink}
                                onClick={() => setRightTab("basis")}
                              >
                                应用经验 #{e.exp_id} v{e.version}
                              </button>
                            ))}
                          </div>

                          {diffVisible && prevVer ? (
                            <div className={styles.diffBox}>
                              {computeLineDiff(
                                prevVer.content_md,
                                curVer.content_md,
                              ).map((line, i) => (
                                <div
                                  key={i}
                                  className={
                                    line.kind === "add"
                                      ? styles.diffAdd
                                      : line.kind === "del"
                                      ? styles.diffDel
                                      : styles.diffSame
                                  }
                                >
                                  {line.kind === "add"
                                    ? "+ "
                                    : line.kind === "del"
                                    ? "- "
                                    : "  "}
                                  {line.text}
                                </div>
                              ))}
                            </div>
                          ) : (
                            <div className={styles.mdRender}>
                              {renderMarkdownContent(curVer.content_md)}
                            </div>
                          )}

                          {taskCandidateExps.length > 0 && (
                            <div
                              className={`${styles.typingRow} ${styles.typingRowClickable}`}
                              onClick={() => setRightTab("audit")}
                            >
                              <span>
                                ✨ 发现 {taskCandidateExps.length} 条待审核团队经验候选
                              </span>
                              <strong style={{ color: "var(--accent-blue)" }}>
                                前往「经验与审计」›
                              </strong>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  ) : rightTab === "audit" ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                      <div>
                        <div style={{ fontSize: 13.5, fontWeight: 700, marginBottom: 8 }}>
                          本任务提炼的团队经验（8 字段独立审核）
                        </div>
                        {taskExperiences.length === 0 ? (
                          <div className={styles.emptyBox}>
                            本任务尚未提炼经验候选（退回修订时自动提取）。
                          </div>
                        ) : (
                          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                            {taskExperiences.map((exp) => (
                              <div key={exp.exp_id} className={styles.expCard}>
                                <div
                                  style={{
                                    display: "flex",
                                    justifyContent: "space-between",
                                    alignItems: "center",
                                  }}
                                >
                                  <strong>
                                    #{exp.exp_id} v{exp.version} · {exp.title}
                                  </strong>
                                  <Tag
                                    color={
                                      exp.status === "published"
                                        ? "green"
                                        : exp.status === "disabled"
                                        ? "default"
                                        : "orange"
                                    }
                                  >
                                    {exp.status === "published"
                                      ? "已发布生效"
                                      : exp.status === "disabled"
                                      ? "已停用"
                                      : "待审核"}
                                  </Tag>
                                </div>
                                <div style={{ fontSize: 12.5 }}>
                                  <strong>适用：</strong>
                                  {exp.applicable_when}
                                </div>
                                <div style={{ fontSize: 12.5 }}>
                                  <strong>不适用：</strong>
                                  {exp.not_applicable_when}
                                </div>
                                <div style={{ fontSize: 12.5 }}>
                                  <strong>步骤：</strong>
                                  {exp.action_steps}
                                </div>
                                <Space size={8}>
                                  <Button
                                    size="small"
                                    type="primary"
                                    data-tour-target="publish-exp-btn"
                                    onClick={() => setExpEditTarget(exp)}
                                  >
                                    {exp.status === "published"
                                      ? "编辑并升级"
                                      : "审核并发布"}
                                  </Button>
                                  {exp.status === "published" && (
                                    <Button
                                      size="small"
                                      danger
                                      onClick={() =>
                                        void aiTeamApi
                                          .disableExperience(exp.exp_id)
                                          .then(() => {
                                            toast(`已停用经验 #${exp.exp_id}`, "info");
                                            return loadBundle(activeGroup.group_id);
                                          })
                                      }
                                    >
                                      停用
                                    </Button>
                                  )}
                                </Space>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div>
                        <div style={{ fontSize: 13.5, fontWeight: 700, marginBottom: 8 }}>
                          交付版本与验收审计记录
                        </div>
                        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                          {versions.map((v) => (
                            <div
                              key={v.version}
                              style={{
                                padding: "10px 12px",
                                borderRadius: 10,
                                border: "1px solid var(--border-default)",
                                cursor: "pointer",
                              }}
                              onClick={() => {
                                setSelectedVersion(v.version);
                                setRightTab("doc");
                              }}
                            >
                              <div
                                style={{
                                  display: "flex",
                                  justifyContent: "space-between",
                                  fontSize: 13,
                                  fontWeight: 600,
                                }}
                              >
                                <span>
                                  v{v.version} · {humanVersionStatusLabel(v.human_status)}
                                </span>
                                <span style={{ fontSize: 12, opacity: 0.65 }}>
                                  {v.time_label || ""}
                                </span>
                              </div>
                              {v.checker_summary && (
                                <div style={{ fontSize: 12, opacity: 0.78, marginTop: 4 }}>
                                  自检：{v.checker_summary}
                                </div>
                              )}
                              {v.human_comment && (
                                <div style={{ fontSize: 12, color: "var(--accent-amber)", marginTop: 3 }}>
                                  退回意见：{v.human_comment}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : (
                    /* Basis Tab (关联依据) */
                    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                        }}
                      >
                        <strong style={{ fontSize: 13.5 }}>
                          关联团队公开对话（{groupCitations.length}）
                        </strong>
                        <Button
                          size="small"
                          type="primary"
                          onClick={() => setCitePickerOpen(true)}
                        >
                          + 引入团队公开对话
                        </Button>
                      </div>
                      {groupCitations.length === 0 ? (
                        <div className={styles.emptyBox}>
                          当前任务未关联外部公开对话。
                        </div>
                      ) : (
                        groupCitations.map((c) => {
                          const isStale = Boolean(
                            (c.requirement_id &&
                              staleReqSet.has(c.requirement_id)) ||
                              c.requirement_status === "revoked",
                          );
                          return (
                            <div
                              key={c.msg_pk}
                              className={`${styles.citeCard} ${
                                isStale ? styles.citeCardStale : ""
                              }`}
                              onClick={() => setCiteDrawerMsgPk(c.msg_pk)}
                            >
                              <div className={styles.citeHead}>
                                <strong>
                                  {c.owner_name} · {c.citation_code}
                                </strong>
                                <span>展开溯源 ↗</span>
                              </div>
                              <div className={styles.citeQuote}>
                                {c.quote_excerpt}
                              </div>
                            </div>
                          );
                        })
                      )}

                      <strong style={{ fontSize: 13.5 }}>
                        本版本应用的团队经验快照（{curVer?.experiences?.length ?? 0}）
                      </strong>
                      {(curVer?.experiences ?? []).length === 0 ? (
                        <div className={styles.emptyBox}>
                          本版本暂无自动应用的生效团队经验。
                        </div>
                      ) : (
                        curVer!.experiences.map((e) => (
                          <div
                            key={e.exp_id}
                            style={{
                              padding: "10px 12px",
                              borderRadius: 10,
                              border: "1px solid var(--border-default)",
                              fontSize: 13,
                            }}
                          >
                            <strong>
                              #{e.exp_id} v{e.version}
                            </strong>{" "}
                            · {e.title}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>

                {/* Human-Only Acceptance Footer */}
                <div className={styles.acceptBar}>
                  {!activeGroup ? (
                    <div className={styles.acceptInfo}>
                      创建任务后可执行负责人专属 <code>human_only</code> 验收
                    </div>
                  ) : !curVer ? (
                    <>
                      <div className={styles.acceptInfo}>
                        等待产出首版交付物后开放验收
                      </div>
                      <button type="button" className={styles.btnPrimary} disabled>
                        等待生成交付物
                      </button>
                    </>
                  ) : !isLatestVersion && latestVer ? (
                    <>
                      <div className={styles.acceptInfo}>
                        当前查看历史版本 v{curVer.version}（仅最新版可验收）
                      </div>
                      <button
                        type="button"
                        className={styles.btnPrimary}
                        onClick={() => {
                          setSelectedVersion(latestVer.version);
                          setDiffVisible(false);
                        }}
                      >
                        切回最新版 v{latestVer.version}
                      </button>
                    </>
                  ) : !isTaskOwner ? (
                    <div className={styles.acceptInfo}>
                      <Lock size={13} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                      仅任务负责人 <strong>{activeGroup.owner_name}</strong> 可执行{" "}
                      <code>human_only</code> 验收或退回
                    </div>
                  ) : activeGroup.pipeline_stage === "approved" ? (
                    <>
                      <div className={styles.acceptInfo}>
                        {staleReqSet.size > 0
                          ? "⚠️ 关联依据有新变更，可按需退回重修"
                          : `✓ v${curVer.version} 已验收锁定`}
                      </div>
                      <Space size={8}>
                        <button
                          type="button"
                          className={styles.btnSecondary}
                          onClick={() => setRejectModalOpen(true)}
                        >
                          退回重修
                        </button>
                        <button type="button" className={styles.btnPrimary} disabled>
                          已完成 v{curVer.version} ✓
                        </button>
                      </Space>
                    </>
                  ) : activeGroup.pipeline_stage === "halted" ? (
                    <>
                      <div className={styles.acceptInfo} style={{ color: "var(--accent-red)" }}>
                        已触发熔断 · 交由负责人人工接管
                      </div>
                      <button
                        type="button"
                        className={styles.btnPrimary}
                        onClick={() => void handleApprove()}
                      >
                        人工接管 · 验收 v{curVer.version}
                      </button>
                    </>
                  ) : (
                    <>
                      <div className={styles.acceptInfo}>
                        {staleReqSet.size > 0
                          ? "⚠️ 关联项目要求已变更，请核对后验收"
                          : `human_only 验收 · 修订 ${activeGroup.revision_count}/${activeGroup.max_revisions}`}
                      </div>
                      <Space size={8}>
                        <button
                          type="button"
                          data-tour-target="reject-btn"
                          className={styles.btnSecondary}
                          onClick={() => setRejectModalOpen(true)}
                        >
                          退回修改 ({activeGroup.revision_count}/
                          {activeGroup.max_revisions})
                        </button>
                        <button
                          type="button"
                          data-tour-target="approve-btn"
                          className={styles.btnPrimary}
                          onClick={() => void handleApprove()}
                        >
                          批准验收 v{curVer.version} ✓
                        </button>
                      </Space>
                    </>
                  )}
                </div>
              </aside>
            )}
          </>
        )}

        {/* VIEW 2: Free Multi-Bot Group Chat (group_kind === 'chat', native GroupRoom) */}
        {activeNav === "chatRoom" && (
          <section className={styles.widePane}>
            {nativeGroupRoom ?? (
              <div style={{ padding: 24 }}>
                <div className={styles.emptyBox}>未找到对应的自由多 Bot 群聊房间。</div>
              </div>
            )}
          </section>
        )}

        {/* VIEW 3: My AI (Wide View — Direct Fusion of Native BotChat + Directory + Project Threads) */}
        {activeNav === "myai" && (
          <section className={styles.widePane}>
            <div className={styles.colHeader}>
              <div className={styles.colTitleGroup}>
                <div className={styles.colTitle}>我的 AI · 专属助手与 Bot 空间</div>
                <div className={styles.colSub}>
                  直接融合原生单 Bot 对话（历史线程、侧聊、隐私、本地电脑、斜杠命令）与 Tier-2 项目要求升格
                </div>
              </div>
              <Space size={8}>
                <Button
                  size="small"
                  type={myAiSubMode === "threads" ? "primary" : "default"}
                  onClick={() => setMyAiSubMode("threads")}
                >
                  项目工作会话 ({bundle?.my_ai_threads?.length ?? 0})
                </Button>
                <Button
                  size="small"
                  type={myAiSubMode === "bots" ? "primary" : "default"}
                  onClick={() => setMyAiSubMode("bots")}
                >
                  原生 Bot 目录 ({bots.length})
                </Button>
                {standalone && (
                  <Button
                    size="small"
                    icon={<Plus size={14} />}
                    onClick={onOpenCreateFreeGroup}
                  >
                    新建自由多 Bot 群
                  </Button>
                )}
              </Space>
            </div>

            <div className={styles.myAiSplit}>
              <div className={styles.myAiLeft}>
                {myAiSubMode === "bots" && nativeBotDirectory ? (
                  <div
                    style={{
                      flex: 1,
                      minHeight: 0,
                      overflowY: "auto",
                      display: "flex",
                      flexDirection: "column",
                    }}
                  >
                    {nativeBotDirectory}
                  </div>
                ) : (
                  <div
                    style={{
                      flex: 1,
                      minHeight: 0,
                      overflowY: "auto",
                      padding: 12,
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                    }}
                  >
                    <Button
                      type="primary"
                      size="small"
                      icon={<Plus size={14} />}
                      data-tour-target="myai-new-thread-btn"
                      onClick={() =>
                        void aiTeamApi
                          .createMyAiThread({
                            title: `新项目梳理 · ${new Date().toLocaleTimeString()}`,
                            project_id: "customer-a",
                            visibility: "public",
                          })
                          .then((th) => {
                            setSelectedMyAiThreadId(th.thread_id);
                            toast("已新建项目工作会话", "success");
                            return loadBundle();
                          })
                      }
                    >
                      新建项目工作会话
                    </Button>
                    {(bundle?.my_ai_threads ?? []).map((th) => {
                      const active = activeMyAiThread?.thread_id === th.thread_id;
                      return (
                        <button
                          key={th.thread_id}
                          type="button"
                          className={`${styles.taskRow} ${
                            active ? styles.taskRowActive : ""
                          }`}
                          onClick={() => setSelectedMyAiThreadId(th.thread_id)}
                        >
                          {active && <span className={styles.activeBar} />}
                          <span className={styles.taskName}>{th.title}</span>
                          <span style={{ fontSize: 12 }}>
                            {th.visibility === "public" ? "🌐" : "🔒"}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className={styles.myAiRight}>
                {myAiSubMode === "bots" && selectedBot && renderNativeBotChat ? (
                  renderNativeBotChat({
                    extraHeaderControls: (
                      <Space size={6} style={{ marginRight: 6 }}>
                        <Input
                          size="small"
                          style={{ width: 112 }}
                          prefix="项目"
                          value={nativeThreadProjectId}
                          onChange={(e) => setNativeThreadProjectId(e.target.value)}
                        />
                        <Button
                          size="small"
                          onClick={() =>
                            void handleToggleNativeVisibility(!nativeThreadPublic)
                          }
                        >
                          {nativeThreadPublic ? "🌐 团队公开只读" : "🔒 仅自己可见"}
                        </Button>
                      </Space>
                    ),
                    renderMessageBadge: (msg) =>
                      msg.role === "assistant" ? (
                        <div style={{ padding: "0 16px 2px" }}>
                          <Tag color="default" style={{ fontSize: 11.5 }}>
                            AI 建议 · 非约束
                          </Tag>
                        </div>
                      ) : null,
                    renderMessageFooter: (msg) => {
                      if (msg.role !== "user" || !msg.msgPk || !selectedThreadId) {
                        return null;
                      }
                      const req = (bundle?.project_requirements ?? []).find(
                        (r) => r.source_msg_pk === msg.msgPk,
                      );
                      return (
                        <div
                          style={{
                            padding: "2px 16px 6px",
                            display: "flex",
                            justifyContent: "flex-end",
                            alignItems: "center",
                            gap: 8,
                          }}
                        >
                          {req && (
                            <Tag
                              color={
                                req.status === "revoked" ? "red" : "green"
                              }
                            >
                              已确认项目要求 {req.req_id} v{req.version}
                            </Tag>
                          )}
                          <Button
                            size="small"
                            type="link"
                            data-tour-target="confirm-req-btn"
                            onClick={() =>
                              setReqModalTarget({
                                mode: req ? "edit" : "confirm",
                                thread_id: selectedThreadId,
                                msg_pk: msg.msgPk!,
                                project_id: nativeThreadProjectId || "customer-a",
                                req_id: req?.req_id,
                                title:
                                  req?.title ||
                                  msg.content.slice(0, 28) ||
                                  "项目要求",
                                statement: req?.statement || msg.content,
                              })
                            }
                          >
                            {req ? "修订 / 撤回要求" : "✓ 确认为项目要求"}
                          </Button>
                        </div>
                      );
                    },
                  })
                ) : activeMyAiThread ? (
                  <>
                    <div className={styles.colHeader}>
                      <div className={styles.colTitleGroup}>
                        <div className={styles.colTitle}>
                          {activeMyAiThread.title}
                        </div>
                        <div className={styles.colSub}>
                          项目：{activeMyAiThread.project_id} ·{" "}
                          {activeMyAiThread.visibility === "public"
                            ? "🌐 团队公开只读（同团队任务 AI 可溯源引用）"
                            : "🔒 仅自己可见（私密隔离）"}
                        </div>
                      </div>
                      <Button
                        size="small"
                        onClick={() =>
                          void aiTeamApi
                            .patchThreadVisibility(activeMyAiThread.thread_id, {
                              visibility:
                                activeMyAiThread.visibility === "public"
                                  ? "private"
                                  : "public",
                              project_id: activeMyAiThread.project_id,
                            })
                            .then(() => {
                              toast("会话可见性已更新", "success");
                              return loadBundle();
                            })
                        }
                      >
                        {activeMyAiThread.visibility === "public"
                          ? "切换为 🔒 仅自己可见"
                          : "切换为 🌐 团队公开只读"}
                      </Button>
                    </div>
                    <div className={styles.feed}>
                      {activeMyAiThread.messages.map((m) => (
                        <div key={m.msg_pk} className={styles.msgItem}>
                          <div className={styles.msgMeta}>
                            <span className={styles.msgSender}>
                              {m.role === "user"
                                ? bundle?.current_user?.display_name || "我"
                                : "专属助手"}
                            </span>
                            {m.is_ai_suggestion && (
                              <Tag>AI 建议 · 非约束</Tag>
                            )}
                            {m.requirement_id && (
                              <Tag
                                color={
                                  m.requirement_status === "revoked"
                                    ? "red"
                                    : "green"
                                }
                              >
                                已确认项目要求 {m.requirement_id} v
                                {m.requirement_version || 1}
                              </Tag>
                            )}
                            <span className={styles.msgTime}>
                              {m.citation_code} · {m.time_label}
                            </span>
                          </div>
                          <div
                            className={`${styles.bubble} ${
                              m.role === "user" ? styles.bubbleHuman : ""
                            }`}
                          >
                            {m.text}
                          </div>
                          {m.role === "user" && (
                            <div>
                              <Button
                                size="small"
                                data-tour-target="confirm-req-btn"
                                onClick={() =>
                                  setReqModalTarget({
                                    mode: m.requirement_id ? "edit" : "confirm",
                                    thread_id: activeMyAiThread.thread_id,
                                    msg_pk: m.msg_pk,
                                    project_id: activeMyAiThread.project_id,
                                    req_id: m.requirement_id || undefined,
                                    title: m.text.slice(0, 28),
                                    statement: m.text,
                                  })
                                }
                              >
                                {m.requirement_id
                                  ? "修订 / 撤回要求"
                                  : "✓ 确认为项目要求"}
                              </Button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                    <div className={styles.composer}>
                      <div className={styles.composerInputRow}>
                        <textarea
                          className={styles.composerTextarea}
                          placeholder="记录需求背景、与专属助手梳理方案..."
                          value={myAiDraft}
                          onChange={(e) => setMyAiDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.shiftKey) {
                              e.preventDefault();
                              if (!myAiDraft.trim() || myAiSending) return;
                              setMyAiSending(true);
                              void aiTeamApi
                                .postMyAiMessage(
                                  activeMyAiThread.thread_id,
                                  myAiDraft.trim(),
                                )
                                .then(() => {
                                  setMyAiDraft("");
                                  return loadBundle();
                                })
                                .finally(() => setMyAiSending(false));
                            }
                          }}
                        />
                        <button
                          type="button"
                          className={styles.btnPrimary}
                          disabled={myAiSending || !myAiDraft.trim()}
                          onClick={() => {
                            if (!myAiDraft.trim()) return;
                            setMyAiSending(true);
                            void aiTeamApi
                              .postMyAiMessage(
                                activeMyAiThread.thread_id,
                                myAiDraft.trim(),
                              )
                              .then(() => {
                                setMyAiDraft("");
                                return loadBundle();
                              })
                              .finally(() => setMyAiSending(false));
                          }}
                        >
                          {myAiSending ? "回复中..." : "发送"}
                        </button>
                      </div>
                    </div>
                  </>
                ) : (
                  <div style={{ padding: 24 }}>
                    <div className={styles.emptyBox}>
                      请从左侧选择一个原生 Bot 或新建项目工作会话开始对话。
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>
        )}

        {/* VIEW 4: Team Public Conversations Directory (Wide View) */}
        {activeNav === "team" && (
          <section className={styles.widePane}>
            <div className={styles.colHeader}>
              <div className={styles.colTitleGroup}>
                <div className={styles.colTitle}>团队对话 · 公开只读目录</div>
                <div className={styles.colSub}>
                  同团队成员主动设为公开的记录；旁观者严格只读，不可代发或改写原要求
                </div>
              </div>
              <Space size={8}>
                <Select
                  size="small"
                  style={{ width: 130 }}
                  value={teamProjFilter}
                  onChange={setTeamProjFilter}
                  options={[
                    { value: "all", label: "全部项目" },
                    ...Array.from(
                      new Set(
                        (bundle?.public_threads ?? []).map((p) => p.project_id),
                      ),
                    ).map((pid) => ({ value: pid, label: pid })),
                  ]}
                />
                <Input
                  size="small"
                  placeholder="搜索团队公开记录..."
                  style={{ width: 220 }}
                  value={teamSearch}
                  onChange={(e) => setTeamSearch(e.target.value)}
                />
              </Space>
            </div>
            <div className={styles.dirBody}>
              {teamPublicList.length === 0 ? (
                <div className={styles.emptyBox}>
                  当前团队暂无符合条件的公开对话记录。
                </div>
              ) : (
                teamPublicList.map((m, idx) => (
                  <div key={m.msg_pk} className={styles.pubCard}>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: 8,
                      }}
                    >
                      <Space size={6}>
                        <strong>{m.owner_name}</strong>
                        <Tag color={m.is_ai_suggestion ? "default" : "blue"}>
                          {m.authority_tag}
                        </Tag>
                        <Tag>{m.project_id}</Tag>
                        <Tag color={m.observer_readonly ? "default" : "green"}>
                          {m.observer_readonly ? "🔒 旁观只读" : "我的发言"}
                        </Tag>
                      </Space>
                      <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                        {m.citation_code} · {m.time_label}
                      </span>
                    </div>
                    <div style={{ fontSize: 14, lineHeight: "23px" }}>{m.text}</div>
                    <Space size={8}>
                      <Button
                        size="small"
                        data-tour-target={idx === 0 ? "cite-to-task-btn" : undefined}
                        onClick={() => void handleAttachCitation(m.msg_pk)}
                      >
                        + 引用到当前任务
                      </Button>
                      <Button
                        size="small"
                        type="link"
                        onClick={() => setCiteDrawerMsgPk(m.msg_pk)}
                      >
                        展开上下文溯源 ↗
                      </Button>
                    </Space>
                  </div>
                ))
              )}
            </div>
          </section>
        )}

        {/* VIEW 5: Team Experiences Governance (Wide View, 4-State Filter) */}
        {activeNav === "exp" && (
          <section className={styles.widePane}>
            <div className={styles.colHeader}>
              <div className={styles.colTitleGroup}>
                <div className={styles.colTitle}>团队经验 · 8 字段治理库</div>
                <div className={styles.colSub}>
                  任务验收与经验发布彻底解耦；未审核候选绝不进入新任务自动匹配
                </div>
              </div>
              <Space size={6}>
                {(
                  [
                    ["all", "全部"],
                    ["candidate", "待审核"],
                    ["published", "已发布生效"],
                    ["disabled", "已停用"],
                  ] as const
                ).map(([key, label]) => (
                  <Button
                    key={key}
                    size="small"
                    type={expStatusFilter === key ? "primary" : "default"}
                    onClick={() => setExpStatusFilter(key)}
                  >
                    {label}
                  </Button>
                ))}
              </Space>
            </div>
            <div className={styles.expGrid}>
              {(bundle?.team_experiences ?? [])
                .filter(
                  (e) =>
                    expStatusFilter === "all" || e.status === expStatusFilter,
                )
                .map((exp) => (
                  <div key={exp.exp_id} className={styles.expCard}>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                      }}
                    >
                      <strong style={{ fontSize: 14 }}>
                        #{exp.exp_id} v{exp.version}
                      </strong>
                      <Tag
                        color={
                          exp.status === "published"
                            ? "green"
                            : exp.status === "disabled"
                            ? "default"
                            : "orange"
                        }
                      >
                        {exp.status === "published"
                          ? "已发布生效"
                          : exp.status === "disabled"
                          ? "已停用"
                          : "待审核"}
                      </Tag>
                    </div>
                    <div style={{ fontSize: 14, fontWeight: 600 }}>
                      {exp.title}
                    </div>
                    <div style={{ fontSize: 12.5 }}>
                      <strong>适用条件：</strong>
                      {exp.applicable_when}
                    </div>
                    <div style={{ fontSize: 12.5 }}>
                      <strong>不适用条件：</strong>
                      {exp.not_applicable_when}
                    </div>
                    <div style={{ fontSize: 12.5 }}>
                      <strong>执行步骤：</strong>
                      {exp.action_steps}
                    </div>
                    {exp.source_revision_note && (
                      <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                        {exp.source_revision_note}
                      </div>
                    )}
                    <Space size={8} style={{ marginTop: 4 }}>
                      <Button
                        size="small"
                        type="primary"
                        onClick={() => setExpEditTarget(exp)}
                      >
                        {exp.status === "published"
                          ? "编辑 / 升级版本"
                          : exp.status === "disabled"
                          ? "重新启用"
                          : "审核并发布"}
                      </Button>
                      {exp.status === "published" && (
                        <Button
                          size="small"
                          danger
                          onClick={() =>
                            void aiTeamApi
                              .disableExperience(exp.exp_id)
                              .then(() => {
                                toast(`已停用经验 #${exp.exp_id}`, "info");
                                return loadBundle();
                              })
                          }
                        >
                          停用
                        </Button>
                      )}
                    </Space>
                  </div>
                ))}
            </div>
          </section>
        )}
      </div>

      {/* 7-Step Intelligent Organization End-to-End Guided Tour Floating Dock */}
      {tourActive && !tourMinimized && TOUR_STEPS[tourStepIdx] && (
        <div className={styles.tourDock}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 6,
            }}
          >
            <Space size={6}>
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                智能组织全流程 · {tourStepIdx + 1}/{TOUR_STEPS.length}
              </Tag>
              <Tag style={{ marginInlineEnd: 0 }}>
                {TOUR_STEPS[tourStepIdx].stageLabel}
              </Tag>
            </Space>
            <Space size={2}>
              <Button
                size="small"
                type="text"
                onClick={() => syncViewForTourStep(tourStepIdx)}
              >
                定位
              </Button>
              <Button
                size="small"
                type="text"
                onClick={() => setTourMinimized(true)}
              >
                最小化
              </Button>
              <Button
                size="small"
                type="text"
                onClick={() => setTourActive(false)}
              >
                退出
              </Button>
            </Space>
          </div>

          <div className={styles.tourStepStrip} aria-label="引导步骤进度">
            {TOUR_STEPS.map((st, idx) => {
              const done = tourCompletedIds.includes(st.id);
              const active = idx === tourStepIdx;
              return (
                <button
                  key={st.id}
                  type="button"
                  title={`${st.title}（${st.stageLabel}）`}
                  className={`${styles.tourStepDot} ${
                    active
                      ? styles.tourStepDotActive
                      : done
                      ? styles.tourStepDotDone
                      : ""
                  }`}
                  onClick={() => goToTourStep(idx)}
                >
                  {done && !active ? "✓" : st.stepNo}
                </button>
              );
            })}
          </div>

          <div style={{ fontSize: 14.5, fontWeight: 700 }}>
            {TOUR_STEPS[tourStepIdx].title}
          </div>
          <div style={{ fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.55 }}>
            {TOUR_STEPS[tourStepIdx].goal}
          </div>
          <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
            操作指引：{TOUR_STEPS[tourStepIdx].actionHint}
          </div>
          <Space style={{ justifyContent: "space-between", width: "100%" }}>
            <Button
              size="small"
              type="primary"
              loading={tourBusy}
              onClick={() => void runTourAssist()}
            >
              {TOUR_STEPS[tourStepIdx].assistLabel}
            </Button>
            <Space size={4}>
              {tourStepIdx > 0 && (
                <Button
                  size="small"
                  onClick={() => goToTourStep(tourStepIdx - 1)}
                >
                  上一步
                </Button>
              )}
              <Button
                size="small"
                onClick={() => {
                  if (tourStepIdx + 1 >= TOUR_STEPS.length) {
                    setTourActive(false);
                    setTourFinishOpen(true);
                  } else {
                    goToTourStep(tourStepIdx + 1);
                  }
                }}
              >
                {tourStepIdx + 1 >= TOUR_STEPS.length ? "完成" : "跳过"}
              </Button>
            </Space>
          </Space>
        </div>
      )}
      {tourActive && tourMinimized && (
        <button
          type="button"
          className={styles.tourMiniPill}
          onClick={() => setTourMinimized(false)}
        >
          🧭 引导进度 {tourStepIdx + 1}/{TOUR_STEPS.length}
        </button>
      )}

      {/* Tour Welcome Modal (Production-Safe — Never Wipes Production DB) */}
      <Modal
        open={tourWelcomeOpen}
        onCancel={() => setTourWelcomeOpen(false)}
        onOk={() => {
          setTourWelcomeOpen(false);
          setTourCompletedIds([]);
          setTourStepIdx(0);
          setTourMinimized(false);
          setTourActive(true);
          syncViewForTourStep(0);
        }}
        title="🧭 7 步走通「智能组织协作」全流程"
        okText="开始 7 步引导"
        width={540}
      >
        <p style={{ fontSize: 13.5, lineHeight: 1.75, marginBottom: 10 }}>
          以「客户 A 会员积分系统需求方案」为主线，带您串联整个智能组织的 4 大核心空间，走通完整业务闭环：
        </p>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 6,
            padding: "10px 12px",
            borderRadius: 10,
            background: "var(--bg-surface-2)",
            fontSize: 12.5,
            lineHeight: 1.6,
            marginBottom: 12,
          }}
        >
          {TOUR_STEPS.map((st) => (
            <div key={st.id}>
              <strong>{st.title}</strong> ·{" "}
              <span style={{ color: "var(--text-secondary)" }}>
                [{st.stageLabel}] {st.goal}
              </span>
            </div>
          ))}
        </div>
        <p style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 0 }}>
          安全说明：本引导直接在您当前登录账号与团队工作区内安全运行，支持手动实操或每步一键体验，不会清空或覆盖已有真实数据。
        </p>
      </Modal>

      {/* Tour Completion Celebration Modal */}
      <Modal
        open={tourFinishOpen}
        onCancel={() => setTourFinishOpen(false)}
        title="🎉 智能组织全流程闭环已完成！"
        footer={[
          <Button
            key="restart"
            onClick={() => {
              setTourFinishOpen(false);
              setTourCompletedIds([]);
              setTourStepIdx(0);
              setTourMinimized(false);
              setTourActive(true);
              syncViewForTourStep(0);
            }}
          >
            重新体验
          </Button>,
          <Button
            key="exp"
            onClick={() => {
              setTourFinishOpen(false);
              onChangeNav("exp");
            }}
          >
            查看团队经验库
          </Button>,
          <Button
            key="board"
            type="primary"
            onClick={() => {
              setTourFinishOpen(false);
              onChangeNav("tasks");
              setTaskSubView("board");
            }}
          >
            回到组织看板
          </Button>,
        ]}
      >
        <p style={{ fontSize: 13.5, lineHeight: 1.75 }}>
          您已经完整走通了智能组织的核心协作闭环：
          <br />
          <strong>角色库编排</strong> → <strong>我的 AI 提炼 #M-xxx 约束</strong> →{" "}
          <strong>组织看板发起多角色交付 v1</strong> → <strong>团队对话只读溯源引用</strong> →{" "}
          <strong>退回自动修订 v2</strong> → <strong>Diff 核验与 human_only 验收</strong> →{" "}
          <strong>独立审核发布团队经验</strong>。
        </p>
        <p style={{ fontSize: 12.5, color: "var(--text-muted)", marginBottom: 0 }}>
          后续新建同项目任务时，已发布的团队经验与项目要求会自动参与匹配与溯源。
        </p>
      </Modal>

      {/* Task-Top Native Drawers: GroupFiles / GroupMemory / GroupChannels / ReferenceDialog */}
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
          title="外部 IM 渠道绑定（原生 GroupChannels）"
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

      {/* Unified Modals & Drawers */}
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
          if (res.group?.pipeline_stage !== "need_info") {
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
        onClose={() => setTaskSettingsOpen(false)}
        onSaved={(res) => {
          setBundle(res);
        }}
        toast={toast}
      />
    </div>
  );
}
