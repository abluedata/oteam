import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Alert, Button, Empty, Space } from "antd";
import { FolderOpen, Plus } from "lucide-react";
import type { LocalSessionSummary } from "../../api/modules/localSessions";
import {
  workspaceSessionsApi,
  type WorkspaceAgentSession,
  type WorkspaceSessionGroup,
} from "../../api/modules/workspaceSessions";
import { useAgent } from "../../context/AgentContext";
import { useIsMobile } from "../../hooks/useIsMobile";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "../../utils/antdMessage";
import ChatPage from "../Chat";
import { ChatRouteContext } from "../Chat/ChatRouteContext";
import chatStyles from "../Chat/index.module.less";
import { ExternalSessionConversation } from "./ExternalSessionConversation";
import { LocalSessionsRail } from "./LocalSessionsRail";
import { SessionDetailHeader } from "./SessionDetailHeader";
import { useLocalSessionsStream } from "./useLocalSessionsStream";

/**
 * Multi-agent local Workspace Sessions hub: aggregates Codex, Claude Code,
 * Antigravity CLI, and Oteam sessions by project workspace (including Git
 * worktrees), supports viewing history, resuming, interrupting output, and
 * creating new sessions directly — strictly zero approval controls.
 */
export default function SessionsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { refresh: refreshAgents } = useAgent();
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    sessionKey: routeSessionKey,
    agentId: routeAgentId,
    threadId: routeThreadId,
  } = useParams<{
    sessionKey?: string;
    agentId?: string;
    threadId?: string;
  }>();
  const narrow = useIsMobile();

  const [statusFilter, setStatusFilter] = useState<"all" | "running">("all");
  const [query, setQuery] = useState("");
  const [selectedSessionKey, setSelectedSessionKey] = useState<string | null>(
    routeSessionKey ? decodeURIComponent(routeSessionKey) : null,
  );
  const [newModeWorkspaceId, setNewModeWorkspaceId] = useState<string | null>(
    null,
  );
  const [inNewMode, setInNewMode] = useState(false);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(
    Boolean(routeSessionKey || routeAgentId),
  );
  const [busyAgentId, setBusyAgentId] = useState<string | null>(null);
  const [cancellingAgentId, setCancellingAgentId] = useState<string | null>(
    null,
  );

  const { overview, loading, error, load, applyUpdatedSession } =
    useLocalSessionsStream(statusFilter);

  useEffect(() => {
    if (routeSessionKey) {
      setSelectedSessionKey(decodeURIComponent(routeSessionKey));
      setInNewMode(false);
      setMobileDetailOpen(true);
    } else if (routeAgentId) {
      setInNewMode(false);
      setMobileDetailOpen(true);
    }
  }, [routeAgentId, routeSessionKey]);

  useEffect(() => {
    if (searchParams.get("create") !== "1") return;
    setNewModeWorkspaceId(searchParams.get("workspace"));
    setInNewMode(true);
    setMobileDetailOpen(true);
    const next = new URLSearchParams(searchParams);
    next.delete("create");
    next.delete("workspace");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const allSessions = useMemo(() => {
    const map = new Map<string, LocalSessionSummary>();
    for (const s of overview?.recent ?? []) map.set(s.session_key, s);
    for (const g of overview?.workspaces ?? []) {
      for (const s of g.sessions) map.set(s.session_key, s);
    }
    return [...map.values()];
  }, [overview]);

  const resolvedSession = useMemo<LocalSessionSummary | null>(() => {
    if (inNewMode) return null;
    if (routeSessionKey) {
      const decoded = decodeURIComponent(routeSessionKey);
      return allSessions.find((s) => s.session_key === decoded) ?? null;
    }
    if (routeAgentId) {
      if (routeThreadId) {
        return (
          allSessions.find(
            (s) =>
              s.provider === "oteam" &&
              s.agent_id === routeAgentId &&
              s.thread_id === routeThreadId,
          ) ?? null
        );
      }
      return (
        allSessions.find(
          (s) => s.provider === "oteam" && s.agent_id === routeAgentId,
        ) ?? null
      );
    }
    if (selectedSessionKey) {
      const hit = allSessions.find((s) => s.session_key === selectedSessionKey);
      if (hit) return hit;
    }
    return overview?.recent?.[0] ?? allSessions[0] ?? null;
  }, [
    allSessions,
    inNewMode,
    overview?.recent,
    routeAgentId,
    routeSessionKey,
    routeThreadId,
    selectedSessionKey,
  ]);

  const missingRouteTarget = Boolean(
    !inNewMode && !loading && overview && routeSessionKey && !resolvedSession,
  );

  // Backward-compatible direct Oteam Chat host (for both discovered Oteam sessions and direct /sessions/:agentId/:threadId links from Messages)
  const oteamTargetAgentId =
    !inNewMode && resolvedSession?.provider === "oteam"
      ? resolvedSession.agent_id
      : !inNewMode && routeAgentId && !routeSessionKey
      ? routeAgentId
      : null;

  const oteamTargetThreadId =
    !inNewMode && resolvedSession?.provider === "oteam"
      ? resolvedSession.thread_id ?? undefined
      : !inNewMode && routeAgentId && !routeSessionKey
      ? routeThreadId
      : undefined;

  const oteamHeaderPayload = useMemo<{
    group: WorkspaceSessionGroup;
    session: WorkspaceAgentSession;
  } | null>(() => {
    if (!oteamTargetAgentId) return null;
    const primary = resolvedSession;
    const siblingSessions = allSessions.filter(
      (s) => s.provider === "oteam" && s.agent_id === oteamTargetAgentId,
    );
    const wsGroup = overview?.workspaces.find(
      (g) => g.workspace_id === primary?.workspace_id,
    );
    const agentSession: WorkspaceAgentSession = {
      agent_id: oteamTargetAgentId,
      name: primary?.title || primary?.provider_label || "Oteam",
      engine: primary?.model || "oteam",
      source: "managed",
      status: primary?.status ?? "idle",
      active_thread_id: oteamTargetThreadId ?? primary?.thread_id ?? null,
      active_thread_title: primary?.title ?? "",
      is_turn_active: Boolean(primary?.is_turn_active),
      live_draft_preview: primary?.live_draft_preview ?? "",
      recent_threads: siblingSessions
        .filter((s) => Boolean(s.thread_id))
        .map((s) => ({
          thread_id: s.thread_id as string,
          title: s.title,
          is_active:
            s.thread_id === (oteamTargetThreadId ?? primary?.thread_id),
          is_turn_active: s.is_turn_active,
          updated_at: s.updated_at,
        })),
      last_message_preview: primary?.preview ?? "",
      updated_at: primary?.updated_at ?? null,
    };
    const group: WorkspaceSessionGroup = {
      workspace_id: primary?.workspace_id ?? wsGroup?.workspace_id ?? "default",
      workspace_name:
        primary?.workspace_name ?? wsGroup?.workspace_name ?? "Workspace",
      workspace_path: primary?.workspace_path ?? wsGroup?.workspace_path ?? "",
      branch: primary?.branch ?? wsGroup?.branch ?? null,
      running_count: wsGroup?.running_count ?? 0,
      sessions: [agentSession],
    };
    return { group, session: agentSession };
  }, [
    allSessions,
    oteamTargetAgentId,
    oteamTargetThreadId,
    overview?.workspaces,
    resolvedSession,
  ]);

  const sessionChatHost = useMemo(
    () =>
      oteamTargetAgentId
        ? {
            basePath: "/sessions",
            recipient: {
              id: oteamTargetAgentId,
              name:
                resolvedSession?.workspace_name ||
                resolvedSession?.title ||
                "Oteam",
            },
          }
        : null,
    [oteamTargetAgentId, resolvedSession],
  );

  const handleSelectSession = (session: LocalSessionSummary) => {
    setInNewMode(false);
    setSelectedSessionKey(session.session_key);
    setMobileDetailOpen(true);
    navigate(`/sessions/s/${encodeURIComponent(session.session_key)}`, {
      replace: true,
    });
  };

  const handleOpenNewSession = (workspaceId: string | null = null) => {
    setNewModeWorkspaceId(workspaceId);
    setInNewMode(true);
    setMobileDetailOpen(true);
  };

  const handleSessionCreated = async (created: LocalSessionSummary) => {
    setInNewMode(false);
    setSelectedSessionKey(created.session_key);
    setMobileDetailOpen(true);
    if (created.provider === "oteam") {
      await Promise.all([refreshAgents({ force: true }), load()]);
    } else {
      void load();
    }
    navigate(`/sessions/s/${encodeURIComponent(created.session_key)}`, {
      replace: true,
    });
  };

  const handleOpenWorkspace = (workspaceId: string) => {
    if (!workspaceId || workspaceId.startsWith("local-")) {
      navigate("/workspaces");
      return;
    }
    navigate(`/workspaces/${encodeURIComponent(workspaceId)}`);
  };

  const handleToggleOteamRun = async (agentSession: WorkspaceAgentSession) => {
    setBusyAgentId(agentSession.agent_id);
    try {
      const updated =
        agentSession.status === "stopped"
          ? await workspaceSessionsApi.start(agentSession.agent_id)
          : await workspaceSessionsApi.stop(agentSession.agent_id);
      void load();
      message.success(
        updated.status === "stopped"
          ? t("workspaceSessions.stoppedToast", {
              name: updated.name,
              defaultValue: `已停止 ${updated.name}`,
            })
          : t("workspaceSessions.startedToast", {
              name: updated.name,
              defaultValue: `已启动 ${updated.name}`,
            }),
      );
    } catch (err) {
      message.error(
        apiErrorMessage(
          err,
          t("workspaceSessions.actionFailed", "操作失败"),
          t,
        ),
      );
    } finally {
      setBusyAgentId(null);
    }
  };

  const handleCancelOteamTurn = async (agentSession: WorkspaceAgentSession) => {
    setCancellingAgentId(agentSession.agent_id);
    try {
      await workspaceSessionsApi.cancel(
        agentSession.agent_id,
        oteamTargetThreadId ?? agentSession.active_thread_id,
      );
      void load();
      message.success(
        t("workspaceSessions.cancelledToast", {
          name: agentSession.name,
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
      setCancellingAgentId(null);
    }
  };

  const statusLabel = (status: WorkspaceAgentSession["status"]) => {
    if (status === "running")
      return t("workspaceSessions.statusRunning", "运行中");
    if (status === "idle") return t("workspaceSessions.statusIdle", "待命中");
    return t("workspaceSessions.statusStopped", "已停止");
  };

  const showList = !narrow || !mobileDetailOpen;
  const showDetail = !narrow || mobileDetailOpen;

  return (
    <div
      className={chatStyles.chatPage}
      style={{ display: "flex", height: "100%" }}
    >
      {showList && (
        <aside
          className={chatStyles.sessionList}
          style={{
            width: narrow ? "100%" : 296,
            flexShrink: 0,
            borderInlineEnd: narrow
              ? undefined
              : "1px solid var(--fn-border-primary)",
            padding: narrow
              ? 12
              : "calc(12px + var(--octop-caption-top, 0px)) 12px 12px",
            boxSizing: "border-box",
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <LocalSessionsRail
            overview={overview}
            loading={loading}
            query={query}
            statusFilter={statusFilter}
            selectedSessionKey={
              inNewMode ? null : resolvedSession?.session_key ?? null
            }
            onQueryChange={setQuery}
            onStatusFilterChange={setStatusFilter}
            onRefresh={() => void load()}
            onSelectSession={handleSelectSession}
            onCreateSession={handleOpenNewSession}
          />
        </aside>
      )}

      {showDetail && (
        <section
          style={{
            flex: 1,
            minWidth: 0,
            display: "flex",
            flexDirection: "column",
            height: "100%",
            paddingTop: narrow ? 0 : "var(--octop-caption-top, 0px)",
            boxSizing: "border-box",
          }}
        >
          {error ? (
            <div style={{ padding: 20 }}>
              <Alert
                type="error"
                showIcon
                message={error}
                action={
                  <Button size="small" onClick={() => void load()}>
                    {t("common.retry", "重试")}
                  </Button>
                }
              />
            </div>
          ) : inNewMode ? (
            <ExternalSessionConversation
              mode="new"
              session={null}
              workspaces={overview?.workspaces ?? []}
              engines={overview?.engines ?? []}
              initialWorkspaceId={newModeWorkspaceId}
              narrow={narrow}
              onBack={() => setMobileDetailOpen(false)}
              onOpenWorkspace={handleOpenWorkspace}
              onSessionOpened={handleSessionCreated}
              onSessionUpdated={applyUpdatedSession}
            />
          ) : missingRouteTarget ? (
            <div
              style={{
                flex: 1,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 24,
              }}
            >
              <Empty
                description={t(
                  "workspaceSessions.unavailable",
                  "此会话暂时无法打开",
                )}
              >
                <Button size="small" onClick={() => void load()}>
                  {t("common.retry", "重试")}
                </Button>
              </Empty>
            </div>
          ) : oteamTargetAgentId && oteamHeaderPayload && sessionChatHost ? (
            <>
              <SessionDetailHeader
                group={oteamHeaderPayload.group}
                session={oteamHeaderPayload.session}
                activeThreadId={oteamTargetThreadId}
                narrow={narrow}
                busy={busyAgentId === oteamTargetAgentId}
                cancelling={cancellingAgentId === oteamTargetAgentId}
                statusLabel={statusLabel}
                onBack={() => setMobileDetailOpen(false)}
                onOpenWorkspace={handleOpenWorkspace}
                onSelectThread={(tid) => {
                  const key = `oteam:${oteamTargetAgentId}:${tid}`;
                  setSelectedSessionKey(key);
                  navigate(`/sessions/s/${encodeURIComponent(key)}`, {
                    replace: true,
                  });
                }}
                onCancelTurn={(s) => void handleCancelOteamTurn(s)}
                onToggleRun={(s) => void handleToggleOteamRun(s)}
              />
              <div
                data-testid="session-live-stream-host"
                style={
                  {
                    flex: 1,
                    minHeight: 0,
                    display: "flex",
                    flexDirection: "column",
                    overflow: "hidden",
                    "--octop-caption-top": "0px",
                  } as React.CSSProperties
                }
              >
                <ChatRouteContext.Provider value={sessionChatHost}>
                  <ChatPage
                    key={oteamTargetAgentId}
                    routeParams={{
                      agentId: oteamTargetAgentId,
                      threadId: oteamTargetThreadId,
                    }}
                  />
                </ChatRouteContext.Provider>
              </div>
            </>
          ) : resolvedSession ? (
            <ExternalSessionConversation
              mode="session"
              session={resolvedSession}
              workspaces={overview?.workspaces ?? []}
              engines={overview?.engines ?? []}
              narrow={narrow}
              onBack={() => setMobileDetailOpen(false)}
              onOpenWorkspace={handleOpenWorkspace}
              onSessionOpened={handleSessionCreated}
              onSessionUpdated={applyUpdatedSession}
            />
          ) : (
            <div
              style={{
                flex: 1,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 24,
              }}
            >
              <Empty
                description={t(
                  "workspaceSessions.emptyDetailHint",
                  "选择一个已有会话继续对话，或直接新建一条工作区会话。",
                )}
              >
                <Space wrap>
                  <Button
                    type="primary"
                    icon={<Plus size={14} />}
                    onClick={() => handleOpenNewSession(null)}
                  >
                    {t("workspaceSessions.newSession", "新建会话")}
                  </Button>
                  <Button
                    icon={<FolderOpen size={14} />}
                    onClick={() => navigate("/workspaces")}
                  >
                    {t("workspaceSessions.manageWorkspaces", "管理工作区")}
                  </Button>
                </Space>
              </Empty>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
