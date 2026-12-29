import {
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
} from "react";
import { bindPrivateChatBrowser } from "../../utils/browserProfile";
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
  FolderOpen,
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
import { Button, Empty, Spin } from "antd";
import ChatLoadAlert from "./components/ChatLoadAlert";
import cx from "classnames";
import { message as antMessage } from "@/utils/antdMessage";
import { useBrowserOpeners } from "./hooks/useBrowserOpeners";
import PlanReadyCard from "./components/PlanReadyCard";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useHitlEnabled } from "../../hooks/useHitlEnabled";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { navAllowed, userCan } from "../../utils/permissions";
import { useChat } from "./hooks/useChat";
import { useSessions, fetchAndSyncSessionArtifacts } from "./hooks/useSessions";
import * as chatStore from "./hooks/chatStore";
import { assistantTurnsFromEnd } from "./utils/chatMessages";
import { useChatSidebarState } from "./hooks/useChatSidebarState";
import { useChatDockPanel } from "./hooks/useChatDockPanel";
import { useParallelChat } from "./hooks/useParallelChat";
import { useChatSend, type ChatSendOverrides } from "./hooks/useChatSend";
import {
  useChatMessageQueue,
  type ChatQueueFlushContext,
  type QueuedChatItem,
} from "./hooks/useChatMessageQueue";
import {
  isSingleConversation,
  waitingForChatAgent,
} from "./utils/singleConversation";
import PersonalThreadEntry from "./components/PersonalThreadEntry";
import { useChatNavigation } from "./hooks/useChatNavigation";
import { useChatSessionActions } from "./hooks/useChatSessionActions";

