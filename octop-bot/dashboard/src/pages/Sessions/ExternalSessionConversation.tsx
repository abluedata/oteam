import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Button, Empty, Spin } from "antd";
import { ArrowDown } from "lucide-react";
import {
  localSessionsApi,
  type LocalSessionEngineInfo,
  type LocalSessionProvider,
  type LocalSessionSummary,
  type LocalSessionWorkspaceGroup,
} from "../../api/modules/localSessions";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "../../utils/antdMessage";
import { useSessionImages } from "./useSessionImages";
import { useCreateSessionWithImages } from "./prepareOteamImageDraft";
import { cleanModelName } from "./SessionProviderBadge";
import { ExternalSessionComposer } from "./ExternalSessionComposer";
import { ExternalSessionHeader } from "./ExternalSessionHeader";
import { ExternalSessionMessages } from "./ExternalSessionMessages";
import {
  NewSessionHero,
  sessionDraftStore,
  type SessionDraftSnapshot,
} from "./NewSessionHero";
import { useExternalSessionDetail } from "./useExternalSessionDetail";
import styles from "./Sessions.module.less";

interface Props {
  paneId?: string;
  mode: "new" | "session";
  session: LocalSessionSummary | null;
  workspaces: LocalSessionWorkspaceGroup[];
  engines: LocalSessionEngineInfo[];
  initialWorkspaceId?: string | null;
  narrow: boolean;
  paneCount?: number;
  showHeader?: boolean;
  isActivePane?: boolean;
  isLastPane?: boolean;
  canSplit?: boolean;
  terminalMode?: boolean;
  changedCount?: number;
  drawerOpen?: boolean;
  onBack: () => void;
  onOpenWorkspace: (workspaceId: string) => void;
  onToggleDrawer?: (tab?: "files" | "git") => void;
  onMaximizePane?: () => void;
  onSplitNew?: () => void;
  onSplitDown?: () => void;
  onNewTab?: () => void;
  onToggleTerminalMode?: () => void;
  onClosePane?: () => void;
  onSessionOpened: (session: LocalSessionSummary) => void | Promise<void>;
  onSessionUpdated: (session: LocalSessionSummary) => void;
}

