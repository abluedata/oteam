import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Button, Empty, Space, Spin, Tag, Typography } from "antd";
import { ArrowLeft, FolderOpen, OctagonX } from "lucide-react";
import {
  localSessionsApi,
  type LocalSessionEngineInfo,
  type LocalSessionMessage,
  type LocalSessionProvider,
  type LocalSessionSummary,
  type LocalSessionWorkspaceGroup,
} from "../../api/modules/localSessions";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "../../utils/antdMessage";
import {
  cleanModelName,
  LOCAL_SESSION_STATUS_COLOR,
} from "./SessionProviderBadge";
import { ExternalSessionComposer } from "./ExternalSessionComposer";
import { ExternalSessionMessages } from "./ExternalSessionMessages";

interface Props {
  mode: "new" | "session";
  session: LocalSessionSummary | null;
  workspaces: LocalSessionWorkspaceGroup[];
  engines: LocalSessionEngineInfo[];
  initialWorkspaceId?: string | null;
  narrow: boolean;
  onBack: () => void;
  onOpenWorkspace: (workspaceId: string) => void;
  onSessionOpened: (session: LocalSessionSummary) => void | Promise<void>;
  onSessionUpdated: (session: LocalSessionSummary) => void;
}

export function ExternalSessionConversation({
  mode,
  session,
  workspaces,
  engines,
  initialWorkspaceId,
  narrow,
  onBack,
  onOpenWorkspace,
  onSessionOpened,
  onSessionUpdated,
}: Props) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const loadSeqRef = useRef(0);
  const draftsByKeyRef = useRef<Record<string, string>>({});

  const [messages, setMessages] = useState<LocalSessionMessage[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");

  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [turnActive, setTurnActive] = useState(false);
  const [liveDelta, setLiveDelta] = useState("");
  const [liveThinking, setLiveThinking] = useState("");
  const [liveTool, setLiveTool] = useState("");

  // New-session controls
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
    preferredWorkspace?.workspace_id ?? "",
  );
  const [selectedProvider, setSelectedProvider] =
    useState<LocalSessionProvider>(
      availableEngines[0]?.provider ?? engines[0]?.provider ?? "oteam",
    );
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [selectedEffort, setSelectedEffort] = useState<string>("");

  useEffect(() => {
    if (mode !== "new") return;
    if (preferredWorkspace?.workspace_id) {
      setSelectedWorkspaceId(preferredWorkspace.workspace_id);
    }
  }, [mode, preferredWorkspace?.workspace_id]);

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
    setSelectedModel(
      cleanModelName(mode === "session" ? session?.model : "") ||
        cleanModelName(activeEngineInfo?.default_model) ||
        "",
    );
    setSelectedEffort((mode === "session" ? session?.effort : "") || "");
  }, [
    activeEngineInfo?.default_model,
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

  const sessionKey = mode === "session" ? session?.session_key ?? null : null;
  const draftBucketKey = mode === "new" ? "__new__" : sessionKey ?? "__empty__";

  const handleDraftChange = (value: string) => {
    draftsByKeyRef.current[draftBucketKey] = value;
    setDraft(value);
  };

  useEffect(() => {
    setDraft(draftsByKeyRef.current[draftBucketKey] ?? "");
  }, [draftBucketKey]);

  const reloadDetail = async (key: string) => {
    const seq = ++loadSeqRef.current;
    setDetailLoading(true);
    setDetailError("");
    try {
      const detail = await localSessionsApi.detail(key);
      if (seq !== loadSeqRef.current) return;
      setMessages(detail.messages ?? []);
      setTurnActive(Boolean(detail.session.is_turn_active));
      if (detail.session.live_draft_preview) {
        setLiveDelta((prev) => prev || detail.session.live_draft_preview);
      }
      const nextModel = cleanModelName(detail.session.model);
      if (nextModel) setSelectedModel((prev) => prev || nextModel);
      if (detail.session.effort) {
        setSelectedEffort((prev) => prev || detail.session.effort || "");
      }
      onSessionUpdated(detail.session);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setDetailError(
        apiErrorMessage(
          err,
          t("workspaceSessions.loadDetailFailed", "加载会话内容失败"),
          t,
        ),
      );
    } finally {
      if (seq === loadSeqRef.current) setDetailLoading(false);
    }
  };

  useEffect(() => {
    loadSeqRef.current += 1;
    setLiveDelta("");
    setLiveThinking("");
    setLiveTool("");
    setMessages([]);
    setDetailError("");
    if (!sessionKey) {
      setTurnActive(false);
      return;
    }
    void reloadDetail(sessionKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey]);

  useEffect(() => {
    if (!sessionKey || (!turnActive && !session?.is_turn_active)) return;
    const unsubscribe = localSessionsApi.subscribeTurn(sessionKey, {
      onEvent: (event) => {
        if (event.type === "delta" && event.text) {
          setTurnActive(true);
          setLiveDelta((prev) => prev + event.text);
        } else if (event.type === "thinking" && event.text) {
          setTurnActive(true);
          setLiveThinking((prev) => prev + event.text);
        } else if (event.type === "tool" && event.summary) {
          setTurnActive(true);
          setLiveTool(event.summary);
        } else if (event.type === "done") {
          setTurnActive(false);
          setLiveDelta("");
          setLiveThinking("");
          setLiveTool("");
          void reloadDetail(sessionKey);
        } else if (event.type === "error") {
          setTurnActive(false);
          if (event.message) message.error(event.message);
        }
      },
    });
    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey, turnActive, session?.is_turn_active]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, liveDelta, liveThinking]);

  const canCreateSelected = Boolean(
    mode === "new" &&
      activeEngineInfo?.available &&
      activeEngineInfo?.can_create &&
      (activeWorkspace ?? preferredWorkspace),
  );

  const handleSubmit = async () => {
    const prompt = draft.trim();
    if (!prompt && !(mode === "new" && selectedProvider === "oteam")) return;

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
        const accepted = await localSessionsApi.create({
          provider: selectedProvider,
          workspace_id: targetWs.workspace_id,
          workspace_path: targetWs.workspace_path,
          prompt,
          model: selectedModel || null,
          effort: selectedEffort || null,
        });
        handleDraftChange("");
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
            thinking: "",
            tool_summary: "",
            model: selectedModel,
            created_at: Math.floor(Date.now() / 1000),
          },
        ]);
        handleDraftChange("");
        setLiveDelta("");
        setLiveThinking("");
        setLiveTool("");
        const accepted = await localSessionsApi.send({
          session_key: session.session_key,
          prompt,
          model: selectedModel || null,
          effort: selectedEffort || null,
        });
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

  const statusText = (s: LocalSessionSummary["status"]) => {
    if (s === "running") return t("workspaceSessions.statusRunning", "运行中");
    if (s === "idle") return t("workspaceSessions.statusIdle", "待命中");
    return t("workspaceSessions.statusStopped", "已停止");
  };

  const headerWorkspaceName =
    session?.workspace_name || activeWorkspace?.workspace_name || "";
  const headerWorkspaceId =
    session?.workspace_id || activeWorkspace?.workspace_id || "";
  const headerBranch = session?.branch || activeWorkspace?.branch || null;
  const directWorkspace = Boolean(
    headerWorkspaceId && !headerWorkspaceId.startsWith("local-"),
  );
  const showCancel = Boolean(
    mode === "session" && session && (turnActive || session.is_turn_active),
  );

  return (
    <div
      data-testid="external-session-conversation"
      style={{
        flex: 1,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        height: "100%",
      }}
    >
      <header
        style={{
          padding: "10px 18px",
          paddingInlineEnd: "max(18px, var(--window-controls-inset-end, 0px))",
          borderBottom: "1px solid var(--fn-border-primary)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
          flexShrink: 0,
        }}
      >
        <div style={{ minWidth: 0, flex: 1 }}>
          <Space size={8} wrap>
            {narrow && (
              <Button
                size="small"
                type="text"
                icon={<ArrowLeft size={14} />}
                onClick={onBack}
              >
                {t("workspaceSessions.backToList", "返回会话")}
              </Button>
            )}
            {headerWorkspaceName && (
              <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                {headerWorkspaceName} /
              </Typography.Text>
            )}
            <Typography.Text strong style={{ fontSize: 15 }}>
              {mode === "new"
                ? t("workspaceSessions.newSession", "新建会话")
                : session?.title ||
                  t("workspaceSessions.untitledSession", "未命名会话")}
            </Typography.Text>
            {mode === "session" && session && session.status === "running" && (
              <Tag color={LOCAL_SESSION_STATUS_COLOR[session.status]}>
                {statusText(session.status)}
              </Tag>
            )}
          </Space>
        </div>

        <Space size={6} wrap>
          {showCancel && (
            <Button
              size="small"
              icon={<OctagonX size={14} />}
              loading={cancelling}
              onClick={() => void handleCancel()}
            >
              {t("workspaceSessions.cancelTurn", "中断本次输出")}
            </Button>
          )}
          {headerWorkspaceId && (
            <Button
              size="small"
              icon={<FolderOpen size={14} />}
              onClick={() => onOpenWorkspace(headerWorkspaceId)}
            >
              {directWorkspace
                ? t("workspaceSessions.openWorkspace", "打开工作区")
                : t("workspaceSessions.openWorkspaceList", "查看工作区列表")}
            </Button>
          )}
        </Space>
      </header>

      <div
        ref={scrollRef}
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          padding: "16px 20px",
          display: "flex",
          flexDirection: "column",
          gap: 14,
        }}
      >
        {mode === "new" ? (
          <div
            style={{
              flex: 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={t(
                "workspaceSessions.newSessionHint",
                "在下方选好工作区和智能体引擎，输入第一句话即可开始新会话。",
              )}
            />
          </div>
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
            description={t("workspaceSessions.noPreview", "暂无消息")}
          />
        ) : (
          <ExternalSessionMessages
            provider={activeProvider}
            providerLabel={session?.provider_label || activeEngineInfo?.label}
            sessionModel={session?.model}
            sessionEffort={session?.effort}
            activeModel={selectedModel}
            activeEffort={selectedEffort}
            messages={messages}
            turnActive={turnActive}
            liveDelta={liveDelta}
            liveThinking={liveThinking}
            liveTool={liveTool}
          />
        )}
      </div>

      <ExternalSessionComposer
        mode={mode}
        draft={draft}
        sending={sending}
        turnActive={turnActive}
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
        onDraftChange={handleDraftChange}
        onProviderChange={setSelectedProvider}
        onWorkspaceChange={setSelectedWorkspaceId}
        onModelChange={setSelectedModel}
        onEffortChange={setSelectedEffort}
        onOpenWorkspace={onOpenWorkspace}
        onSubmit={() => void handleSubmit()}
      />
    </div>
  );
}
