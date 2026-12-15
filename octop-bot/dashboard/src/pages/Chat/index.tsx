import { useState, useCallback, useEffect, useRef, useMemo } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useParams, useLocation } from "react-router-dom";
import {
  ChatMessageActionsContext,
  QuoteMessageContext,
  useChatNavigate,
  useEmbeddedChat,
  type ChatPageProps,
  type ChatRouteParams,
} from "./ChatRouteContext";
import {
  PanelLeftOpen,
  GraduationCap,
  Users,
  Globe,
  FilePen,
  Terminal,
  FolderOpen,
  Activity,
  Link2,
  GitFork,
  ArrowLeft,
  Settings2,
  X,
} from "lucide-react";
import {
  dismissForkLineage,
  getForkLineage,
  saveForkLineage,
} from "../../utils/forkLineage";
import { Alert, Button, Empty, Spin, Tooltip } from "antd";
import cx from "classnames";
import { message as antMessage } from "@/utils/antdMessage";
import { showConfirmModal } from "../../utils/confirmModal";
import PlanReadyCard from "./components/PlanReadyCard";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useHitlEnabled } from "../../hooks/useHitlEnabled";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { navAllowed, userCan } from "../../utils/permissions";
import { useChat } from "./hooks/useChat";
import { useSessions, fetchAndSyncSessionArtifacts } from "./hooks/useSessions";
import * as chatStore from "./hooks/chatStore";
import { formatRunUsage, assistantTurnsFromEnd } from "./utils/chatMessages";
import { useChatSidebarState } from "./hooks/useChatSidebarState";
import { useChatHistoryRail } from "./hooks/useChatHistoryRail";
import { useChatDockPanel } from "./hooks/useChatDockPanel";
import { useChatSend, type ChatSendOverrides } from "./hooks/useChatSend";
import {
  useChatMessageQueue,
  type ChatQueueFlushContext,
  type QueuedChatItem,
} from "./hooks/useChatMessageQueue";
import { useChatNavigation } from "./hooks/useChatNavigation";
import { useChatSessionActions } from "./hooks/useChatSessionActions";

import { useChatComposerResources } from "./hooks/useChatComposerResources";
import type { HitlSessionPolicy } from "./utils/hitlSessionPolicy";
import {
  mergeAllowTools,
  parseHitlSessionPolicy,
} from "./utils/hitlSessionPolicy";
import { useChatContextWindow } from "./hooks/useChatContextWindow";
import { providerIdForTurn } from "../../utils/disableProviderStreamUsage";
import { providerApi } from "../../api/modules/provider";
import { useBrowserToolDetection } from "./hooks/useBrowserToolDetection";
import { useSkillRecordingWorkflow } from "./hooks/useSkillRecordingWorkflow";
import { listDockFilePathsForTree } from "./utils/dockFilePath";
import {
  shouldJumpToChromeInstall,
  WORKBENCH_BROWSER_PATH,
} from "./utils/chromeInstallGate";
import { isFileToolName } from "./constants";
import { browserApi } from "../../api/modules/browser";
import { octopThreadsApi } from "../../api/modules/octopThreads";
import type { TokenUsage } from "../../api/types";
import type { ChatAttachment } from "./hooks/useChat";
import MessageList from "./components/MessageList";
import ChatInput, { type ChatInputHandle } from "./components/ChatInput";
import WelcomeScreen from "./components/WelcomeScreen";
import LocalExecutionBar from "./components/LocalExecutionBar";
import AgentNotReadyScreen from "./components/AgentNotReadyScreen";
import ModelConfigEmpty from "./components/ModelConfigEmpty";
import AgentProfileDrawer from "../../components/AgentProfileDrawer";
import TrajectoryDrawer from "./components/TrajectoryDrawer";
import { useExpertChatWelcome } from "./hooks/useExpertQuickCards";
import { useSkills } from "../Agent/Skills/useSkills";
import { useChatSubagents } from "./hooks/useChatSubagents";
import {
  useAgent,
  selectEnabledExperts,
  projectChatAgentOption,
} from "../../context/AgentContext";
import { useLayoutMode } from "../../context/LayoutModeContext";
import { useBrowserSessionState } from "../../hooks/useBrowserSessionState";
import { prefetchVoiceConfig } from "../../hooks/useVoiceConfig";
import {
  canReadAgentRuntimeStatus,
  chatSkillCatalogAgentId,
  isSharedExpertViewer,
} from "../../utils/sharedExpert";
import { isRemoteShadowAgent } from "../../utils/remoteExpert";
import { isTeamAgent, teamMemberChatOption } from "../../utils/teamAgent";
import ChatDockPanels from "./components/ChatDockPanels";
import type { ChatDockAddTabHandlers } from "./components/ChatDockPanel";
import { ChatFilePreviewProvider } from "./ChatFilePreviewContext";
import { ChatAgentProfileProvider } from "./ChatAgentProfileContext";
import {
  ChatToolDockProvider,
  dockTabIdForToolCall,
} from "./ChatToolDockContext";
import ChatSidebarPanel from "./components/ChatSidebarPanel";
import ChatTitleBar, {
  ChatSidePanelToggle,
  ConversationHeading,
} from "./components/ChatTitleBar";
import ShareConversationDialog from "./components/ShareConversationDialog";
import { saveSessionShared } from "./utils/shareSession";
import { publicShareAvailable } from "./utils/publicShareHost";
import SessionShareMark from "./components/SessionShareMark";
import TeamChatBadge from "./components/TeamChatBadge";
import RemoteExpertHint from "./components/RemoteExpertHint";
import ChatComposerChrome from "./components/ChatComposerChrome";
import AskQuestionCard from "./components/AskQuestionCard";
import {
  findAutoResumableApproval,
  findPendingAsk,
  hasPendingHitl,
} from "./utils/pendingHitl";
import { isAgentChatReady } from "../../utils/agentError";
import { useMemoryMaintenance } from "./hooks/useMemoryMaintenance";
import MemoryMaintenanceBanner from "./components/MemoryMaintenanceBanner";
import { useHistoryMigration } from "./hooks/useHistoryMigration";
import HistoryMigrationBanner from "./components/HistoryMigrationBanner";
import { apiErrorMessage } from "../../utils/apiError";
import PwaInstallPrompt from "../../components/PwaInstallPrompt";
import { promptNeedsUserInput } from "../../utils/quickInputPrefill";
import { OPEN_NAV_RECORDS_EVENT } from "../../layouts/chatHistoryRail";
import {
  usePluginToolUis,
  setPluginUiDockHandlers,
} from "../../plugins/toolRenderers";
import type { BotGroup } from "../../api/modules/octopBot";
import GroupRoom from "../OctopBot/GroupRoom";
import { GroupForm } from "../OctopBot/GroupForms";
import { GroupCharacter } from "../OctopBot/BotCharacter";
import { useChatFreeGroups } from "./hooks/useChatFreeGroups";
import { useChatCoordination } from "./hooks/useChatCoordination";
import { useChatTeamBridge } from "./hooks/useChatTeamBridge";
import {
  appendCreateTaskQuickCard,
  useChatPublishTask,
} from "./hooks/useChatPublishTask";
import teamBridgeStyles from "./components/ChatTeamBridge.module.less";
import styles from "./index.module.less";

export default function ChatPage(props: ChatPageProps = {}) {
  return <ChatPageInner {...props} />;
}