export function ExternalSessionConversation({
  paneId = "pane-1",
  mode,
  session,
  workspaces,
  engines,
  initialWorkspaceId,
  narrow,
  paneCount = 1,
  showHeader = true,
  isActivePane = true,
  isLastPane = true,
  canSplit = false,
  terminalMode = false,
  changedCount = 0,
  drawerOpen = false,
  onBack,
  onOpenWorkspace,
  onToggleDrawer,
  onMaximizePane,
  onSplitNew,
  onSplitDown,
  onNewTab,
  onToggleTerminalMode,
  onClosePane,
  onSessionOpened,
  onSessionUpdated,
}: Props) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const createSession = useCreateSessionWithImages();

  const sessionKey = mode === "session" ? session?.session_key ?? null : null;
  const draftBucketKey =
    mode === "new" ? `new:${paneId}` : sessionKey ?? `empty:${paneId}`;
  const saved = sessionDraftStore.get(draftBucketKey);
  const imageDraft = useSessionImages(draftBucketKey);

  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const [draft, setDraft] = useState(() => saved?.draft ?? "");
  const [sending, setSending] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const availableEngines = useMemo(
    () => engines.filter((e) => e.available && e.can_create),
    [engines],
  );
  const preferredWorkspace = useMemo(() => {
    if (initialWorkspaceId) {
      const hit = workspaces.find((w) => w.workspace_id === initialWorkspaceId);
      if (hit) return hit;
    }
    return (
      workspaces.find((w) => w.is_registered && w.workspace_id !== "default") ??
      workspaces[0] ??
      null
    );
  }, [initialWorkspaceId, workspaces]);

  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>(
    () => saved?.workspaceId ?? preferredWorkspace?.workspace_id ?? "",
  );
  const [selectedProvider, setSelectedProvider] =
    useState<LocalSessionProvider>(
      () =>
        saved?.provider ??
        availableEngines[0]?.provider ??
        engines[0]?.provider ??
        "oteam",
    );
  const [selectedModel, setSelectedModel] = useState<string>(
    () => saved?.model ?? "",
  );
  const [selectedEffort, setSelectedEffort] = useState<string>(
    () => saved?.effort ?? "",
  );

  const persistSnapshot = (patch: Partial<SessionDraftSnapshot>) => {
    const prev = sessionDraftStore.get(draftBucketKey) ?? { draft };
    sessionDraftStore.set(draftBucketKey, { ...prev, ...patch });
  };

  useEffect(() => {
    if (mode !== "new") return;
    if (initialWorkspaceId) {
      setSelectedWorkspaceId(initialWorkspaceId);
      persistSnapshot({ workspaceId: initialWorkspaceId });
    } else if (!selectedWorkspaceId && preferredWorkspace?.workspace_id) {
      setSelectedWorkspaceId(preferredWorkspace.workspace_id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialWorkspaceId, mode, preferredWorkspace?.workspace_id]);

  useEffect(() => {
    if (mode !== "new") return;
    if (
      !availableEngines.some((e) => e.provider === selectedProvider) &&
      availableEngines[0]
    ) {
      setSelectedProvider(availableEngines[0].provider);
    }
  }, [availableEngines, mode, selectedProvider]);

  const activeProvider: LocalSessionProvider =
    mode === "session" && session ? session.provider : selectedProvider;
  const activeEngineInfo = useMemo(
    () => engines.find((e) => e.provider === activeProvider) ?? null,
    [activeProvider, engines],
  );

  useEffect(() => {
    const stored = sessionDraftStore.get(draftBucketKey);
    setDraft(stored?.draft ?? "");
    setSelectedModel(
      stored?.model ??
        (cleanModelName(mode === "session" ? session?.model : "") ||
          cleanModelName(activeEngineInfo?.default_model) ||
          ""),
    );
    setSelectedEffort(
      stored?.effort ?? ((mode === "session" ? session?.effort : "") || ""),
    );
  }, [
    activeEngineInfo?.default_model,
    draftBucketKey,
    mode,
    session?.effort,
    session?.model,
    session?.session_key,
  ]);

  const activeWorkspace = useMemo(() => {
    const targetId =
      mode === "session" && session
        ? session.workspace_id
        : selectedWorkspaceId;
    return workspaces.find((w) => w.workspace_id === targetId) ?? null;
  }, [mode, selectedWorkspaceId, session, workspaces]);

  const handleDraftChange = (v: string) => {
    setDraft(v);
    persistSnapshot({ draft: v });
  };
  const handleProviderChange = (p: LocalSessionProvider) => {
    setSelectedProvider(p);
    persistSnapshot({ provider: p });
  };
  const handleWorkspaceChange = (w: string) => {
    setSelectedWorkspaceId(w);
    persistSnapshot({ workspaceId: w });
  };
  const handleModelChange = (m: string) => {
    setSelectedModel(m);
    persistSnapshot({ model: m });
  };
  const handleEffortChange = (e: string) => {
    setSelectedEffort(e);
    persistSnapshot({ effort: e });
  };

  const handleDetectedModel = useCallback(
    (nextModel: string) => setSelectedModel((prev) => prev || nextModel),
    [],
  );
  const handleDetectedEffort = useCallback(
    (nextEffort: string) => setSelectedEffort((prev) => prev || nextEffort),
    [],
  );

  const {
    messages,
    setMessages,
    detailLoading,
    detailError,
    turnActive,
    setTurnActive,
    liveDelta,
    liveThinking,
    liveActivities,
    liveTool,
    reloadDetail,
    resetLive,
  } = useExternalSessionDetail({
    sessionKey,
    sessionTurnActive: Boolean(session?.is_turn_active),
    onModelDetected: handleDetectedModel,
    onEffortDetected: handleDetectedEffort,
    onSessionUpdated,
  });

  useEffect(() => {
    setShowScrollBottom(false);
  }, [sessionKey]);

  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      pinnedToBottomRef.current = true;
      setShowScrollBottom(false);
    }
  };

  useEffect(() => {
    pinnedToBottomRef.current = true;
    scrollToBottom();
  }, [sessionKey]);

  useEffect(() => {
    if (pinnedToBottomRef.current) scrollToBottom();
  }, [messages.length, liveDelta, liveThinking, liveActivities]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    pinnedToBottomRef.current = distance <= 80;
    setShowScrollBottom(distance > 120);
  };

  const canCreateSelected = Boolean(
    mode === "new" &&
      activeEngineInfo?.available &&
      activeEngineInfo?.can_create &&
      (activeWorkspace ?? preferredWorkspace),
  );

  const handleSubmit = async () => {
    const prompt = draft.trim();
    if (sending || imageDraft.reading || showCancel) return;
    if (
      !prompt &&
      !imageDraft.images.length &&
      !(mode === "new" && selectedProvider === "oteam")
    )
      return;

    setSending(true);
    let optimisticId: string | null = null;
    try {
      if (mode === "new") {
        const targetWs = activeWorkspace ?? preferredWorkspace;
        if (!targetWs) {
          message.warning(
            t("workspaceSessions.createSelectWorkspace", "请选择一个工作区"),
          );
          return;
        }
        const accepted = await createSession({
          provider: selectedProvider,
          workspace_id: targetWs.workspace_id,
          workspace_path: targetWs.workspace_path,
          prompt,
          images: imageDraft.images.length ? imageDraft.images : undefined,
          model: selectedModel || null,
          effort: selectedEffort || null,
        });
        handleDraftChange("");
        imageDraft.clear();
        setTurnActive(Boolean(accepted.session.is_turn_active));
        await onSessionOpened(accepted.session);
      } else if (session) {
        optimisticId = `optimistic-${Date.now()}`;
        setMessages((prev) => [
          ...prev,
          {
            message_id: optimisticId as string,
            role: "user",
            content: prompt,
            images: imageDraft.images,
            thinking: "",
            tool_summary: "",
            model: selectedModel,
            created_at: Math.floor(Date.now() / 1000),
          },
        ]);
        handleDraftChange("");
        resetLive();
        const accepted = await localSessionsApi.send({
          session_key: session.session_key,
          prompt,
          images: imageDraft.images.length ? imageDraft.images : undefined,
          model: selectedModel || null,
          effort: selectedEffort || null,
        });
        imageDraft.clear();
        setTurnActive(true);
        onSessionUpdated(accepted.session);
      }
    } catch (err) {
      if (optimisticId) {
        setMessages((prev) =>
          prev.filter((item) => item.message_id !== optimisticId),
        );
        handleDraftChange(prompt);
      }
      message.error(
        apiErrorMessage(
          err,
          mode === "new"
            ? t("workspaceSessions.createSessionFailed", "未能创建会话")
            : t("workspaceSessions.sendFailed", "发送消息失败"),
          t,
        ),
      );
    } finally {
      setSending(false);
    }
  };

  const handleCancel = async () => {
    if (!session) return;
    setCancelling(true);
    try {
      const updated = await localSessionsApi.cancel(session.session_key);
      setTurnActive(false);
      onSessionUpdated(updated);
      message.success(
        t("workspaceSessions.cancelledToast", {
          name: session.title,
          defaultValue: "已中断本次输出",
        }),
      );
    } catch (err) {
      message.error(
        apiErrorMessage(
          err,
          t("workspaceSessions.cancelFailed", "中断输出失败"),
          t,
        ),
      );
    } finally {
      setCancelling(false);
    }
  };

  const headerWorkspaceName =
    session?.workspace_name || activeWorkspace?.workspace_name || "";
  const headerWorkspaceId =
    session?.workspace_id || activeWorkspace?.workspace_id || "";
  const headerBranch = session?.branch || activeWorkspace?.branch || null;
  const workspacePath =
    activeWorkspace?.workspace_path || preferredWorkspace?.workspace_path || "";
  const directWorkspace = Boolean(
    headerWorkspaceId && !headerWorkspaceId.startsWith("local-"),
  );
  const showCancel = Boolean(
    mode === "session" && session && (turnActive || session.is_turn_active),
  );
  const isSplit = paneCount > 1;

  return (
    <div
      data-testid="external-session-conversation"
      className={styles.conversationRoot}
    >
      {showHeader && (
        <ExternalSessionHeader
          mode={mode}
          session={session}
          messages={messages}
          workspaces={workspaces}
          title={session?.title ?? ""}
          workspaceId={headerWorkspaceId}
          workspaceName={headerWorkspaceName}
          directWorkspace={directWorkspace}
          isRunning={Boolean(
            mode === "session" && session?.status === "running",
          )}
          showCancel={showCancel}
          cancelling={cancelling}
          narrow={narrow}
          paneCount={paneCount}
          isActivePane={isActivePane}
          isLastPane={isLastPane}
          canSplit={canSplit}
          terminalMode={terminalMode}
          changedCount={changedCount}
          drawerOpen={drawerOpen}
          onBack={onBack}
          onCancel={() => void handleCancel()}
          onOpenWorkspace={onOpenWorkspace}
          onToggleDrawer={onToggleDrawer}
          onMaximizePane={onMaximizePane}
          onSplitNew={onSplitNew}
          onSplitDown={onSplitDown}
          onNewTab={onNewTab}
          onToggleTerminalMode={onToggleTerminalMode}
          onClosePane={onClosePane}
        />
      )}

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className={`${styles.scrollArea} ${
          isSplit ? styles.scrollAreaCompact : ""
        }`}
      >
        <div
          className={`${styles.messageContainer} ${
            isSplit ? styles.messageContainerCompact : ""
          }`}
        >
          {mode === "new" ? (
            <NewSessionHero
              selectedProvider={selectedProvider}
              workspaceId={headerWorkspaceId}
              workspacePath={workspacePath}
              directWorkspace={directWorkspace}
              compact={isSplit}
              onOpenWorkspace={onOpenWorkspace}
            />
          ) : detailLoading && messages.length === 0 ? (
            <div style={{ padding: 32, textAlign: "center" }}>
              <Spin />
            </div>
          ) : detailError ? (
            <Alert
              type="error"
              showIcon
              message={detailError}
              action={
                sessionKey ? (
                  <Button
                    size="small"
                    onClick={() => void reloadDetail(sessionKey)}
                  >
                    {t("common.retry", "重试")}
                  </Button>
                ) : null
              }
            />
          ) : messages.length === 0 && !liveDelta && !turnActive ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={t(
                "workspaceSessions.emptySessionContinue",
                "输入消息继续此会话",
              )}
            />
          ) : (
            <ExternalSessionMessages
              sessionKey={sessionKey}
              provider={activeProvider}
              providerLabel={session?.provider_label || activeEngineInfo?.label}
              workspaceId={headerWorkspaceId}
              workspacePath={session?.cwd || session?.workspace_path}
              terminalMode={terminalMode}
              sessionModel={session?.model}
              sessionEffort={session?.effort}
              activeModel={selectedModel}
              activeEffort={selectedEffort}
              messages={messages}
              turnActive={turnActive}
              liveDelta={liveDelta}
              liveThinking={liveThinking}
              liveTool={liveTool}
              liveActivities={liveActivities}
            />
          )}
        </div>
      </div>

      {mode === "session" && showScrollBottom && (
        <div className={styles.scrollBottomWrap}>
          <button
            type="button"
            className={styles.scrollBottomBtn}
            aria-label={t("workspaceSessions.scrollToLatest", "回到最新消息")}
            onClick={scrollToBottom}
          >
            <ArrowDown size={14} />
          </button>
        </div>
      )}

      <ExternalSessionComposer
        mode={mode}
        compact={isSplit}
        draft={draft}
        images={imageDraft.images}
        readingImages={imageDraft.reading}
        onImageFiles={(files) => void imageDraft.addFiles(files)}
        onRemoveImage={imageDraft.remove}
        sending={sending}
        cancelling={cancelling}
        turnActive={showCancel}
        canCreate={canCreateSelected}
        engines={engines}
        workspaces={workspaces}
        activeProvider={activeProvider}
        activeProviderLabel={session?.provider_label || activeEngineInfo?.label}
        activeEngineInfo={activeEngineInfo}
        selectedProvider={selectedProvider}
        selectedWorkspaceId={selectedWorkspaceId}
        selectedModel={selectedModel}
        selectedEffort={selectedEffort}
        headerWorkspaceId={headerWorkspaceId}
        headerWorkspaceName={headerWorkspaceName}
        headerBranch={headerBranch}
        changedCount={changedCount}
        onDraftChange={handleDraftChange}
        onProviderChange={handleProviderChange}
        onWorkspaceChange={handleWorkspaceChange}
        onModelChange={handleModelChange}
        onEffortChange={handleEffortChange}
        onOpenWorkspace={onOpenWorkspace}
        onOpenChangesDrawer={
          onToggleDrawer ? () => onToggleDrawer("git") : undefined
        }
        onCancel={showCancel ? () => void handleCancel() : undefined}
        onSubmit={() => void handleSubmit()}
      />
    </div>
  );
}
