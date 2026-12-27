import { isCodexWriterConflict } from "./sessionWriterConflict";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Alert, Button, Empty, Spin } from "antd";
import { ArrowDown } from "lucide-react";
import {
  localSessionsApi,
  type LocalSessionEngineInfo,
  type LocalSessionSummary,
  type LocalSessionWorkspaceGroup,
} from "../../api/modules/localSessions";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "../../utils/antdMessage";
import { rememberAcceptedTurn } from "./sessionCaches";
import { useSessionImages } from "./useSessionImages";
import { useCreateSessionWithImages } from "./prepareOteamImageDraft";
import { useSessionAgent } from "./useSessionAgent";
import { ExternalSessionComposer } from "./ExternalSessionComposer";
import { ExternalSessionHeader } from "./ExternalSessionHeader";
import { ExternalSessionMessages } from "./ExternalSessionMessages";
import {
  NewSessionHero,
  sessionDraftStore,
  type SessionDraftSnapshot,
} from "./NewSessionHero";
import { useExternalSessionDetail } from "./useExternalSessionDetail";
import { useSessionScroll } from "./useSessionScroll";
import styles from "./Sessions.module.less";

interface Props {
  paneId?: string;
  mode: "new" | "session";
  session: LocalSessionSummary | null;
  openingKey?: string | null;
  firstTurnHere?: boolean;
  workspaces: LocalSessionWorkspaceGroup[];
  engines: LocalSessionEngineInfo[];
  onRefreshAgents?: () => Promise<boolean>;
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
  onSelectAppWorkspace?: () => void;
  onToggleDrawer?: (tab?: "files" | "git") => void;
  onMaximizePane?: () => void;
  onSplitNew?: () => void;
  onSplitDown?: () => void;
  onNewTab?: () => void;
  onToggleTerminalMode?: () => void;
  onClosePane?: () => void;
  onWorkspaceChange?: (workspaceId: string) => void;
  onSessionOpened: (session: LocalSessionSummary) => void | Promise<void>;
  onSessionUpdated: (session: LocalSessionSummary) => void;
}