import { useChatComposerResources } from "./hooks/useChatComposerResources";
import type { HitlSessionPolicy } from "./utils/hitlSessionPolicy";
import {
  mergeAllowTools,
  parseHitlSessionPolicy,
} from "./utils/hitlSessionPolicy";
import { contextControls } from "./hooks/contextCompaction";
import { useChatContextWindow } from "./hooks/useChatContextWindow";
import { providerIdForTurn } from "../../utils/disableProviderStreamUsage";
import { providerApi } from "../../api/modules/provider";
import { useBrowserToolDetection } from "./hooks/useBrowserToolDetection";
import { useSkillRecordingWorkflow } from "./hooks/useSkillRecordingWorkflow";
import { listDockFilePathsForTree } from "./utils/dockFilePath";
import { EMPTY_CHAT_SESSION_KEY, isFileToolName } from "./constants";
import { browserApi } from "../../api/modules/browser";
import { octopThreadsApi } from "../../api/modules/octopThreads";
import type { TokenUsage } from "../../api/types";
import type { ChatAttachment } from "./hooks/useChat";
import MessageList from "./components/MessageList";
import ChatInput, { type ChatInputHandle } from "./components/ChatInput";
import WelcomeScreen from "./components/WelcomeScreen";
import { ModelConfigDock } from "./components/ModelConfigDock";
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
import { useEgoBrowser } from "../../hooks/useEgoBrowser";
import { useBrowserSessionState } from "../../hooks/useBrowserSessionState";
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
import { projectDeliveries } from "./utils/receiptProjection";
import { searchAssistant } from "./utils/assistantSearch";
import { ChiefFrame } from "./components/ChiefFrame";
import {
  MiraBubbleHoverActions,
  MiraInlineSearch,
  MiraLeftHeaderBar,
} from "./components/MiraChromeControls";
import { ChatDirectoryRail } from "./components/ChatDirectoryRail";
import ChatTitleBar, {
  useConversationTitle,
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
import { useChatTeamBridge } from "./hooks/useChatTeamBridge";
import { useChatPublishTask } from "./hooks/useChatPublishTask";
import { appendCreateTaskQuickCard } from "./utils/appendCreateTaskQuickCard";
import { latestAnchorMessageId } from "./components/taskMessageAnchors";
import teamBridgeStyles from "./components/ChatTeamBridge.module.less";
import styles from "./index.module.less";

export default function ChatPage(props: ChatPageProps = {}) {
  const { isVisible = true, routeParams } = props;
  const { t } = useTranslation();
  const navigate = useChatNavigate();
  const location = useLocation();
  const urlParams = useParams<ChatRouteParams>();
  const { agentId: routeAgentId, threadId, groupId } = routeParams ?? urlParams;
  const embedded = useEmbeddedChat();
  const boundThread = embedded?.onBoundThreadMissing ? threadId : undefined;
  usePluginToolUis({
    enabled: !boundThread,
    agentId: routeAgentId ?? null,
    threadId: threadId ?? null,
  });
  const isMobile = useIsMobile();
  const user = useCurrentUser();
  const { layoutMode } = useLayoutMode();
  const isMinimalLayout = layoutMode === "minimal";
  const canTerminal = userCan(user, "terminal");
  const inFreeGroup = !embedded && Boolean(groupId);
  const {
    activeAgentId,
    agents,
    setActiveAgent,
    refresh: refreshAgents,
    loading: agentsLoading,
  } = useAgent();
  const freeGroups = useChatFreeGroups(
    !embedded,
    refreshAgents,
    agents,
    agentsLoading,
  );
  const { refresh: refreshFreeGroups } = freeGroups;
  const personalAssistantId =
    freeGroups.chiefId || agents.find((agent) => agent.is_main)?.agent_id;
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
  const prefillInputRef = useRef("");
  const chatInputRef = useRef<ChatInputHandle | null>(null);

  useEffect(() => {
    if (embedded || !isVisible) return;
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
  }, [embedded, isVisible, location.state, location.pathname, navigate]);

  const activeThreadId = threadId || null;

  const resolvedAgentId = routeAgentId || activeAgentId;
  const activeAgent = useMemo(
    () => agents.find((a) => a.agent_id === resolvedAgentId) ?? null,
    [agents, resolvedAgentId],
  );
  const activeBot = useMemo(
    () => freeGroups.bots.find((bot) => bot.agent_id === resolvedAgentId),
    [freeGroups.bots, resolvedAgentId],
  );
  // Cloud/bridge shadows already live elsewhere — no local public share URL.
  const shareLinks =
    publicShareAvailable() && !isRemoteShadowAgent(activeAgent ?? {});
  const agentChatReady = isAgentChatReady(activeAgent?.state, activeAgent);
  const trajectoryEnabled =
    activeAgent !== null && activeAgent.config?.enable_trajectory !== false;
  const sharedExpertViewer = isSharedExpertViewer(activeAgent ?? {}, user);
  const isTeamChat = isTeamAgent(activeAgent);
  const personalChat =
    !inFreeGroup &&
    !sharedExpertViewer &&
    !!resolvedAgentId &&
    (embedded
      ? !!embedded.isChief && !boundThread
      : isSingleConversation(activeAgent, personalAssistantId));
  const resolvingAgent = waitingForChatAgent(
    activeAgent,
    agentsLoading,
    personalAssistantId,
    !embedded && !freeGroups.loaded,
  );
  const resolvingThread = !activeThreadId && (personalChat || resolvingAgent);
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

  const historyMigration = useHistoryMigration(
    resolvedAgentId,
    !resolvingThread && agentChatReady && !noAgents && !sharedExpertViewer,
  );

  const skillAgentId = chatSkillCatalogAgentId(
    resolvedAgentId,
    agentChatReady && !resolvingThread,
    agentsLoading,
  );
  const { skills: chatSkills } = useSkills(skillAgentId);
  const chatSubagents = useChatSubagents(skillAgentId);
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
  } = useSessions(
    resolvedAgentId ?? null,
    isVisible,
    boundThread,
    resolvingThread,
  );

  const handleLoadMoreSessions = useCallback(() => {
    void loadMoreSessions(activeThreadId ?? undefined);
  }, [loadMoreSessions, activeThreadId]);

  const handleFetchAllSessions = useCallback(() => {
    void fetchAllSessions(activeThreadId ?? undefined);
  }, [fetchAllSessions, activeThreadId]);

  useEffect(() => {
    if (embedded?.onThreadChange) return;
    if (isVisible && routeAgentId && routeAgentId !== activeAgentId) {
      setActiveAgent(routeAgentId);
    }
  }, [
    isVisible,
    routeAgentId,
    activeAgentId,
    setActiveAgent,
    embedded?.onThreadChange,
  ]);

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
    if (!isVisible) return;
    return chatStore.onStreamEvent((event) => {
      if (event.kind === "streamResume" && event.sessionId === activeThreadId) {
        antMessage.info(t("chat.streamResumed"));
      }
    });
  }, [activeThreadId, isVisible, t]);

  // The stream-end session list includes artifacts. Refresh mid-turn for file tools.
  useEffect(() => {
    if (!isVisible) return;
    return chatStore.onToolEvent((event) => {
      if (event.kind !== "toolDone") return;
      const key = activeThreadId || "__empty__";
      if (event.sessionId !== key || !resolvedAgentId || key === "__empty__") {
        return;
      }
      if (!isFileToolName(event.toolName)) return;
      void fetchAndSyncSessionArtifacts(resolvedAgentId, key);
    });
  }, [activeThreadId, resolvedAgentId, isVisible]);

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
    compaction,
    pendingPlanPath,
    liveSpeakers,
    lastTurn,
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
    environment: browserEnvironment,
    refresh: refreshBrowserSession,
  } = useBrowserSessionState(
    threadId,
    hasBrowserTool,
    activeAgent?.bridge ? activeAgent.bridge_connection_id : null,
  );

  refreshBrowserRef.current = refreshBrowserSession;

  const {
    dockOpen: dockRequested,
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
    openEgoTab,
    openTerminalTab,
    openGitTab,
    openGitHistoryTab,
    openTurnDiffTab,
    toggleBrowserPanel,
    toggleWorkspacePanel,
    toggleSidePanel,
    openExpertTab,
    openToolUiTab,
    focusToolUiTab,
    closeTab: closeDockTab,
    setActiveTab: setDockActiveTab,
  } = useChatDockPanel(isMobile, resolvedAgentId);

  const membersStillTalking =
    isTeamChat &&
    liveSpeakers.some(
      (id) => id.trim() && id !== (activeAgent?.agent_id ?? ""),
    );

  const ego = useEgoBrowser(
    !inFreeGroup &&
      !sharedExpertViewer &&
      !activeAgent?.bridge &&
      userCan(user, "browser")
      ? resolvedAgentId
      : null,
    activeThreadId,
    isVisible,
    openEgoTab,
    isStreaming || membersStillTalking,
  );
  const bridgeConnectionId =
    activeAgent?.bridge && activeAgent.bridge_connection_id
      ? activeAgent.bridge_connection_id
      : null;
  const { handleToggleBrowserPanel, handleOpenBrowserTab, enginePicker } =
    useBrowserOpeners({
      browserSessionId,
      bridgeConnectionId,
      isMobile,
      resolvedAgentId,
      ego,
      toggleBrowserPanel,
      openBrowserTab,
      openEgoTab,
    });
  const dockAddTab = useMemo((): ChatDockAddTabHandlers => {
    const handlers: ChatDockAddTabHandlers = {
      onOpenBrowser: handleOpenBrowserTab,
      onOpenEgo: ego.available ? openEgoTab : undefined,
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
    ego.available,
    openEgoTab,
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
    if (boundThread) return;
    setPluginUiDockHandlers({
      openSidePanel: openToolUiTab,
      closeSidePanel: closeToolUiPanel,
    });
    return () => setPluginUiDockHandlers({});
  }, [boundThread, openToolUiTab, closeToolUiPanel]);

  const composerSession = useMemo(
    () => sessions.find((session) => session.id === activeThreadId) ?? null,
    [sessions, activeThreadId],
  );

  const privateContact =
    isVisible &&
    !embedded &&
    personalChat &&
    navAllowed(user, "chat") &&
    (!activeThreadId ||
      (composerSession?.channelType === "dashboard" &&
        !composerSession.assignment &&
        !composerSession.contributed &&
        composerSession.owned !== false))
      ? resolvedAgentId
      : null;
  const privateAssistant =
    privateContact === personalAssistantId ? privateContact : null;
  useLayoutEffect(() => {
    if (!privateContact) return;
    return bindPrivateChatBrowser(privateContact, activeThreadId);
  }, [privateContact, activeThreadId, location.pathname]);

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
    selectedModel,
    setSelectedModel,
    selectedConnectors,
    selectedKnowledgeBaseIds,
    chatConnectors,
    chatKnowledgeBases,
    availableModels,
    refreshModels,
    modelsReady: sharedModelsReady,
    retrySources,
    activeModelRef,
    activeExternalEngine,
    preferredModel,
    setPreferredModel,
    reasoningMode,
    reasoningEffort,
    handleReasoningChange,
    conversationMode,
    handleConversationModeChange,
    smartAvailable,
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
    Boolean(privateAssistant),
    isVisible,
    resolvingThread,
  );

  const hitlEnabled = useHitlEnabled(resolvedAgentId);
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
  const isEffectiveManagedChat = isManagedChat || Boolean(activeExternalEngine);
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

  const { resetNavForAgentSwitch, markInitialNavDone } = useChatNavigation({
    routeAgentId,
    unreadCount: activeAgent?.unread_count,
    agentStarting:
      !inFreeGroup && !activeAgent?.bridge && activeAgent?.state === "starting",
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
    personalAssistant: personalChat,
    skipAutoNav: inFreeGroup || resolvingAgent,
    isVisible,
  });

  const publishTask = useChatPublishTask({
    enabled: !embedded && isVisible,
    personalAssistantId: privateAssistant,
    directView:
      personalChat &&
      !embedded &&
      composerSession?.channelType === "dashboard" &&
      !composerSession.contributed &&
      composerSession.owned !== false
        ? resolvedAgentId === personalAssistantId
          ? "chief"
          : {
              name: activeAgent?.name ?? "",
              assignment: composerSession.assignment,
              chiefId: personalAssistantId,
            }
        : undefined,
    sourceKind: inFreeGroup ? "bot_group" : "chat_thread",
    sourceId: inFreeGroup ? activeGroup?.group_id ?? null : activeThreadId,
    latestMessageId: latestAnchorMessageId(messages),
    activeAgentId: resolvedAgentId,
    createSession,
    onClearComposer: () => chatInputRef.current?.setPrefillText(""),
  });
  const expertBoard = publishTask.expertBoard;
  const chiefChat = Boolean(privateAssistant || (personalChat && !embedded));
  const dockOpen = !inFreeGroup && dockRequested && !publishTask.detailOpen;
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

  const { hasInlineTasks, tryCoordinate } = publishTask;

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
    acceptPending: !embedded && isVisible && !inFreeGroup && !resolvingThread,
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
        return false;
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
          return false;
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
        return false;
      }
      if (!overrides?.threadId) {
        const handoff = tryCoordinate(text, Boolean(attachments?.length));
        if (handoff) return handoff;
      }
      return handleSend(text, attachments, overrides);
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
        botBrowser: item.botBrowser,
        ...item.restrictions,
      });
      if (!ok) {
        antMessage.error(t("chat.queue.flushFailed"));
      }
      return ok === true;
    },
    [handleSend, t],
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
  } = useChatMessageQueue({
    conversationMode,
    sessionMode,
    agentId: resolvedAgentId,
    threadId: activeThreadId,
    isStreaming: isStreaming || membersStillTalking,
    onFlush: flushQueuedItem,
    shouldDeferFlush: shouldDeferQueueFlush,
  });

  const holdParallel = isTeamChat || membersStillTalking || browserRecordingId;
  const parallel = useParallelChat({
    composer: chatInputRef,
    enabled: publishTask.isPrivateTaskChat && !holdParallel,
    privateChat: Boolean(privateContact),
    userId: user?.id,
    agentId: resolvedAgentId,
    threadId: activeThreadId,
    messages,
    pending: hasPendingHitlPause,
    readOnly: [conversationMode, sessionMode].some(
      (mode) => mode === "ask" || mode === "plan",
    ),
    sharedTurnBusy,
    tryCoordinate,
    enqueue: enqueueQueued,
    refresh: expertBoard?.refresh ?? publishTask.handoff.refreshLinks,
  });

  const handleSteerQueued = useCallback(
    (id: string) => {
      const key = activeThreadId || "";
      const item = queuedItems.find((q) => q.id === id);
      if (!item || !key || item.restrictions) return;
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
    handleNewChat,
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

  useLayoutEffect(() => {
    if (!isVisible || inFreeGroup || resolvingThread) return;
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
    }, activeThreadId ?? EMPTY_CHAT_SESSION_KEY);
  }, [
    activeThreadId,
    isVisible,
    inFreeGroup,
    resolvingThread,
    navigateToAgent,
    handleConversationModeChange,
  ]);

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
  const showWelcome = !hasMessages && !hasInlineTasks && !awaitingThreadHistory;

  const { quickCards: rawExpertQuickCards, welcomeSuffix } =
    useExpertChatWelcome(
      !resolvingThread && !hasMessages && !hasInlineTasks ? activeAgent : null,
    );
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
  useEffect(() => {
    if (showWelcome || !agentChatReady || noAgents) {
      setTurnRailVisible(false);
    }
  }, [showWelcome, agentChatReady, noAgents]);

  const { activeSession, activeSessionTitle } = useConversationTitle(
    activeThreadId,
    composerSession,
    showWelcome,
    personalChat ? activeAgent?.name ?? "" : null,
    publishTask.assignmentTitle,
    publishTask.expertOrigin,
  );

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
    <ChatDirectoryRail
      ownerId={user?.id}
      messages={messages}
      assignment={composerSession?.assignment}
      linkedTasks={publishTask.inlineResults.linkedTasks}
      workspaceDirectory
      pinnedGroupIds={freeGroups.pinnedGroupIds}
      personalAssistantId={personalAssistantId}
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
      onNewChatWithAgent={handleNewChatWithAgent}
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
      removeGroup={freeGroups.removeGroup}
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

  const [miraSearchOpen, setMiraSearchOpen] = useState(false);
  const [miraSearchQuery, setMiraSearchQuery] = useState("");
  useEffect(() => {
    setMiraSearchOpen(false);
    setMiraSearchQuery("");
  }, [activeThreadId, resolvedAgentId]);

  const miraTasks = useMemo(
    () =>
      expertBoard?.items ??
      (publishTask.inlineResults.linkedTasks ?? []).filter(
        (item) =>
          item.agent_id === privateAssistant &&
          item.source_id === activeThreadId &&
          item.source_kind === "chat_thread",
      ),
    [
      expertBoard?.items,
      publishTask.inlineResults.linkedTasks,
      privateAssistant,
      activeThreadId,
    ],
  );

  const searchText = chiefChat && miraSearchOpen ? miraSearchQuery.trim() : "";
  const presented = useMemo(
    () =>
      chiefChat ? projectDeliveries(parallel.messages, miraTasks) : messages,
    [chiefChat, messages, miraTasks, parallel.messages],
  );
  const searchView = useMemo(
    () => searchAssistant(presented, miraTasks, searchText),
    [presented, miraTasks, searchText],
  );

  const teamBridgeRenderRef = useRef(teamBridge.renderMessageActions);
  teamBridgeRenderRef.current = teamBridge.renderMessageActions;
  const teamBridgeActive = teamBridge.active;

  const messageActionsContextValue = useMemo(() => {
    if (chiefChat) {
      return {
        renderMessageActions: (
          meta: import("./ChatRouteContext").EmbeddedMessageSlotMeta,
        ) => (
          <MiraBubbleHoverActions
            meta={meta}
            getTasks={() => searchView.tasks}
            onQuote={(q) => chatInputRef.current?.insertQuote(q)}
            onOpenDetail={publishTask.handoff.openDetail}
            extra={
              teamBridgeActive ? teamBridgeRenderRef.current(meta) : undefined
            }
          />
        ),
      };
    }
    if (teamBridgeActive) {
      return {
        renderMessageActions: (
          meta: import("./ChatRouteContext").EmbeddedMessageSlotMeta,
        ) => teamBridgeRenderRef.current(meta),
      };
    }
    return null;
  }, [
    chiefChat,
    teamBridgeActive,
    searchView.tasks,
    publishTask.handoff.openDetail,
  ]);

  const miraRailLaunchers = useMemo(
    () => ({
      dockOpen,
      onOpenWorkspace:
        !sharedExpertViewer && agentChatReady
          ? toggleWorkspacePanel
          : undefined,
      onOpenBrowser: () => void handleToggleBrowserPanel(),
      onOpenTerminal: canTerminal ? openTerminalTab : undefined,
      onOpenFiles: !sharedExpertViewer ? () => openFileList() : undefined,
      onOpenGit: () => openGitTab(),
      modifiedCount: sharedExpertViewer ? 0 : panelFilePaths.length,
      onRefreshAll: () => {
        refreshHistory();
        void (expertBoard?.refresh ?? publishTask.handoff.refreshLinks)();
      },
    }),
    [
      dockOpen,
      sharedExpertViewer,
      agentChatReady,
      toggleWorkspacePanel,
      handleToggleBrowserPanel,
      canTerminal,
      openTerminalTab,
      openFileList,
      openGitTab,
      panelFilePaths.length,
      refreshHistory,
      expertBoard?.refresh,
      publishTask.handoff.refreshLinks,
    ],
  );

  const showUtilityRail = !embedded && !inFreeGroup && !isMobile && chiefChat;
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
        openExpertTab={openExpertTab}
        expertTasks={publishTask.inlineResults.linkedTasks}
        openToolUiPanel={openToolUiTab}
        closeToolUiPanel={closeToolUiPanel}
        focusToolUiPanel={focusToolUiTab}
      >
        {isVisible && enginePicker}
        {!embedded && chatSidebarPanel}
        <div
          data-oteam-workspace={embedded ? undefined : "conversations"}
          data-expert-task={publishTask.expertDetailOpen || undefined}
          className={cx(
            styles.chatPage,
            !inFreeGroup && dockIsResizing && styles.panelResizeActive,
            dockOpen && dockMode === "bottom" && styles.chatPageWithBottomDock,
            dockOpen &&
              dockMode === "right" &&
              !isMobile &&
              styles.chatPageWithRightDock,
          )}
        >
          {!dockOpen && !expertBoard && publishTask.taskBoard}
          <ChiefFrame
            choice={parallel.choice}
            chief={privateAssistant}
            messages={messages}
            expertBoard={expertBoard}
            compactChat={chiefChat}
            bots={freeGroups.bots}
            threadId={activeThreadId}
            items={publishTask.inlineResults.linkedTasks}
            dockOpen={dockOpen}
            onCloseDock={handleDockClose}
            onDelegateFollowUp={chiefChat ? wrappedHandleSend : undefined}
            railLaunchers={miraRailLaunchers}
            showUtilityRail={showUtilityRail}
            dockSlot={
              !inFreeGroup ? (
                <ChatDockPanels
                  ego={isVisible ? ego : undefined}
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
              ) : null
            }
            {...publishTask.handoff}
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
                  {activeGroup ? (
                    <GroupRoom
                      key={activeGroup.group_id}
                      group={activeGroup}
                      bots={freeGroups.bots}
                      guide={publishTask.cards}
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
            ) : resolvingThread ? (
              isVisible && (
                <PersonalThreadEntry
                  agentId={personalChat ? resolvedAgentId : null}
                  agentName={activeAgent?.name}
                />
              )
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
                  !embedded?.onThreadChange &&
                  (activeSession && activeSessionTitle ? (
                    <ChatTitleBar
                      chiefChat={chiefChat}
                      expertChat={chiefChat && !privateAssistant}
                      chiefBot={chiefChat ? activeBot : undefined}
                      session={activeSession}
                      title={activeSessionTitle}
                      singleConversation={personalChat}
                      peer={
                        embedded || personalChat ? undefined : activeAgent?.name
                      }
                      onOpenTrajectory={
                        trajectoryEnabled && activeThreadId && agentChatReady
                          ? () => setTrajectoryDrawerOpen(true)
                          : undefined
                      }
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
                        chiefChat ? (
                          <MiraLeftHeaderBar
                            tasks={miraTasks}
                            showTaskQueue={!showUtilityRail}
                            searchOpen={miraSearchOpen}
                            onToggleSearch={() =>
                              setMiraSearchOpen((open) => !open)
                            }
                            profileLabel={profileOpenLabel}
                            onOpenProfile={() => setAgentProfileOpen(true)}
                            onOpenDetail={publishTask.handoff.openDetail}
                            teamBridgeAction={
                              hasMessages ? teamBridge.titleBarAction : null
                            }
                          />
                        ) : hasMessages ? (
                          teamBridge.titleBarAction
                        ) : null
                      }
                      sideSlot={chiefChat ? null : sidePanelToggle}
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
                {chiefChat && (
                  <MiraInlineSearch
                    open={miraSearchOpen}
                    query={miraSearchQuery}
                    matchCount={searchView.count}
                    onChange={setMiraSearchQuery}
                    onClose={() => {
                      setMiraSearchQuery("");
                      setMiraSearchOpen(false);
                    }}
                  />
                )}
                {expertBoard?.inbox}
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
                  <ChatLoadAlert
                    message={t("chat.historyLoadFailed")}
                    loading={
                      historyLoading || historyRefreshing || historyLoadingMore
                    }
                    onRetry={retryHistory}
                  />
                )}
                {retrySources && (
                  <ChatLoadAlert
                    message={t("chat.modelLoadFailed")}
                    onRetry={retrySources}
                  />
                )}
                {teamBridge.selectionBanner}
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
                  !(activeThreadId && (hasMessages || hasInlineTasks)) ? (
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
                    <>
                      <WelcomeScreen
                        agent={activeAgent}
                        bot={activeBot}
                        welcomeSuffix={welcomeSuffix}
                        quickCards={expertQuickCards}
                        onPromptClick={handlePromptClick}
                        hideMascot={isStreaming || liveSpeakers.length > 0}
                        isTeam={isTeamChat}
                      />
                      {publishTask.cards}
                    </>
                  ) : (
                    <QuoteMessageContext.Provider value={null}>
                      <ChatAgentProfileProvider
                        canOpen={!!resolvedAgentId && !sharedExpertViewer}
                        onOpen={(agentId) => {
                          setProfileAgentId(
                            agentId === resolvedAgentId
                              ? null
                              : agentId ?? null,
                          );
                          setAgentProfileOpen(true);
                        }}
                        isTeam={isTeamChat}
                        appearanceAgentId={resolvedAgentId}
                        roster={freeGroups.bots}
                      >
                        <ChatMessageActionsContext.Provider
                          value={messageActionsContextValue}
                        >
                          <MessageList
                            messages={searchView.messages}
                            agentId={resolvedAgentId}
                            composerLookups={composerLookups}
                            {...publishTask.inlineResults}
                            linkedTasks={
                              searchText
                                ? searchView.tasks
                                : publishTask.inlineResults.linkedTasks
                            }
                            strictAnchors={!!searchText}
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
                            onForkAssistantMessage={
                              personalChat
                                ? undefined
                                : handleForkAssistantMessage
                            }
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

                <ChatComposerChrome
                  sessionUsage={sessionUsage}
                  outcome={isTeamChat ? null : lastTurn}
                  agent={activeAgent}
                  threadId={activeThreadId}
                  canResume={
                    composerSession?.owned !== false &&
                    !hasPendingHitlPause &&
                    !isStreaming
                  }
                  refresh={refreshHistory}
                />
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
                  <ModelConfigDock canConfigureModels={canConfigureModels} />
                ) : !embedded &&
                  !agentChatReady &&
                  activeAgent &&
                  hasMessages ? (
                  <AgentNotReadyScreen agent={activeAgent} compact />
                ) : null}
                <ChatInput
                  chiefChat={chiefChat}
                  messages={messages}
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
                  isCoordinationChat={publishTask.isCoordinationChat}
                  onPublishTask={publishTask.openFromComposer}
                  parallelChat={parallel.active}
                  onQueue={parallel.send}
                  queuedItems={displayQueuedItems}
                  onRemoveQueued={removeQueued}
                  onReclaimQueued={reclaimQueued}
                  onSteerQueued={handleSteerQueued}
                  onCancel={cancelStream}
                  onNewChat={personalChat ? undefined : handleNewChat}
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
                  modelPreference={{
                    value: preferredModel,
                    onChange: setPreferredModel,
                  }}
                  onModelChange={setSelectedModel}
                  onRefreshModels={refreshModels}
                  workspaceModel={
                    activeExternalEngine
                      ? {
                          name: activeExternalEngine.label,
                          model: activeExternalEngine.model,
                          effort: activeExternalEngine.effort,
                          inlineSwitch: !activeExternalEngine.bound,
                          onOpen: activeExternalEngine.bound
                            ? undefined
                            : () => navigate("/admin/models?presetTab=local"),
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
                  smartAvailable={smartAvailable}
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
                  contextControl={
                    isEffectiveManagedChat || isTeamChat || activeAgent?.bridge
                      ? undefined
                      : contextControls(
                          activeThreadId,
                          messages,
                          compaction,
                          hasPendingHitlPause ||
                            Boolean(pendingAsk) ||
                            sharedExpertViewer,
                          wrappedHandleSend,
                        )
                  }
                  contextMaxTokens={contextMaxTokens}
                  decisionSaved={decisionSaved}
                />
              </>
            )}
          </ChiefFrame>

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