function ChatPageInner({ isVisible = true, routeParams }: ChatPageProps) {
  const { t } = useTranslation();
  const navigate = useChatNavigate();
  const location = useLocation();
  prefetchVoiceConfig();
  const urlParams = useParams<ChatRouteParams>();
  const { agentId: routeAgentId, threadId, groupId } = routeParams ?? urlParams;
  usePluginToolUis({
    agentId: routeAgentId ?? null,
    threadId: threadId ?? null,
  });
  const isMobile = useIsMobile();
  const user = useCurrentUser();
  const { layoutMode } = useLayoutMode();
  const isMinimalLayout = layoutMode === "minimal";
  const canTerminal = userCan(user, "terminal");
  const chatHistoryRail = useChatHistoryRail();
  const embedded = useEmbeddedChat();
  const inFreeGroup = !embedded && Boolean(groupId);
  const freeGroups = useChatFreeGroups(!embedded);
  const { refresh: refreshFreeGroups } = freeGroups;
  const activeGroup = useMemo(
    () =>
      inFreeGroup && groupId
        ? freeGroups.groups.find((g) => g.group_id === groupId) ?? null
        : null,
    [inFreeGroup, groupId, freeGroups.groups],
  );
  const [groupDialog, setGroupDialog] = useState<
    { mode: "create" } | { mode: "edit"; group: BotGroup } | null
  >(null);
  const chatContentRef = useRef<HTMLDivElement>(null);
  const canConfigureModels = navAllowed(user, "models");
  const [shareTarget, setShareTarget] = useState<{
    agentId: string;
    threadId: string;
  } | null>(null);
  const openShare = useCallback((threadId: string, agentId?: string | null) => {
    if (!publicShareAvailable() || !agentId || !threadId) return;
    if (isRemoteShadowAgent({ agent_id: agentId })) return;
    setShareTarget({ agentId, threadId });
  }, []);
  const [browserRecording, setBrowserRecording] = useState(false);
  const [browserRecordingId, setBrowserRecordingId] = useState<string | null>(
    null,
  );
  const [, setBrowserLastRecordingId] = useState<string | null>(null);
  const {
    sidebarOpen,
    setSidebarOpen,
    sidebarWidth,
    isSidebarResizing,
    sidebarElRef,
    handleSidebarResizeStart,
  } = useChatSidebarState(isMobile);

  // Pre-fill text from router state or pending prefill ref (avoids re-render overwrite).
  const prefillInputRef = useRef(
    chatStore.consumePendingPrefillText() ||
      ((location.state as { prefillInput?: string } | null)?.prefillInput ??
        ""),
  );
  const chatInputRef = useRef<ChatInputHandle | null>(null);

  useEffect(() => {
    if (prefillInputRef.current) {
      navigate(location.pathname, { replace: true, state: {} });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const pending = chatStore.consumePendingPrefillText();
    const val =
      pending ||
      ((location.state as { prefillInput?: string } | null)?.prefillInput ??
        "");
    if (val && val !== prefillInputRef.current) {
      prefillInputRef.current = val;
      chatInputRef.current?.setPrefillText(val);
      navigate(location.pathname, { replace: true, state: {} });
    }
  }, [location.state, location.pathname, navigate]);

  const activeThreadId = threadId || null;

  const {
    activeAgentId,
    agents,
    setActiveAgent,
    refresh: refreshAgents,
    loading: agentsLoading,
  } = useAgent();
  const resolvedAgentId = routeAgentId || activeAgentId;
  const hitlEnabled = useHitlEnabled(resolvedAgentId);
  const activeAgent = useMemo(
    () => agents.find((a) => a.agent_id === resolvedAgentId) ?? null,
    [agents, resolvedAgentId],
  );
  // Cloud/bridge shadows already live elsewhere — no local public share URL.
  const shareLinks =
    publicShareAvailable() && !isRemoteShadowAgent(activeAgent ?? {});
  const agentChatReady = isAgentChatReady(activeAgent?.state, activeAgent);
  const trajectoryEnabled =
    activeAgent !== null && activeAgent.config?.enable_trajectory !== false;
  const sharedExpertViewer = isSharedExpertViewer(activeAgent ?? {}, user);
  const isTeamChat = isTeamAgent(activeAgent);
  const isManagedChat = activeAgent?.kind === "managed";
  const [agentProfileOpen, setAgentProfileOpen] = useState(false);
  const [profileAgentId, setProfileAgentId] = useState<string | null>(null);
  const profileAgent = useMemo(() => {
    if (!profileAgentId || profileAgentId === activeAgent?.agent_id) {
      return activeAgent;
    }
    const found = agents.find((item) => item.agent_id === profileAgentId);
    if (found) return found;
    if (!activeAgent) return null;
    return {
      ...activeAgent,
      agent_id: profileAgentId,
      name: profileAgentId,
      kind: "expert",
      member_ids: undefined,
      description: null,
    };
  }, [profileAgentId, agents, activeAgent]);
  const profileOpenLabel = isTeamChat
    ? t("chat.agentProfile.openTeam")
    : t("chat.agentProfile.open");
  const ProfileIcon = isTeamChat ? Users : GraduationCap;
  const noAgents = !agentsLoading && agents.length === 0;

  // Expert browsing and new conversations use enabled agents. Existing history
  // belongs to the user's accessible agents, even when their runtime is offline.
  const sidebarAgents = useMemo(
    () => selectEnabledExperts(agents, resolvedAgentId, { pinActive: false }),
    [agents, resolvedAgentId],
  );

  const unreadyExperts = Math.max(0, agents.length - sidebarAgents.length);

  const {
    status: memoryMaint,
    visible: memoryMaintVisible,
    blocking: memoryMaintBlocking,
    connectionLost: memoryMaintConnectionLost,
  } = useMemoryMaintenance(
    resolvedAgentId,
    agentChatReady &&
      !noAgents &&
      canReadAgentRuntimeStatus(activeAgent ?? {}, user),
  );
  const historyMigration = useHistoryMigration(
    resolvedAgentId,
    agentChatReady && !noAgents && !sharedExpertViewer,
  );

  const { quickCards: rawExpertQuickCards, welcomeSuffix } =
    useExpertChatWelcome(activeAgent);
  const expertQuickCards = useMemo(
    () =>
      appendCreateTaskQuickCard(
        rawExpertQuickCards,
        embedded?.onOpenNewTask,
        t("chatWelcome.createTaskTitle", "新建任务"),
        t(
          "chatWelcome.createTaskDesc",
          "上传文件或描述目标，交给 AI 团队协作完成",
        ),
      ),
    [embedded?.onOpenNewTask, rawExpertQuickCards, t],
  );
  const { skills: chatSkills } = useSkills(
    chatSkillCatalogAgentId(resolvedAgentId, agentChatReady, agentsLoading),
  );
  const chatSubagents = useChatSubagents(
    chatSkillCatalogAgentId(resolvedAgentId, agentChatReady, agentsLoading),
  );
  const [trajectoryDrawerOpen, setTrajectoryDrawerOpen] = useState(false);
  const [turnRailVisible, setTurnRailVisible] = useState(false);
  const {
    sessions,
    loading: sessionsLoading,
    hasMore: sessionsHasMore,
    loadingMore: sessionsLoadingMore,
    createSession,
    deleteSession,
    renameSession,
    pinSession,
    fetchSessions,
    loadMoreSessions,
    fetchAllSessions,
    ensureThreadInList,
  } = useSessions(resolvedAgentId ?? null);

  const handleLoadMoreSessions = useCallback(() => {
    void loadMoreSessions(activeThreadId ?? undefined);
  }, [loadMoreSessions, activeThreadId]);

  const handleFetchAllSessions = useCallback(() => {
    void fetchAllSessions(activeThreadId ?? undefined);
  }, [fetchAllSessions, activeThreadId]);

  useEffect(() => {
    if (routeAgentId && routeAgentId !== activeAgentId) {
      setActiveAgent(routeAgentId);
    }
  }, [routeAgentId, activeAgentId, setActiveAgent]);

  // Agent profile is agent-scoped — close when switching between two agents.
  const prevProfileAgentRef = useRef(resolvedAgentId);
  useEffect(() => {
    const prev = prevProfileAgentRef.current;
    prevProfileAgentRef.current = resolvedAgentId;
    if (prev == null || resolvedAgentId == null || prev === resolvedAgentId) {
      return;
    }
    setAgentProfileOpen(false);
    setProfileAgentId(null);
    setTrajectoryDrawerOpen(false);
  }, [resolvedAgentId]);

  // Weak stream resume may skip intermediate tokens — hint once after rebind.
  useEffect(() => {
    return chatStore.onStreamEvent((event) => {
      if (event.kind === "streamResume") {
        const key = activeThreadId || "__empty__";
        if (event.sessionId !== key) return;
        antMessage.info(t("chat.streamResumed"));
        return;
      }
      if (event.kind !== "streamEnd") return;
      const key = activeThreadId || "__empty__";
      if (event.sessionId !== key || !resolvedAgentId || key === "__empty__") {
        return;
      }
      void fetchAndSyncSessionArtifacts(resolvedAgentId, key);
    });
  }, [activeThreadId, resolvedAgentId, t]);

  // Refresh thread artifacts after file-producing tools finish (mid-turn updates).
  useEffect(() => {
    return chatStore.onToolEvent((event) => {
      if (event.kind !== "toolDone") return;
      const key = activeThreadId || "__empty__";
      if (event.sessionId !== key || !resolvedAgentId || key === "__empty__") {
        return;
      }
      if (!isFileToolName(event.toolName)) return;
      void fetchAndSyncSessionArtifacts(resolvedAgentId, key);
    });
  }, [activeThreadId, resolvedAgentId]);

  const {
    messages,
    isStreaming,
    thinkingStartedAt,
    historyLoading,
    historyError,
    historyHasMore,
    historyLoadingMore,
    historyRefreshing,
    historyHydrated,
    runUsage,
    contextUsage,
    pendingPlanPath,
    liveSpeakers,
    activeTurnId,
    sendMessage,
    editAndResend,
    cancelStream,
    loadHistory,
    loadMoreHistory,
    refreshHistory,
    retryHistory,
    clearMessages,
    resumeHitl,
  } = useChat(activeThreadId, resolvedAgentId, isTeamChat);

  const hasPendingHitlPause = useMemo(
    () => hasPendingHitl(messages),
    [messages],
  );
  const pendingAsk = useMemo(() => findPendingAsk(messages), [messages]);
  const autoResumedApprovalRef = useRef<string | null>(null);

  const refreshBrowserRef = useRef<() => void>(() => {});

  const { hasBrowserTool, setHasBrowserTool } = useBrowserToolDetection(
    activeThreadId,
    messages,
    () => refreshBrowserRef.current(),
  );

  const {
    sessionId: browserSessionId,
    state: browserSessionState,
    controlOwner: browserControlOwner,
    environment: browserEnvironment,
    refresh: refreshBrowserSession,
  } = useBrowserSessionState(
    threadId,
    hasBrowserTool,
    activeAgent?.bridge ? activeAgent.bridge_connection_id : null,
  );

  refreshBrowserRef.current = refreshBrowserSession;

  const {
    dockOpen,
    dockMode,
    openTabs,
    activeTabId,
    panelSizes: dockPanelSizes,
    isResizing: dockIsResizing,
    handleResizeStart: dockHandleResizeStart,
    handleClose: handleDockClose,
    handleModeChange: handleDockModeChange,
    openFileList,
    openFileAt,
    openKnowledgeCitation,
    openWorkspaceTab,
    openBrowserTab,
    openTerminalTab,
    openGitTab,
    openGitHistoryTab,
    openTurnDiffTab,
    toggleBrowserPanel,
    toggleWorkspacePanel,
    toggleSidePanel,
    toggleTerminalPanel,
    openToolUiTab,
    focusToolUiTab,
    closeTab: closeDockTab,
    setActiveTab: setDockActiveTab,
  } = useChatDockPanel(isMobile, resolvedAgentId);

  const chromeCheckInFlightRef = useRef(false);
  const bridgeConnectionId =
    activeAgent?.bridge && activeAgent.bridge_connection_id
      ? activeAgent.bridge_connection_id
      : null;
  const ensureChromeThen = useCallback(
    async (then: () => void) => {
      // A live session means Chrome is already running — skip the probe.
      if (!browserSessionId) {
        if (chromeCheckInFlightRef.current) return;
        chromeCheckInFlightRef.current = true;
        try {
          const env = await browserApi.checkEnvStatus(resolvedAgentId);
          if (shouldJumpToChromeInstall(env)) {
            // Peer Chromium install is not tunneled — only nudge local install UX.
            if (bridgeConnectionId) {
              showConfirmModal(
                {
                  title: t("browserWorkspace.chromeMissingTitle"),
                  content: t("chat.remoteExpert.manageToast"),
                  okText: t("common.confirm"),
                  cancelText: t("common.cancel"),
                },
                { isMobile },
              );
              return;
            }
            showConfirmModal(
              {
                title: t("browserWorkspace.chromeMissingTitle"),
                content: t("browserWorkspace.chromeMissingJumpToInstall"),
                okText: t("common.confirm"),
                cancelText: t("common.cancel"),
                onOk: () => {
                  navigate(WORKBENCH_BROWSER_PATH);
                },
              },
              { isMobile },
            );
            return;
          }
        } catch {
          // Probe failed — keep the existing open-panel behavior.
        } finally {
          chromeCheckInFlightRef.current = false;
        }
      }
      then();
    },
    [
      browserSessionId,
      bridgeConnectionId,
      isMobile,
      navigate,
      resolvedAgentId,
      t,
    ],
  );

  const handleToggleBrowserPanel = useCallback(() => {
    void ensureChromeThen(toggleBrowserPanel);
  }, [ensureChromeThen, toggleBrowserPanel]);

  const handleOpenBrowserTab = useCallback(() => {
    void ensureChromeThen(openBrowserTab);
  }, [ensureChromeThen, openBrowserTab]);

  const dockAddTab = useMemo((): ChatDockAddTabHandlers => {
    const handlers: ChatDockAddTabHandlers = {
      onOpenBrowser: handleOpenBrowserTab,
    };
    if (!sharedExpertViewer) {
      handlers.onOpenWorkspace = openWorkspaceTab;
      handlers.workspaceDisabled = !agentChatReady;
      handlers.workspaceDisabledHint = t("workspace.requiresRunning");
      handlers.onOpenFiles = openFileList;
    }
    if (canTerminal) {
      handlers.onOpenTerminal = openTerminalTab;
    }
    handlers.onOpenGit = openGitTab;
    return handlers;
  }, [
    agentChatReady,
    canTerminal,
    handleOpenBrowserTab,
    openFileList,
    openGitTab,
    openTerminalTab,
    openWorkspaceTab,
    sharedExpertViewer,
    t,
  ]);

  const closeToolUiPanel = useCallback(
    (callId: string) => {
      closeDockTab(dockTabIdForToolCall(callId));
    },
    [closeDockTab],
  );

  useEffect(() => {
    setPluginUiDockHandlers({
      openSidePanel: openToolUiTab,
      closeSidePanel: closeToolUiPanel,
    });
    return () => setPluginUiDockHandlers({});
  }, [openToolUiTab, closeToolUiPanel]);

  const composerSession = useMemo(
    () => sessions.find((session) => session.id === activeThreadId) ?? null,
    [sessions, activeThreadId],
  );

  const panelFilePaths = useMemo(() => {
    const fromTabs = openTabs
      .filter((tab) => tab.kind === "file")
      .map((tab) => ({
        path: tab.path,
        ...(tab.agentId ? { agentId: tab.agentId } : {}),
      }));
    const fromThread = (composerSession?.artifacts ?? []).map((item) => ({
      path: item.path,
      ...(item.agent_id ? { agentId: item.agent_id } : {}),
    }));
    return listDockFilePathsForTree(
      [...fromThread, ...fromTabs],
      resolvedAgentId,
    );
  }, [openTabs, resolvedAgentId, composerSession?.artifacts]);

  const dockAgentNameById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const a of agents) {
      if (a.agent_id) map[a.agent_id] = a.name || a.agent_id;
    }
    return map;
  }, [agents]);

  const {
    selectedModel: sharedSelection,
    setSelectedModel,
    selectedConnectors,
    selectedKnowledgeBaseIds,
    chatConnectors,
    chatKnowledgeBases,
    availableModels,
    modelsReady: sharedModelsReady,
    activeModelRef,
    activeExternalEngine,
    preferredModel,
    reasoningMode,
    reasoningEffort,
    handleReasoningChange,
    conversationMode,
    handleConversationModeChange,
    hitlPolicy,
    handleHitlPolicyChange,
    sessionModes,
    sessionMode,
    handleSessionModeChange,
    handleConnectorsChange,
    handleKnowledgeBaseIdsChange,
  } = useChatComposerResources(
    resolvedAgentId,
    activeThreadId,
    composerSession?.modelRef,
    composerSession?.reasoningMode,
    composerSession?.reasoningEffort,
    composerSession?.conversationMode,
    composerSession?.hitlPolicy,
    composerSession?.sessionMode,
    composerSession?.owned !== false,
  );

  const isEffectiveManagedChat = isManagedChat || Boolean(activeExternalEngine);
  const selectedModel = sharedSelection;
  const defaultModel = activeAgent?.default_model ?? null;
  const hasChatModel = Boolean(activeExternalEngine || availableModels.length);
  const modelsReady = Boolean(activeExternalEngine || sharedModelsReady);
  const { contextMaxTokens, contextUsedTokens } = useChatContextWindow(
    messages,
    contextUsage,
    selectedModel,
    availableModels,
    defaultModel,
    preferredModel || activeModelRef,
    activeAgent,
  );

  const sessionUsage = useMemo(() => {
    const acc: TokenUsage = {};
    for (const msg of messages) {
      const u = msg.usage;
      if (!u) continue;
      if (typeof u.input_tokens === "number") {
        acc.input_tokens = (acc.input_tokens || 0) + u.input_tokens;
      }
      if (typeof u.cache_read_tokens === "number") {
        acc.cache_read_tokens =
          (acc.cache_read_tokens || 0) + u.cache_read_tokens;
      }
      if (typeof u.output_tokens === "number") {
        acc.output_tokens = (acc.output_tokens || 0) + u.output_tokens;
      }
      if (typeof u.total_tokens === "number") {
        acc.total_tokens = (acc.total_tokens || 0) + u.total_tokens;
      }
      if (typeof u.decision_saved === "number") {
        acc.decision_saved = (acc.decision_saved || 0) + u.decision_saved;
      }
    }
    if (
      !acc.input_tokens &&
      !acc.output_tokens &&
      !acc.total_tokens &&
      !acc.decision_saved
    ) {
      return null;
    }
    return acc;
  }, [messages]);
  const decisionSaved =
    (sessionUsage?.decision_saved ?? 0) +
    (isStreaming ? runUsage?.decision_saved ?? 0 : 0);
  const sessionUsageLabel = formatRunUsage(sessionUsage, {
    input: t("chatUsage.input"),
    output: t("chatUsage.output"),
    total: t("chatUsage.total"),
    cacheHit: t("chatUsage.cacheHit"),
    decisionSaved: t("chatUsage.decisionSaved"),
  });

  const { resetNavForAgentSwitch, markInitialNavDone } = useChatNavigation({
    routeAgentId,
    threadId,
    resolvedAgentId,
    activeThreadId,
    sessions,
    sessionsLoading,
    prefillInputRef,
    loadHistory,
    clearMessages,
    ensureThreadInList,
    fetchSessions,
    refreshAgents,
    skipAutoNav: inFreeGroup || !isVisible,
    isVisible,
  });

  const publishTask = useChatPublishTask({
    enabled: !embedded,
    sourceKind: inFreeGroup ? "bot_group" : "chat_thread",
    sourceId: inFreeGroup ? activeGroup?.group_id ?? null : activeThreadId,
    activeAgentId: resolvedAgentId,
    createSession,
    onClearComposer: () => chatInputRef.current?.setPrefillText(""),
  });
  const teamBridge = useChatTeamBridge({
    enabled: !embedded && !inFreeGroup,
    activeAgentId: resolvedAgentId,
    activeAgentName: activeAgent?.name,
    activeThreadId,
    hasMessages: messages.length > 0,
    onFocusComposer: () => chatInputRef.current?.focusComposer(),
    hostRef: chatContentRef,
    onOpenTask: publishTask.openFromComposer,
    taskModalOpen: publishTask.modalOpen,
  });

  const tryCoordinate = useChatCoordination({
    enabled:
      publishTask.canPublish &&
      !inFreeGroup &&
      Boolean(freeGroups.chiefId) &&
      resolvedAgentId === freeGroups.chiefId,
    sourceId: activeThreadId,
    onAccepted: publishTask.rememberLinkedTask,
  });

  // Full projection — used by surfaces that render an *existing* agent chip
  // (the preview bar above the composer and historical message chips). They
  // must still find an expert that was running when the user picked it but
  // has since been stopped, otherwise the chip silently vanishes.
  const chatAgentOptions = useMemo(
    () => agents.map(projectChatAgentOption),
    [agents],
  );
  // Subset for the chat-side *pickers* (`@` button popover, `@` mention menu).
  // Only running experts — picking a stopped one would dispatch into an
  // unloaded harness and silently fail.
  // Bridge sessions: only peers on the same connection (local ask_agent
  // cannot reach them; peer ask_agent cannot reach local experts).
  const chatAgentOptionsPickable = useMemo(() => {
    let list = selectEnabledExperts(agents, null, { pinActive: false }).filter(
      (item) => !isTeamAgent(item),
    );
    if (activeAgent?.bridge && activeAgent.bridge_connection_id) {
      const cid = activeAgent.bridge_connection_id;
      list = list.filter(
        (item) => item.bridge && item.bridge_connection_id === cid,
      );
    } else {
      list = list.filter((item) => !item.bridge);
    }
    return list.map(projectChatAgentOption);
  }, [agents, activeAgent?.bridge, activeAgent?.bridge_connection_id]);
  const teamExpertOptions = useMemo(() => {
    if (!isTeamChat) return chatAgentOptionsPickable;
    const ids = new Set(activeAgent?.member_ids ?? []);
    const listed = chatAgentOptions.filter((item) => ids.has(item.agent_id));
    const seen = new Set(listed.map((item) => item.agent_id));
    const extras = (activeAgent?.members ?? [])
      .filter(
        (member) => ids.has(member.agent_id) && !seen.has(member.agent_id),
      )
      .map(teamMemberChatOption);
    return [...listed, ...extras];
  }, [
    isTeamChat,
    activeAgent?.member_ids,
    activeAgent?.members,
    chatAgentOptions,
    chatAgentOptionsPickable,
  ]);

  const composerLookups = useMemo(
    () => ({
      skills: chatSkills,
      connectors: chatConnectors,
      knowledgeBases: chatKnowledgeBases,
      agents: chatAgentOptions,
      models: availableModels,
    }),
    [
      chatSkills,
      chatConnectors,
      chatKnowledgeBases,
      chatAgentOptions,
      availableModels,
    ],
  );

  const { handleSend } = useChatSend({
    resolvedAgentId,
    activeThreadId,
    selectedModel,
    selectedConnectors,
    selectedKnowledgeBaseIds,
    reasoningMode,
    reasoningEffort,
    conversationMode,
    sessionMode,
    hitlPolicy,
    defaultModel,
    useWorkspaceModel: false,
    sendMessage,
    createSession,
    onAutoRecordingStarted: useCallback((recordingId: string) => {
      setBrowserRecording(true);
      setBrowserRecordingId(recordingId);
      setBrowserLastRecordingId(recordingId);
    }, []),
    t,
  });

  // --- Skill recording workflow ---
  const { interceptUserMessage } = useSkillRecordingWorkflow({
    agentId: resolvedAgentId,
    threadId: activeThreadId,
    browserRecording,
    browserRecordingId,
    setBrowserRecording,
    setBrowserRecordingId,
    setBrowserLastRecordingId,
  });

  const sharedTurnBusy = useCallback(
    (threadId?: string | null) => {
      const id = threadId || activeThreadId || "";
      if (!id) return false;
      const session =
        id === activeThreadId
          ? composerSession
          : sessions.find((item) => item.id === id);
      if (!session?.contributed) return false;
      return chatStore.sharedTurnBlocksSender(id, user?.id, true);
    },
    [activeThreadId, composerSession, sessions, user?.id],
  );

  useEffect(() => {
    return chatStore.onSharedTurnBusy((event) => {
      if (
        event.sessionId &&
        activeThreadId &&
        event.sessionId !== activeThreadId
      ) {
        return;
      }
      antMessage.warning(t("chat.sharedTurnBusy"));
    });
  }, [activeThreadId, t]);

  // Wrap handleSend: skill-recording keywords, then pending HITL routing.
  // An open ask pause must become respond-resume (not a new turn); any other
  // pending HITL must not start a turn that would cancel the interrupt.
  const wrappedHandleSend = useCallback(
    (
      text: string,
      attachments?: ChatAttachment[],
      overrides?: ChatSendOverrides,
    ) => {
      const targetThreadId = overrides?.threadId ?? activeThreadId ?? undefined;
      if (sharedTurnBusy(targetThreadId)) {
        antMessage.warning(t("chat.sharedTurnBusy"));
        return;
      }
      if (interceptUserMessage(text)) {
        // The workflow intercepted the message — don't send it to the agent
        return;
      }
      const ask =
        targetThreadId && targetThreadId === activeThreadId
          ? pendingAsk
          : targetThreadId
          ? findPendingAsk(chatStore.getSnapshot(targetThreadId).messages)
          : pendingAsk;
      if (ask) {
        const trimmed = text.trim();
        if (attachments && attachments.length > 0) {
          antMessage.warning(t("chat.ask.useCardForAttachments"));
          return;
        }
        if (!trimmed) return;
        resumeHitl(
          ask.actions.map(() => ({ type: "respond", message: trimmed })),
          targetThreadId,
        );
        return;
      }
      const blocked =
        targetThreadId && targetThreadId === activeThreadId
          ? hasPendingHitlPause
          : targetThreadId
          ? hasPendingHitl(chatStore.getSnapshot(targetThreadId).messages)
          : hasPendingHitlPause;
      if (blocked) {
        antMessage.warning(t("chat.hitl.finishPendingFirst"));
        return;
      }
      if (
        !overrides?.threadId &&
        tryCoordinate(text, Boolean(attachments?.length))
      )
        return;
      handleSend(text, attachments, overrides);
    },
    [
      interceptUserMessage,
      tryCoordinate,
      handleSend,
      pendingAsk,
      hasPendingHitlPause,
      activeThreadId,
      resumeHitl,
      sharedTurnBusy,
      t,
    ],
  );

  const flushQueuedItem = useCallback(
    (item: QueuedChatItem, ctx: ChatQueueFlushContext): boolean => {
      if (!ctx.threadId) {
        antMessage.error(t("chat.queue.flushFailed"));
        return false;
      }
      // Bypass skill-recording intercept — queued text must not be swallowed
      // after it has already left the queue. Target the queued thread/agent so
      // background streamEnd flushes do not send into the active session.
      const ok = handleSend(item.text, item.attachments, {
        composerContext: item.composerContext,
        modelRef: item.modelRef,
        selectedModel: item.composerContext?.model ?? item.modelRef ?? null,
        selectedConnectors: item.composerContext?.connectors,
        selectedKnowledgeBaseIds: item.composerContext?.knowledgeBaseIds,
        selectedTargetAgents: item.composerContext?.targetAgents,
        threadId: ctx.threadId,
        agentId: ctx.agentId || undefined,
      });
      if (!ok) {
        antMessage.error(t("chat.queue.flushFailed"));
      }
      return ok;
    },
    [handleSend, t],
  );

  const membersStillTalking =
    isTeamChat &&
    liveSpeakers.some(
      (id) => id.trim() && id !== (activeAgent?.agent_id ?? ""),
    );

  const shouldDeferQueueFlush = useCallback(
    (threadId: string) => {
      const snap = chatStore.getSnapshot(threadId);
      if (hasPendingHitl(snap.messages)) return true;
      if (!isTeamChat) return false;
      const hostId = activeAgent?.agent_id ?? "";
      return snap.liveSpeakers.some((id) => id.trim() && id !== hostId);
    },
    [activeAgent?.agent_id, isTeamChat],
  );

  const {
    items: queuedItems,
    enqueue: enqueueQueued,
    remove: removeQueued,
    reclaim: reclaimQueued,
    clear: clearQueued,
  } = useChatMessageQueue({
    agentId: resolvedAgentId,
    threadId: activeThreadId,
    isStreaming: isStreaming || membersStillTalking,
    onFlush: flushQueuedItem,
    shouldDeferFlush: shouldDeferQueueFlush,
  });

  // While streaming, Enter/Send parks a local chip; ↑ Steer on the chip row
  // commits sendSteerWhileBusy. The click always acts: the
  // server routes delivery=auto (busy → steer queue, idle → new turn); a
  // dead socket degrades to the normal send path — never a silent no-op.
  const enqueueUnlessSharedBusy = useCallback<typeof enqueueQueued>(
    (input) => {
      if (sharedTurnBusy(activeThreadId)) {
        antMessage.warning(t("chat.sharedTurnBusy"));
        return "empty";
      }
      return enqueueQueued(input);
    },
    [activeThreadId, enqueueQueued, sharedTurnBusy, t],
  );

  const handleSteerQueued = useCallback(
    (id: string) => {
      const key = activeThreadId || "";
      const item = queuedItems.find((q) => q.id === id);
      if (!item || !key) return;
      if (sharedTurnBusy(key)) {
        antMessage.warning(t("chat.sharedTurnBusy"));
        return;
      }
      const turnId = activeTurnId || chatStore.getActiveTurnId(key) || "";
      const result = chatStore.sendSteerWhileBusy(key, item.text, {
        expectedTurnId: turnId || undefined,
        attachments: item.attachments,
      });
      if (result === "empty") return;
      removeQueued(id);
      if (result === "no_socket") {
        wrappedHandleSend(item.text, item.attachments);
      }
    },
    [
      activeThreadId,
      activeTurnId,
      queuedItems,
      removeQueued,
      sharedTurnBusy,
      t,
      wrappedHandleSend,
    ],
  );

  const handleWithdrawSteer = useCallback(
    (messageId: string) => {
      const key = activeThreadId || "";
      if (!key) return;
      const result = chatStore.withdrawCommittedSteer(key, messageId);
      if (result === "pending_ack") {
        antMessage.info(t("chat.steer.withdrawPending"));
      }
    },
    [activeThreadId, t],
  );

  // Committed steers live in the transcript (optimistic row settled by
  // server frames) — the chip panel holds only uncommitted local drafts
  // (the queue row settles on commit).
  const displayQueuedItems = queuedItems;

  const {
    handleNewChat: startNewChat,
    handleNewChatWithAgent,
    handleSelectSession,
    navigateToAgent,
    handleDeleteSession,
  } = useChatSessionActions({
    resolvedAgentId,
    activeThreadId,
    sessions,
    isMobile,
    setActiveAgent,
    setSidebarOpen,
    setSelectedModel,
    setHasBrowserTool,
    deleteSession,
    clearMessages,
    resetNavForAgentSwitch,
    markInitialNavDone,
  });

  const handleNewChat = useCallback(() => {
    clearQueued();
    startNewChat();
  }, [clearQueued, startNewChat]);

  useEffect(() => {
    return chatStore.onSlashAction((ev) => {
      if (ev.action === "switch_agent" && ev.agent_id) {
        navigateToAgent(ev.agent_id);
      }
      if (
        ev.action === "set_conversation_mode" &&
        (ev.mode === "ask" || ev.mode === "plan" || ev.mode === "craft")
      ) {
        handleConversationModeChange(ev.mode);
      }
    });
  }, [navigateToAgent, handleConversationModeChange]);

  const handlePromptClick = useCallback(
    (text: string, options?: { prefill?: boolean }) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      if (options?.prefill || promptNeedsUserInput(text)) {
        prefillInputRef.current = trimmed;
        chatInputRef.current?.setPrefillText(trimmed);
        return;
      }
      wrappedHandleSend(trimmed);
    },
    [wrappedHandleSend],
  );

  const handleAcpPermissionSelect = useCallback(
    (permissionMessage: string) => {
      wrappedHandleSend(permissionMessage);
    },
    [wrappedHandleSend],
  );

  const handleHitlDecision = useCallback(
    (
      decisions: Array<{ type: string; message?: string }>,
      policy?: HitlSessionPolicy,
      pendingId?: string,
    ) => {
      if (policy) {
        const next =
          policy.mode === "allow_tools"
            ? mergeAllowTools(hitlPolicy, policy.tools ?? [])
            : policy;
        const pending = findAutoResumableApproval(next, messages);
        if (pending && activeThreadId) {
          autoResumedApprovalRef.current = `${activeThreadId}:${pending.messageId}`;
        }
        handleHitlPolicyChange(next, { persist: false });
        resumeHitl(
          decisions,
          activeThreadId ?? undefined,
          undefined,
          next,
          pendingId ?? pending?.pendingId,
        );
        return;
      }
      resumeHitl(
        decisions,
        activeThreadId ?? undefined,
        undefined,
        undefined,
        pendingId,
      );
    },
    [resumeHitl, activeThreadId, handleHitlPolicyChange, hitlPolicy, messages],
  );

  const handleComposerHitlPolicyChange = useCallback(
    (policy: HitlSessionPolicy) => {
      const pending = findAutoResumableApproval(policy, messages);
      handleHitlPolicyChange(policy, { persist: !pending });
      if (!pending) return;
      if (activeThreadId) {
        autoResumedApprovalRef.current = `${activeThreadId}:${pending.messageId}`;
      }
      resumeHitl(
        pending.actions.map(() => ({ type: "approve" })),
        activeThreadId ?? undefined,
        undefined,
        policy,
        pending.pendingId,
      );
    },
    [handleHitlPolicyChange, messages, resumeHitl, activeThreadId],
  );

  useEffect(() => {
    if (isStreaming || !activeThreadId) return;
    const sessionPolicy = parseHitlSessionPolicy(composerSession?.hitlPolicy);
    const threadId = activeThreadId;
    // A pause can be projected twice. Wait until the latest card is the one
    // we resume, instead of approving an id the next frame already expired.
    const timer = window.setTimeout(() => {
      const pending = findAutoResumableApproval(
        sessionPolicy,
        chatStore.getSnapshot(threadId).messages,
      );
      if (!pending?.pendingId) {
        autoResumedApprovalRef.current = null;
        return;
      }
      const resumeKey = `${threadId}:${pending.messageId}`;
      if (autoResumedApprovalRef.current === resumeKey) return;
      autoResumedApprovalRef.current = resumeKey;
      resumeHitl(
        pending.actions.map(() => ({ type: "approve" })),
        threadId,
        undefined,
        sessionPolicy,
        pending.pendingId,
      );
    }, 50);
    return () => window.clearTimeout(timer);
  }, [
    composerSession?.hitlPolicy,
    messages,
    activeThreadId,
    resumeHitl,
    isStreaming,
  ]);

  /** Close an ask pause without answering: ``respond`` is the only decision
   *  the agent allows for ``ask_user_question``, so tell it to wrap up. */
  const handleAskDismiss = useCallback(
    (actions: unknown[]) => {
      resumeHitl(
        actions.map(() => ({
          type: "respond",
          message: t("chat.ask.dismissMessage"),
        })),
        activeThreadId ?? undefined,
        true,
      );
    },
    [resumeHitl, activeThreadId, t],
  );

  useEffect(() => {
    let cancelled = false;
    browserApi
      .recordReplayStatus()
      .then((status) => {
        if (cancelled) return;
        setBrowserRecording(Boolean(status.active));
        setBrowserRecordingId(status.active?.recordingId ?? null);
        if (status.latestRecordingId) {
          setBrowserLastRecordingId(status.latestRecordingId);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // Regenerate: re-send the last user message before this assistant message
  const handleRegenerate = useCallback(
    (messageId: string) => {
      if (hasPendingHitlPause) {
        antMessage.warning(t("chat.hitl.finishPendingFirst"));
        return;
      }
      const idx = messages.findIndex((m) => m.id === messageId);
      if (idx < 0) return;
      // Find the user message that preceded this assistant response
      let userMsg: (typeof messages)[0] | undefined;
      for (let i = idx - 1; i >= 0; i--) {
        if (messages[i].role === "user") {
          userMsg = messages[i];
          break;
        }
      }
      if (!userMsg) return;
      wrappedHandleSend(userMsg.content, userMsg.attachments);
    },
    [messages, wrappedHandleSend, hasPendingHitlPause, t],
  );

  const handleDisableStreamUsage = useCallback(async () => {
    let lastUserModel: string | null = null;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === "user") {
        lastUserModel = messages[i].composerContext?.model ?? null;
        break;
      }
    }
    const providerId = providerIdForTurn(availableModels, [
      lastUserModel,
      selectedModel,
      activeAgent?.default_model,
      preferredModel,
      activeModelRef,
    ]);
    if (providerId == null) {
      antMessage.error(t("chat.disableStreamUsageFailed"));
      return false;
    }
    try {
      await providerApi.disableStreamUsage(providerId);
      antMessage.success(t("chat.disableStreamUsageSuccess"));
      return true;
    } catch {
      antMessage.error(t("chat.disableStreamUsageFailed"));
      return false;
    }
  }, [
    availableModels,
    selectedModel,
    activeAgent?.default_model,
    preferredModel,
    activeModelRef,
    messages,
    t,
  ]);

  // Edit user message: truncate history from that message onwards, replace
  // its content, and re-send — mirrors Claude / ChatGPT "edit message" behaviour.
  const handleEditUserMessage = useCallback(
    (messageId: string, newText: string) => {
      if (!activeThreadId) return;
      if (hasPendingHitlPause) {
        antMessage.warning(t("chat.hitl.finishPendingFirst"));
        return;
      }
      editAndResend(messageId, newText, "", resolvedAgentId ?? "");
    },
    [activeThreadId, editAndResend, resolvedAgentId, hasPendingHitlPause, t],
  );

  const [forking, setForking] = useState(false);
  const forkDisabled = forking || isStreaming || hasPendingHitlPause;
  const forkDisabledHint =
    !forking && (isStreaming || hasPendingHitlPause)
      ? t("chat.forkDisabledWhileBusy")
      : undefined;
  const hasAssistantReply = useMemo(
    () =>
      messages.some(
        (message) =>
          message.role === "assistant" &&
          !message.toolData &&
          Boolean(
            (message.content && message.content.trim()) ||
              (message.attachments && message.attachments.length > 0),
          ),
      ),
    [messages],
  );
  const sessionForkDisabled = forkDisabled || !hasAssistantReply;
  const sessionForkDisabledHint = !hasAssistantReply
    ? t("chat.forkNoAssistant")
    : forkDisabledHint;

  const [forkBannerTick, setForkBannerTick] = useState(0);

  const navigateToForkedThread = useCallback(
    async (
      agent: string,
      created: { thread_id: string; copied_messages: number },
      sourceThreadId?: string | null,
      sourceTitle?: string | null,
    ) => {
      if (sourceThreadId) {
        saveForkLineage({
          forkedThreadId: created.thread_id,
          sourceThreadId,
          sourceTitle: (sourceTitle || "").trim() || t("chatWelcome.newChat"),
          agentId: agent,
          copiedMessages: created.copied_messages,
          createdAt: Date.now(),
        });
      }
      await ensureThreadInList(created.thread_id);
      navigate(`/chat/${agent}/${created.thread_id}`);
      antMessage.success(
        created.copied_messages > 0
          ? t("chat.forkSuccess")
          : t("chat.forkSuccessEmpty"),
      );
    },
    [ensureThreadInList, navigate, t],
  );

  const handleForkAssistantMessage = useCallback(
    async (messageId: string) => {
      const agent = resolvedAgentId;
      if (!agent || !activeThreadId || forkDisabled) return;
      const idx = messages.findIndex((message) => message.id === messageId);
      if (idx < 0) return;
      const assistantMsg = messages[idx];
      if (assistantMsg.role !== "assistant" || assistantMsg.toolData) return;
      const turnsFromEnd = assistantTurnsFromEnd(messages, messageId);
      if (turnsFromEnd < 1) return;
      const matchedName = sessions
        .find((s) => s.id === activeThreadId || s.threadId === activeThreadId)
        ?.name?.trim();
      const sourceTitle =
        matchedName && matchedName !== "New Chat" ? matchedName : null;
      setForking(true);
      try {
        const created = await octopThreadsApi.fork(agent, activeThreadId, {
          message_id: messageId,
          content: assistantMsg.content,
          assistant_turns_from_end: turnsFromEnd,
        });
        await navigateToForkedThread(
          agent,
          created,
          activeThreadId,
          sourceTitle,
        );
      } catch (error) {
        antMessage.error(apiErrorMessage(error, t("chat.forkFailed"), t));
      } finally {
        setForking(false);
      }
    },
    [
      activeThreadId,
      forkDisabled,
      messages,
      navigateToForkedThread,
      resolvedAgentId,
      sessions,
      t,
    ],
  );

  const handleForkSession = useCallback(
    async (threadId: string, agentId?: string | null) => {
      const agent = agentId || resolvedAgentId;
      if (!agent || !threadId || forking) return;
      if (threadId === activeThreadId && (isStreaming || hasPendingHitlPause)) {
        antMessage.warning(t("chat.forkDisabledWhileBusy"));
        return;
      }
      if (threadId === activeThreadId && !hasAssistantReply) {
        antMessage.warning(t("chat.forkNoAssistant"));
        return;
      }
      const matchedName = sessions
        .find((s) => s.threadId === threadId || s.id === threadId)
        ?.name?.trim();
      const sourceTitle =
        matchedName && matchedName !== "New Chat" ? matchedName : null;
      setForking(true);
      try {
        const created = await octopThreadsApi.fork(agent, threadId, {
          assistant_turns_from_end: 1,
        });
        await navigateToForkedThread(agent, created, threadId, sourceTitle);
      } catch (error) {
        antMessage.error(apiErrorMessage(error, t("chat.forkFailed"), t));
      } finally {
        setForking(false);
      }
    },
    [
      activeThreadId,
      forking,
      hasAssistantReply,
      hasPendingHitlPause,
      isStreaming,
      navigateToForkedThread,
      resolvedAgentId,
      sessions,
      t,
    ],
  );

  const hasMessages = messages.length > 0;
  // On hard refresh / deep-link into a thread, messages start empty. Showing
  // Welcome until history returns looks like a full page flash. Keep the list
  // shell while that thread is still hydrating.
  const awaitingThreadHistory = Boolean(
    activeThreadId &&
      !hasMessages &&
      !historyError &&
      (historyLoading || !historyHydrated),
  );
  const showWelcome = !hasMessages && !awaitingThreadHistory;

  useEffect(() => {
    if (showWelcome || !agentChatReady || noAgents) {
      setTurnRailVisible(false);
    }
  }, [showWelcome, agentChatReady, noAgents]);

  const activeSession = useMemo(() => {
    if (!activeThreadId) return null;
    const existing = sessions.find((s) => s.id === activeThreadId);
    if (showWelcome && (!existing || existing.name === "New Chat")) return null;
    return (
      existing ?? {
        id: activeThreadId,
        name: "New Chat",
        threadId: activeThreadId,
        updatedAt: null,
        channelType: "dashboard",
        isActive: true,
        hasActivity: true,
        pinned: false,
      }
    );
  }, [activeThreadId, sessions, showWelcome]);

  const activeSessionTitle = useMemo(() => {
    if (!activeSession) return null;
    const name = activeSession.name?.trim();
    if (!name || name === "New Chat") return t("chatWelcome.newChat");
    return name;
  }, [activeSession, t]);

  const freeGroupAgentKey = useMemo(
    () =>
      agents
        .map((a) => `${a.agent_id}:${a.state ?? ""}`)
        .sort()
        .join(","),
    [agents],
  );
  const prevFreeGroupAgentKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (embedded) return;
    if (prevFreeGroupAgentKeyRef.current === null) {
      prevFreeGroupAgentKeyRef.current = freeGroupAgentKey;
      return;
    }
    if (prevFreeGroupAgentKeyRef.current !== freeGroupAgentKey) {
      prevFreeGroupAgentKeyRef.current = freeGroupAgentKey;
      void refreshFreeGroups();
    }
  }, [embedded, freeGroupAgentKey, refreshFreeGroups]);

  const openGroupDialog = useCallback(
    (dialog: { mode: "create" } | { mode: "edit"; group: BotGroup }) => {
      void refreshFreeGroups();
      setGroupDialog(dialog);
    },
    [refreshFreeGroups],
  );

  const toggleMobileHistory = () => {
    if (isMinimalLayout)
      window.dispatchEvent(new Event(OPEN_NAV_RECORDS_EVENT));
    else setSidebarOpen(!sidebarOpen);
  };

  const chatSidebarPanel = (
    <ChatSidebarPanel
      workspaceDirectory
      pinnedGroupIds={freeGroups.pinnedGroupIds}
      personalAssistantId={freeGroups.chiefId || undefined}
      isMobile={isMobile}
      sidebarOpen={sidebarOpen}
      sidebarWidth={sidebarWidth}
      isSidebarResizing={isSidebarResizing}
      sidebarElRef={sidebarElRef}
      agents={sidebarAgents}
      historyAgents={agents}
      unreadyExperts={unreadyExperts}
      sessions={sessions}
      activeThreadId={inFreeGroup ? null : activeThreadId}
      resolvedAgentId={resolvedAgentId}
      sessionsHasMore={sessionsHasMore}
      sessionsLoadingMore={sessionsLoadingMore}
      onLoadMoreSessions={handleLoadMoreSessions}
      onFetchAllSessions={handleFetchAllSessions}
      onSelectSession={(sessionId, agentId) => {
        setActiveAgent(agentId);
        if (agentId && (agentId !== resolvedAgentId || inFreeGroup)) {
          void octopThreadsApi.rebind(agentId, sessionId).catch(() => {});
          navigate(`/chat/${agentId}/${sessionId}`);
          if (isMobile) setSidebarOpen(false);
          return;
        }
        handleSelectSession(sessionId);
      }}
      onAgentSelect={navigateToAgent}
      onNewChatWithAgent={(agentId) => {
        clearQueued();
        handleNewChatWithAgent(agentId);
      }}
      onDeleteSession={handleDeleteSession}
      onRenameSession={renameSession}
      onPinSession={pinSession}
      onForkSession={handleForkSession}
      onShareSession={shareLinks ? openShare : undefined}
      forkDisabled={sessionForkDisabled}
      forkDisabledHint={sessionForkDisabledHint}
      onSidebarOpenChange={setSidebarOpen}
      onSidebarResizeStart={handleSidebarResizeStart}
      layoutRail={!isMinimalLayout}
      navEmbedded={isMinimalLayout}
      freeGroups={freeGroups.groups}
      freeGroupBots={freeGroups.bots}
      freeGroupsLoading={freeGroups.loading}
      activeGroupId={inFreeGroup ? groupId ?? null : null}
      onSelectGroup={(id) => {
        navigate("/chat/groups/" + encodeURIComponent(id));
        if (isMobile) setSidebarOpen(false);
      }}
      onCreateGroup={() => {
        openGroupDialog({ mode: "create" });
        if (isMobile) setSidebarOpen(false);
      }}
      onEditGroup={(group) => openGroupDialog({ mode: "edit", group })}
      onDeleteGroup={async (group) => {
        await freeGroups.removeGroup(group.group_id);
        try {
          const groupPath =
            "/chat/groups/" + encodeURIComponent(group.group_id);
          if (
            window.sessionStorage.getItem("octop.lastChatPath") === groupPath
          ) {
            window.sessionStorage.removeItem("octop.lastChatPath");
          }
        } catch {
          // Ignore storage access errors.
        }
        if (groupId === group.group_id) navigate("/chat", { replace: true });
      }}
    />
  );

  const sidePanelToggle = !sharedExpertViewer ? (
    <ChatSidePanelToggle
      open={dockOpen}
      disabled={!agentChatReady}
      disabledHint={t("workspace.requiresRunning")}
      onToggle={toggleSidePanel}
    />
  ) : null;

  return (
    <ChatFilePreviewProvider
      openFilePreview={openFileAt}
      openGitChange={(path) => openGitTab(path)}
      openTurnDiff={openTurnDiffTab}
      openKnowledgeCitation={openKnowledgeCitation}
      threadId={activeThreadId}
    >
      <ChatToolDockProvider
        dockOpen={dockOpen}
        openTabs={openTabs}
        activeTabId={activeTabId}
        openToolUiPanel={openToolUiTab}
        closeToolUiPanel={closeToolUiPanel}
        focusToolUiPanel={focusToolUiTab}
      >
        {!embedded && chatHistoryRail
          ? createPortal(chatSidebarPanel, chatHistoryRail)
          : null}
        <div
          data-oteam-workspace={embedded ? undefined : "conversations"}
          className={cx(
            styles.chatPage,
            !inFreeGroup && dockIsResizing && styles.panelResizeActive,
            !inFreeGroup &&
              dockOpen &&
              dockMode === "bottom" &&
              styles.chatPageWithBottomDock,
            !inFreeGroup &&
              dockOpen &&
              dockMode === "right" &&
              !isMobile &&
              styles.chatPageWithRightDock,
          )}
        >
          {/* Main chat area */}
          <div
            className={cx(
              styles.chatMain,
              !inFreeGroup && turnRailVisible && styles.chatMainWithTurnRail,
            )}
          >
            {inFreeGroup ? (
              <>
                <header className={teamBridgeStyles.freeGroupHeader}>
                  <div className={teamBridgeStyles.freeGroupHeaderLeft}>
                    {isMobile ? (
                      <button
                        type="button"
                        className={styles.menuBtn}
                        onClick={toggleMobileHistory}
                        title={t("nav.chatHistory") || "会话列表"}
                      >
                        <PanelLeftOpen size={18} strokeWidth={1.8} />
                      </button>
                    ) : null}
                    {activeGroup ? (
                      <>
                        <GroupCharacter
                          members={activeGroup.member_ids.flatMap((id) =>
                            freeGroups.bots.filter((b) => b.agent_id === id),
                          )}
                          size={30}
                        />
                        <div className={teamBridgeStyles.freeGroupHeaderMeta}>
                          <h1 className={teamBridgeStyles.freeGroupHeaderTitle}>
                            {activeGroup.name}
                          </h1>
                          <span className={teamBridgeStyles.freeGroupHeaderSub}>
                            {t("octopBot.memberCount", {
                              count: activeGroup.member_ids.length,
                            })}
                          </span>
                        </div>
                      </>
                    ) : (
                      <div className={teamBridgeStyles.freeGroupHeaderMeta}>
                        <h1 className={teamBridgeStyles.freeGroupHeaderTitle}>
                          {t("chat.navScopeGroups", "群聊")}
                        </h1>
                      </div>
                    )}
                  </div>
                  {activeGroup ? (
                    <div className={teamBridgeStyles.freeGroupHeaderActions}>
                      {publishTask.headerButton}
                      <Button
                        type="text"
                        icon={<Settings2 size={17} />}
                        aria-label={t("octopBot.groupSettings", "群聊设置")}
                        onClick={() =>
                          openGroupDialog({ mode: "edit", group: activeGroup })
                        }
                      />
                    </div>
                  ) : null}
                </header>
                <div className={teamBridgeStyles.freeGroupRoomWrap}>
                  {publishTask.cards}
                  {activeGroup ? (
                    <GroupRoom
                      key={activeGroup.group_id}
                      group={activeGroup}
                      bots={freeGroups.bots}
                      onOpenSettings={() =>
                        openGroupDialog({ mode: "edit", group: activeGroup })
                      }
                      onMember={(id) =>
                        navigate("/chat/" + encodeURIComponent(id))
                      }
                    />
                  ) : !freeGroups.loaded || freeGroups.loading ? (
                    <div
                      style={{
                        flex: 1,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <Spin />
                    </div>
                  ) : (
                    <div
                      style={{
                        flex: 1,
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 12,
                      }}
                    >
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description="未找到该 AI 群聊或已被删除"
                      />
                      <Button onClick={() => navigate("/chat")}>
                        返回对话
                      </Button>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <>
                {/* Mobile toolbar — session list + optional title + agent profile */}
                {isMobile && !embedded && (
                  <div className={styles.mobileToolbar}>
                    <button
                      className={styles.menuBtn}
                      onClick={toggleMobileHistory}
                      title={t("nav.chatHistory") || "会话列表"}
                    >
                      <PanelLeftOpen size={18} strokeWidth={1.8} />
                    </button>
                    {activeSessionTitle && (
                      <div
                        className={styles.mobileTitle}
                        title={activeSessionTitle}
                      >
                        <span className={styles.mobileTitleText}>
                          {activeSessionTitle}
                        </span>
                        <SessionShareMark
                          contributed={activeSession?.contributed}
                          owned={activeSession?.owned}
                        />
                        <TeamChatBadge show={isTeamChat} />
                        <RemoteExpertHint agent={activeAgent} />
                      </div>
                    )}
                    {shareLinks &&
                    activeSession &&
                    activeSession.owned !== false &&
                    resolvedAgentId ? (
                      <button
                        type="button"
                        className={styles.menuBtn}
                        onClick={() =>
                          openShare(activeSession.threadId, resolvedAgentId)
                        }
                        title={t("chat.publicShare.action", "分享链接")}
                        aria-label={t("chat.publicShare.action", "分享链接")}
                      >
                        <Link2 size={18} strokeWidth={1.8} />
                      </button>
                    ) : null}
                    {resolvedAgentId && !sharedExpertViewer && (
                      <div className={styles.mobileToolbarRight}>
                        <button
                          className={styles.menuBtn}
                          onClick={() => setAgentProfileOpen(true)}
                          title={profileOpenLabel}
                          aria-label={profileOpenLabel}
                        >
                          <ProfileIcon size={18} strokeWidth={1.8} />
                        </button>
                        <button
                          className={styles.menuBtn}
                          onClick={toggleWorkspacePanel}
                          disabled={!agentChatReady}
                          title={
                            agentChatReady
                              ? t("chat.openWorkspace", "工作区")
                              : t("workspace.requiresRunning")
                          }
                          aria-label={t("chat.openWorkspace", "工作区")}
                        >
                          <FolderOpen size={18} strokeWidth={1.8} />
                        </button>
                        <button
                          className={styles.menuBtn}
                          onClick={() => void handleToggleBrowserPanel()}
                          title={t("chat.openBrowser")}
                          aria-label={t("chat.openBrowser")}
                        >
                          <Globe size={18} strokeWidth={1.8} />
                        </button>
                        {!sharedExpertViewer && panelFilePaths.length > 0 && (
                          <button
                            className={styles.menuBtn}
                            onClick={() => openFileList()}
                            title={t("chat.modifiedFiles", {
                              count: panelFilePaths.length,
                              defaultValue: "已修改文件（{{count}}）",
                            })}
                            aria-label={t("chat.modifiedFiles", {
                              count: panelFilePaths.length,
                              defaultValue: "已修改文件（{{count}}）",
                            })}
                          >
                            <FilePen size={18} strokeWidth={1.8} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {!isMobile &&
                  (activeSession && activeSessionTitle ? (
                    <ChatTitleBar
                      session={activeSession}
                      title={activeSessionTitle}
                      peer={embedded ? undefined : activeAgent?.name}
                      onRename={renameSession}
                      onPin={pinSession}
                      onFork={handleForkSession}
                      onDelete={handleDeleteSession}
                      onShare={
                        !shareLinks || activeSession.owned === false
                          ? undefined
                          : () =>
                              openShare(activeSession.threadId, resolvedAgentId)
                      }
                      onContribute={
                        activeAgent?.is_shared && activeSession.owned !== false
                          ? (contributed) => {
                              if (!resolvedAgentId) return;
                              void saveSessionShared(
                                resolvedAgentId,
                                activeSession.id,
                                contributed,
                                () => undefined,
                                t("chat.shareFailed"),
                              );
                            }
                          : undefined
                      }
                      forkDisabled={sessionForkDisabled}
                      forkDisabledHint={sessionForkDisabledHint}
                      isTeam={isTeamChat}
                      agent={activeAgent}
                      extraActions={
                        hasMessages ? teamBridge.titleBarAction : null
                      }
                      sideSlot={sidePanelToggle}
                    />
                  ) : (
                    <div className={styles.chatTitleBarEmpty}>
                      {!embedded && activeAgent && (
                        <ConversationHeading
                          title={t("chat.workspace.new", "新建消息")}
                          peer={activeAgent.name}
                          isTeam={isTeamChat}
                        />
                      )}
                      {sidePanelToggle}
                    </div>
                  ))}

                {(() => {
                  void forkBannerTick;
                  const lineage = activeThreadId
                    ? getForkLineage(activeThreadId)
                    : null;
                  if (!lineage || lineage.dismissed) return null;
                  return (
                    <div
                      role="status"
                      className={styles.forkLineageBanner}
                      data-testid="fork-lineage-banner"
                    >
                      <div className={styles.forkLineageInfo}>
                        <span
                          className={styles.forkLineageIcon}
                          aria-hidden="true"
                        >
                          <GitFork size={13} />
                        </span>
                        <span>
                          当前为分叉新对话（源自「{lineage.sourceTitle}」
                          {lineage.copiedMessages === 0 ? " · 空白起点" : ""}
                          ，原对话记录已完整保留）
                        </span>
                      </div>
                      <div className={styles.forkLineageActions}>
                        <button
                          type="button"
                          className={styles.forkReturnBtn}
                          onClick={() =>
                            navigate(
                              `/chat/${lineage.agentId}/${lineage.sourceThreadId}`,
                            )
                          }
                        >
                          <ArrowLeft size={13} />
                          <span>返回原对话</span>
                        </button>
                        <button
                          type="button"
                          aria-label="关闭分叉提示"
                          className={styles.forkDismissBtn}
                          onClick={() => {
                            dismissForkLineage(lineage.forkedThreadId);
                            setForkBannerTick((n) => n + 1);
                          }}
                        >
                          <X size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })()}

                {memoryMaintVisible && memoryMaint && (
                  <MemoryMaintenanceBanner
                    status={memoryMaint}
                    blocking={memoryMaintBlocking}
                    connectionLost={memoryMaintConnectionLost}
                  />
                )}

                {historyMigration.visible && historyMigration.status && (
                  <HistoryMigrationBanner
                    status={historyMigration.status}
                    starting={historyMigration.starting}
                    startFailed={historyMigration.startFailed}
                    onStart={() => void historyMigration.start()}
                  />
                )}

                {historyError && (
                  <Alert
                    type="error"
                    showIcon
                    message={t("chat.historyLoadFailed")}
                    action={
                      <Button
                        size="small"
                        loading={
                          historyLoading ||
                          historyRefreshing ||
                          historyLoadingMore
                        }
                        onClick={() => void retryHistory()}
                      >
                        {t("chat.historyRetry")}
                      </Button>
                    }
                  />
                )}
                {teamBridge.selectionBanner}
                {publishTask.cards}
                <div
                  ref={chatContentRef}
                  style={
                    teamBridge.active ? { position: "relative" } : undefined
                  }
                  onMouseUp={
                    teamBridge.active
                      ? teamBridge.handleTextSelection
                      : undefined
                  }
                  onKeyUp={
                    teamBridge.active
                      ? teamBridge.handleTextSelection
                      : undefined
                  }
                  onScrollCapture={
                    teamBridge.active
                      ? teamBridge.dismissSelectionPopover
                      : undefined
                  }
                  className={styles.chatContent}
                >
                  {(!agentChatReady || noAgents) &&
                  !(activeThreadId && hasMessages) ? (
                    <AgentNotReadyScreen
                      agent={activeAgent}
                      noAgents={noAgents}
                      loading={agentsLoading}
                      canConfigureModels={canConfigureModels}
                    />
                  ) : showWelcome &&
                    !isEffectiveManagedChat &&
                    modelsReady &&
                    !hasChatModel ? (
                    <ModelConfigEmpty canConfigure={canConfigureModels} />
                  ) : showWelcome ? (
                    <WelcomeScreen
                      agentName={activeAgent?.name ?? null}
                      welcomeSuffix={welcomeSuffix}
                      quickCards={expertQuickCards}
                      onPromptClick={handlePromptClick}
                      hideMascot={isStreaming || liveSpeakers.length > 0}
                      isTeam={isTeamChat}
                    />
                  ) : (
                    <QuoteMessageContext.Provider value={null}>
                      <ChatAgentProfileProvider
                        canOpen={
                          Boolean(resolvedAgentId) && !sharedExpertViewer
                        }
                        onOpen={(agentId) => {
                          setProfileAgentId(
                            agentId && agentId !== resolvedAgentId
                              ? agentId
                              : null,
                          );
                          setAgentProfileOpen(true);
                        }}
                        isTeam={isTeamChat}
                      >
                        <ChatMessageActionsContext.Provider
                          value={
                            teamBridge.active
                              ? {
                                  renderMessageActions:
                                    teamBridge.renderMessageActions,
                                }
                              : null
                          }
                        >
                          <MessageList
                            messages={messages}
                            agentId={resolvedAgentId}
                            composerLookups={composerLookups}
                            loading={awaitingThreadHistory}
                            historyHasMore={historyHasMore}
                            historyLoadingMore={historyLoadingMore}
                            historyRefreshing={historyRefreshing}
                            onLoadMoreHistory={loadMoreHistory}
                            onRefreshHistory={refreshHistory}
                            isStreaming={isStreaming}
                            liveSpeakers={liveSpeakers}
                            thinkingStartedAt={thinkingStartedAt}
                            sessionKey={activeThreadId ?? undefined}
                            onRegenerate={handleRegenerate}
                            onDisableStreamUsage={handleDisableStreamUsage}
                            onEditUserMessage={handleEditUserMessage}
                            onWithdrawSteer={handleWithdrawSteer}
                            onForkAssistantMessage={handleForkAssistantMessage}
                            forkDisabled={forkDisabled}
                            forkDisabledHint={forkDisabledHint}
                            onAcpPermissionSelect={handleAcpPermissionSelect}
                            onHitlDecision={handleHitlDecision}
                            onTurnRailVisibilityChange={setTurnRailVisible}
                            onOpenBrowser={
                              hasBrowserTool ? openBrowserTab : undefined
                            }
                            onEditFile={
                              sharedExpertViewer ? undefined : openFileList
                            }
                          />
                        </ChatMessageActionsContext.Provider>
                      </ChatAgentProfileProvider>
                    </QuoteMessageContext.Provider>
                  )}
                  {teamBridge.selectionFloatingBar}
                </div>

                {!isMobile &&
                  !dockOpen &&
                  !agentProfileOpen &&
                  !trajectoryDrawerOpen && (
                    <div className={styles.chatFloatActions}>
                      {/* PWA install first when available — same column as browser / experts. */}
                      <PwaInstallPrompt appearance="chatFloat" />
                      {resolvedAgentId && !sharedExpertViewer && (
                        <>
                          <Tooltip
                            title={profileOpenLabel}
                            mouseEnterDelay={0.35}
                            placement="left"
                          >
                            <span className={styles.chatFloatBtnWrap}>
                              <button
                                type="button"
                                className={styles.agentProfileBtn}
                                onClick={() => setAgentProfileOpen(true)}
                                aria-label={profileOpenLabel}
                              >
                                <ProfileIcon size={20} strokeWidth={2.1} />
                              </button>
                            </span>
                          </Tooltip>
                          <Tooltip
                            title={
                              agentChatReady
                                ? t("chat.openWorkspace", "工作区")
                                : t("workspace.requiresRunning")
                            }
                            mouseEnterDelay={0.35}
                            placement="left"
                          >
                            <span
                              className={cx(
                                styles.chatFloatBtnWrap,
                                styles.chatFloatHideNarrow,
                              )}
                            >
                              <button
                                type="button"
                                className={styles.chatFloatBtn}
                                disabled={!agentChatReady}
                                onClick={toggleWorkspacePanel}
                                aria-label={t("chat.openWorkspace", "工作区")}
                              >
                                <FolderOpen size={20} strokeWidth={2.1} />
                              </button>
                            </span>
                          </Tooltip>
                        </>
                      )}
                      {!sharedExpertViewer && panelFilePaths.length > 0 && (
                        <Tooltip
                          title={t("chat.modifiedFiles", {
                            count: panelFilePaths.length,
                            defaultValue: "已修改文件（{{count}}）",
                          })}
                          mouseEnterDelay={0.35}
                          placement="left"
                        >
                          <span
                            className={cx(
                              styles.chatFloatBtnWrap,
                              styles.chatFloatHideNarrow,
                            )}
                          >
                            <button
                              type="button"
                              className={styles.chatFloatBtn}
                              onClick={() => openFileList()}
                              aria-label={t("chat.modifiedFiles", {
                                count: panelFilePaths.length,
                                defaultValue: "已修改文件（{{count}}）",
                              })}
                            >
                              <FilePen size={20} strokeWidth={2.1} />
                            </button>
                            {panelFilePaths.length > 1 && (
                              <span className={styles.chatFloatBadge}>
                                {panelFilePaths.length > 99
                                  ? "99+"
                                  : panelFilePaths.length}
                              </span>
                            )}
                          </span>
                        </Tooltip>
                      )}
                      {canTerminal && (
                        <Tooltip
                          title={t("chat.openTerminal", "打开终端")}
                          mouseEnterDelay={0.35}
                          placement="left"
                        >
                          <span
                            className={cx(
                              styles.chatFloatBtnWrap,
                              styles.chatFloatHideNarrow,
                            )}
                          >
                            <button
                              type="button"
                              className={styles.terminalFloatBtn}
                              onClick={toggleTerminalPanel}
                              aria-label={t("chat.openTerminal", "打开终端")}
                            >
                              <Terminal size={20} strokeWidth={2.1} />
                            </button>
                          </span>
                        </Tooltip>
                      )}
                      {trajectoryEnabled && (
                        <Tooltip
                          title={
                            !agentChatReady
                              ? t("workspace.requiresRunning")
                              : !activeThreadId
                              ? t(
                                  "chat.trajectorySelectSession",
                                  "Select a session to view trajectory",
                                )
                              : t("chat.openTrajectory", "运行轨迹")
                          }
                          mouseEnterDelay={0.35}
                          placement="left"
                        >
                          <span className={styles.chatFloatBtnWrap}>
                            <button
                              type="button"
                              className={styles.chatFloatBtn}
                              disabled={!activeThreadId || !agentChatReady}
                              onClick={() => setTrajectoryDrawerOpen(true)}
                              aria-label={t("chat.openTrajectory", "运行轨迹")}
                            >
                              <Activity size={20} strokeWidth={2.1} />
                            </button>
                          </span>
                        </Tooltip>
                      )}
                      <Tooltip
                        title={
                          browserSessionId
                            ? t("browserWorkspace.browserStatusActive", {
                                owner:
                                  browserControlOwner === "agent"
                                    ? t("browserWorkspace.agentControl")
                                    : t("browserWorkspace.userTakeover"),
                              })
                            : t("browserWorkspace.browserStatusIdle")
                        }
                        mouseEnterDelay={0.35}
                        placement="left"
                      >
                        <span className={styles.chatFloatBtnWrap}>
                          <button
                            type="button"
                            className={cx(
                              styles.browserStatusBtn,
                              browserSessionId && styles.browserStatusActive,
                              browserSessionId &&
                                (browserSessionState === "awaiting_user_auth" ||
                                  browserSessionState === "authenticating") &&
                                styles.browserStatusAuth,
                              browserSessionId &&
                                browserControlOwner === "user" &&
                                styles.browserStatusTakeover,
                            )}
                            onClick={() => void handleToggleBrowserPanel()}
                            aria-label={t("chat.openBrowser")}
                          >
                            <Globe size={20} strokeWidth={2.1} />
                            {browserSessionId && (
                              <span
                                className={cx(
                                  styles.browserStatusDot,
                                  styles[
                                    `browserStatus_${browserControlOwner}`
                                  ],
                                )}
                              />
                            )}
                          </button>
                        </span>
                      </Tooltip>
                    </div>
                  )}

                <ChatComposerChrome sessionUsageLabel={sessionUsageLabel} />
                {pendingAsk ? (
                  <div className={styles.askQuestionDock}>
                    <div className={styles.askQuestionDockInner}>
                      <AskQuestionCard
                        key={pendingAsk.messageId}
                        questions={pendingAsk.questions}
                        status="pending"
                        docked
                        onSubmit={(answer) =>
                          handleHitlDecision(
                            pendingAsk.actions.map(() => ({
                              type: "respond",
                              message: answer,
                            })),
                          )
                        }
                        onDismiss={() => handleAskDismiss(pendingAsk.actions)}
                      />
                    </div>
                  </div>
                ) : null}
                {conversationMode === "plan" && pendingPlanPath ? (
                  <div className={styles.askQuestionDock}>
                    <div className={styles.askQuestionDockInner}>
                      <PlanReadyCard
                        path={pendingPlanPath}
                        onExecute={() => {
                          const path = pendingPlanPath;
                          if (activeThreadId) {
                            chatStore.setPendingPlanPath(activeThreadId, null);
                          }
                          handleConversationModeChange("craft", {
                            persist: false,
                          });
                          wrappedHandleSend(
                            t("chat.conversationMode.executeUtterance", {
                              path,
                            }),
                            undefined,
                            { conversationMode: "craft" },
                          );
                        }}
                        onKeepEditing={() =>
                          chatInputRef.current?.focusComposer()
                        }
                      />
                    </div>
                  </div>
                ) : null}
                {!showWelcome &&
                !isEffectiveManagedChat &&
                modelsReady &&
                !hasChatModel ? (
                  <div className={styles.modelConfigDock}>
                    <div className={styles.modelConfigDockInner}>
                      <Alert
                        type="info"
                        showIcon
                        message={t("modelConfig.promptTitle")}
                        description={
                          canConfigureModels
                            ? t("modelConfig.promptMessage")
                            : t("modelConfig.promptMessageNoPermission")
                        }
                        action={
                          canConfigureModels ? (
                            <Button
                              type="primary"
                              size="small"
                              onClick={() => navigate("/admin/models")}
                            >
                              {t("modelConfig.configureButton")}
                            </Button>
                          ) : null
                        }
                      />
                    </div>
                  </div>
                ) : !embedded &&
                  !agentChatReady &&
                  activeAgent &&
                  hasMessages ? (
                  <AgentNotReadyScreen agent={activeAgent} compact />
                ) : null}
                <ChatInput
                  ref={chatInputRef}
                  leading={
                    activeAgent?.bridge && resolvedAgentId ? (
                      <LocalExecutionBar
                        agentId={resolvedAgentId}
                        threadId={activeThreadId}
                      />
                    ) : null
                  }
                  onSend={wrappedHandleSend}
                  onSideChat={embedded?.openSide}
                  onPublishTask={publishTask.openFromComposer}
                  onQueue={enqueueUnlessSharedBusy}
                  queuedItems={displayQueuedItems}
                  onRemoveQueued={removeQueued}
                  onReclaimQueued={reclaimQueued}
                  onSteerQueued={handleSteerQueued}
                  onCancel={cancelStream}
                  onNewChat={handleNewChat}
                  isStreaming={isStreaming}
                  holdSend={membersStillTalking}
                  isTeam={isTeamChat}
                  disabled={
                    !agentChatReady ||
                    noAgents ||
                    memoryMaintBlocking ||
                    (!isEffectiveManagedChat && (!modelsReady || !hasChatModel))
                  }
                  initialText={prefillInputRef.current}
                  onComposerCleared={() => {
                    prefillInputRef.current = "";
                  }}
                  availableModels={availableModels}
                  selectedModel={selectedModel}
                  onModelChange={setSelectedModel}
                  workspaceModel={
                    activeExternalEngine
                      ? {
                          name: activeExternalEngine.label,
                          title: `${t(
                            "models.externalAgents.title",
                            "外部智能体",
                          )} · ${activeExternalEngine.label}`,
                          onOpen: () =>
                            navigate("/admin/models?presetTab=local"),
                        }
                      : undefined
                  }
                  reasoningMode={reasoningMode}
                  reasoningEffort={reasoningEffort}
                  onReasoningChange={handleReasoningChange}
                  conversationMode={conversationMode}
                  onConversationModeChange={handleConversationModeChange}
                  sessionModes={sessionModes}
                  sessionMode={sessionMode}
                  onSessionModeChange={handleSessionModeChange}
                  hitlPolicy={hitlPolicy}
                  onHitlPolicyChange={
                    hitlEnabled || isEffectiveManagedChat
                      ? handleComposerHitlPolicyChange
                      : undefined
                  }
                  lockThreadSettings={composerSession?.owned === false}
                  availableConnectors={isTeamChat ? undefined : chatConnectors}
                  selectedConnectors={isTeamChat ? [] : selectedConnectors}
                  onConnectorsChange={
                    isTeamChat ? undefined : handleConnectorsChange
                  }
                  availableKnowledgeBases={
                    isTeamChat ? undefined : chatKnowledgeBases
                  }
                  selectedKnowledgeBaseIds={
                    isTeamChat ? [] : selectedKnowledgeBaseIds
                  }
                  onKnowledgeBaseIdsChange={
                    isTeamChat ? undefined : handleKnowledgeBaseIdsChange
                  }
                  availableSkills={isTeamChat ? undefined : chatSkills}
                  availableAgents={chatAgentOptions}
                  availableExperts={
                    isTeamChat ? teamExpertOptions : chatAgentOptionsPickable
                  }
                  availableSubagents={isTeamChat ? undefined : chatSubagents}
                  agentId={resolvedAgentId}
                  threadId={activeThreadId}
                  managed={isEffectiveManagedChat}
                  defaultModel={defaultModel}
                  contextUsedTokens={contextUsedTokens}
                  contextMaxTokens={contextMaxTokens}
                  decisionSaved={decisionSaved}
                />
              </>
            )}
          </div>

          {!inFreeGroup ? (
            <ChatDockPanels
              isMobile={isMobile}
              dockOpen={dockOpen}
              dockMode={dockMode}
              isResizing={dockIsResizing}
              panelSizes={dockPanelSizes}
              agentId={resolvedAgentId ?? ""}
              filePaths={sharedExpertViewer ? [] : panelFilePaths}
              agentNameById={dockAgentNameById}
              openTabs={openTabs}
              activeTabId={activeTabId}
              onSelectTab={setDockActiveTab}
              onCloseTab={closeDockTab}
              onOpenFile={openFileAt}
              onOpenGitHistory={openGitHistoryTab}
              browserEnvironment={browserEnvironment}
              bridgeConnectionId={bridgeConnectionId}
              threadId={activeThreadId}
              isStreamingTurn={isStreaming}
              onModeChange={handleDockModeChange}
              onClose={handleDockClose}
              onResizeStart={dockHandleResizeStart}
              addTab={dockAddTab}
            />
          ) : null}

          {!inFreeGroup && !sharedExpertViewer && (
            <AgentProfileDrawer
              open={agentProfileOpen}
              agent={profileAgent}
              isMobile={isMobile}
              onClose={() => {
                setAgentProfileOpen(false);
                setProfileAgentId(null);
              }}
            />
          )}
          {!inFreeGroup && trajectoryEnabled && (
            <TrajectoryDrawer
              agentId={resolvedAgentId ?? ""}
              threadId={activeThreadId}
              open={trajectoryDrawerOpen}
              onClose={() => setTrajectoryDrawerOpen(false)}
            />
          )}
          {shareTarget ? (
            <ShareConversationDialog
              open
              agentId={shareTarget.agentId}
              threadId={shareTarget.threadId}
              onClose={() => setShareTarget(null)}
            />
          ) : null}
          {groupDialog ? (
            <GroupForm
              bots={freeGroups.bots}
              chiefId={freeGroups.chiefId || freeGroups.bots[0]?.agent_id || ""}
              group={
                groupDialog.mode === "edit" ? groupDialog.group : undefined
              }
              onClose={() => setGroupDialog(null)}
              onSaved={(saved) => {
                freeGroups.upsertGroup(saved);
                setGroupDialog(null);
                navigate("/chat/groups/" + encodeURIComponent(saved.group_id));
              }}
            />
          ) : null}
          {publishTask.overlays}
          {teamBridge.tourDock}
        </div>
      </ChatToolDockProvider>
    </ChatFilePreviewProvider>
  );
}