export function ExternalSessionConversation({
  paneId = "pane-1",
  mode,
  session,
  openingKey,
  firstTurnHere = false,
  workspaces,
  engines,
  onRefreshAgents,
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
  onSelectAppWorkspace,
  onToggleDrawer,
  onMaximizePane,
  onSplitNew,
  onSplitDown,
  onNewTab,
  onToggleTerminalMode,
  onClosePane,
  onWorkspaceChange,
  onSessionOpened,
  onSessionUpdated,
}: Props) {
  const { t } = useTranslation();
  const createSession = useCreateSessionWithImages();

  const sessionKey =
    mode === "session" ? session?.session_key ?? openingKey ?? null : null;
  const draftBucketKey =
    mode === "new"
      ? `new:${paneId}`
      : session?.pending_session_key ?? sessionKey ?? `empty:${paneId}`;
  const saved = sessionDraftStore.get(draftBucketKey);
  const draft = saved?.draft ?? "";
  const [, refreshDraft] = useReducer((version: number) => version + 1, 0);
  const currentBucket = useRef(draftBucketKey);
  currentBucket.current = draftBucketKey;

  // A preselection belongs to the draft. The server's accepted turn owns
  // the streaming reply, including its model and reasoning effort.
  const [liveTurn, setLiveTurn] = useState<LocalSessionSummary | null>(null);
  const [pending, setPending] = useState<Record<string, "send" | "cancel">>({});
  const sending = pending[draftBucketKey] === "send";
  const cancelling = pending[draftBucketKey] === "cancel";
  const finishRequest = () =>
    setPending((prev) => {
      const next = { ...prev };
      delete next[draftBucketKey];
      return next;
    });

  const preferredWorkspace = useMemo(() => {
    if (initialWorkspaceId) {
      const hit = workspaces.find((w) => w.workspace_id === initialWorkspaceId);
      return hit ?? null;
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
  const persistSnapshot = useCallback(
    (patch: Partial<SessionDraftSnapshot>) => {
      const prev = sessionDraftStore.get(draftBucketKey) ?? { draft: "" };
      sessionDraftStore.set(draftBucketKey, { ...prev, ...patch });
      if (currentBucket.current === draftBucketKey) refreshDraft();
    },
    [draftBucketKey],
  );
  const pendingDraft = useRef<{
    key: string;
    snapshot: SessionDraftSnapshot;
  } | null>(null);
  const imageDraft = useSessionImages(draftBucketKey, persistSnapshot);

  const onWorkspaceChangeRef = useRef(onWorkspaceChange);
  onWorkspaceChangeRef.current = onWorkspaceChange;

  useEffect(() => {
    if (mode !== "new") return;
    if (initialWorkspaceId) {
      setSelectedWorkspaceId(initialWorkspaceId);
      persistSnapshot({ workspaceId: initialWorkspaceId });
      onWorkspaceChangeRef.current?.(initialWorkspaceId);
    } else if (!selectedWorkspaceId && preferredWorkspace?.workspace_id) {
      setSelectedWorkspaceId(preferredWorkspace.workspace_id);
      onWorkspaceChangeRef.current?.(preferredWorkspace.workspace_id);
    } else if (selectedWorkspaceId) {
      onWorkspaceChangeRef.current?.(selectedWorkspaceId);
    }
  }, [
    initialWorkspaceId,
    mode,
    preferredWorkspace?.workspace_id,
    persistSnapshot,
    selectedWorkspaceId,
  ]);

  const activeWorkspace = useMemo(() => {
    const targetId =
      mode === "session" && session
        ? session.workspace_id
        : selectedWorkspaceId;
    return workspaces.find((w) => w.workspace_id === targetId) ?? null;
  }, [mode, selectedWorkspaceId, session, workspaces]);

  const handleDraftChange = (v: string) => persistSnapshot({ draft: v });
  const handleWorkspaceChange = (w: string) => {
    setSelectedWorkspaceId(w);
    persistSnapshot({ workspaceId: w });
    if (mode === "new") onWorkspaceChange?.(w);
  };
  const turnProvider = liveTurn?.provider ?? session?.provider;
  const nativeRunning = Boolean(session?.is_turn_active && !session.can_cancel);
  const {
    detected,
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
    pendingSessionKey: session?.pending_session_key,
    nativeRunning,
    activeProvider: turnProvider,
    sessionTurnActive: Boolean(session?.is_turn_active),
    onTurnEnd: (conflict) => {
      setLiveTurn(null);
      const pending = pendingDraft.current;
      if (!pending || pending.key !== draftBucketKey) return;
      pendingDraft.current = null;
      const current = sessionDraftStore.get(draftBucketKey);
      if (conflict && !current?.draft && !current?.images?.length) {
        persistSnapshot(pending.snapshot);
      }
    },
    onSessionUpdated,
  });

  const {
    activeProvider,
    activeEngineInfo,
    visible,
    selectedModel,
    selectedEffort,
    handleProviderChange,
    handleModelChange,
    handleEffortChange,
  } = useSessionAgent(
    engines,
    mode === "session" ? session : null,
    draftBucketKey,
    persistSnapshot,
    mode === "session" ? messages : undefined,
    detected,
  );
  const selectedProvider = activeProvider;

  useEffect(() => {
    setLiveTurn(null);
  }, [sessionKey]);

  const { scrollRef, showScrollBottom, scrollToBottom, handleScroll } =
    useSessionScroll(sessionKey, [
      messages.length,
      liveDelta,
      liveThinking,
      liveActivities,
    ]);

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

    setPending((prev) => ({ ...prev, [draftBucketKey]: "send" }));
    const sent = {
      message_id: `optimistic-${Date.now()}`,
      role: "user" as const,
      provider: selectedProvider,
      content: prompt,
      images: imageDraft.images,
      thinking: "",
      tool_summary: "",
      model: selectedModel,
      created_at: Math.floor(Date.now() / 1000),
    };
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
        rememberAcceptedTurn(
          { session: accepted.session, messages: [], has_more: false },
          sent,
        );
        sessionDraftStore.delete(draftBucketKey);
        await onSessionOpened(accepted.session);
      } else if (session) {
        setMessages((prev) => [...prev, sent]);
        persistSnapshot({ draft: "", provider: selectedProvider });
        resetLive();
        const accepted = await localSessionsApi.send({
          session_key: session.session_key,
          provider: selectedProvider,
          prompt,
          images: imageDraft.images.length ? imageDraft.images : undefined,
          model: selectedModel || null,
          effort: selectedEffort || null,
        });
        rememberAcceptedTurn(
          { session: accepted.session, messages, has_more: false },
          sent,
        );
        pendingDraft.current = {
          key: draftBucketKey,
          snapshot: {
            draft,
            images: imageDraft.images,
            provider: selectedProvider,
          },
        };
        imageDraft.clear();
        if (currentBucket.current === draftBucketKey) {
          setLiveTurn(accepted.session);
          setTurnActive(true);
        }
        onSessionUpdated(accepted.session);
      }
    } catch (err) {
      if (mode === "session") {
        if (currentBucket.current === draftBucketKey) {
          setMessages((prev) =>
            prev.filter((item) => item.message_id !== sent.message_id),
          );
        }
        persistSnapshot({ draft, provider: selectedProvider });
      }
      if (isCodexWriterConflict(sessionKey, err, selectedProvider)) {
        message.warning(t("sessions.writerConflict"));
        return;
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
      finishRequest();
    }
  };

  const handleCancel = async () => {
    if (!session) return;
    setPending((prev) => ({ ...prev, [draftBucketKey]: "cancel" }));
    try {
      const updated = await localSessionsApi.cancel(session.session_key);
      if (currentBucket.current === draftBucketKey) setTurnActive(false);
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
      finishRequest();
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
          showCancel={showCancel && !nativeRunning}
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
              onSelectAppWorkspace={onSelectAppWorkspace}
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
              provider={session?.provider ?? activeProvider}
              liveProvider={turnProvider}
              providerLabel={session?.provider_label}
              workspaceId={headerWorkspaceId}
              workspacePath={session?.cwd || session?.workspace_path}
              terminalMode={terminalMode}
              sessionModel={session?.model}
              sessionEffort={session?.effort}
              activeModel={liveTurn?.model}
              activeEffort={liveTurn?.effort}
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

      {(mode === "new" || session) && (
        <ExternalSessionComposer
          draftKey={draftBucketKey}
          messages={mode === "session" ? messages : undefined}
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
          canPrepareNext={Boolean(
            !nativeRunning && (firstTurnHere || (liveTurn && turnActive)),
          )}
          canCreate={canCreateSelected}
          engines={engines}
          visibleEngines={visible}
          onRefreshAgents={onRefreshAgents}
          workspaces={workspaces}
          sessionProvider={turnProvider}
          activeProvider={activeProvider}
          activeProviderLabel={
            activeProvider === session?.provider
              ? session?.provider_label || activeEngineInfo?.label
              : activeEngineInfo?.label
          }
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
          onCancel={
            showCancel && !nativeRunning ? () => void handleCancel() : undefined
          }
          onSubmit={() => void handleSubmit()}
        />
      )}
    </div>
  );
}
