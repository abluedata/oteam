import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Button,
  Empty,
  Input,
  Segmented,
  Space,
  Spin,
  Tag,
  Typography,
} from "antd";
import { RefreshCw } from "lucide-react";
import {
  workspaceSessionsApi,
  type WorkspaceAgentSession,
  type WorkspaceSessionGroup,
} from "../../api/modules/workspaceSessions";
import { apiErrorMessage } from "../../utils/apiError";
import { useIsMobile } from "../../hooks/useIsMobile";
import { message } from "../../utils/antdMessage";
import ChatPage from "../Chat";
import { ChatRouteContext } from "../Chat/ChatRouteContext";
import chatStyles from "../Chat/index.module.less";
import {
  SESSION_STATUS_TAG_COLOR,
  SessionDetailHeader,
} from "./SessionDetailHeader";
import { useWorkspaceSessionsStream } from "./useWorkspaceSessionsStream";

/**
 * Execution-layer Sessions view: groups local workspace agents (excluding the
 * personal assistant) on the left and embeds their live execution stream for
 * direct observation and intervention on the right — zero approval controls.
 */
export default function SessionsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { agentId: routeAgentId, threadId: routeThreadId } = useParams<{
    agentId?: string;
    threadId?: string;
  }>();
  const narrow = useIsMobile();

  const [statusFilter, setStatusFilter] = useState<"all" | "running">("all");
  const [query, setQuery] = useState("");
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(
    routeAgentId ?? null,
  );
  const [mobileDetailOpen, setMobileDetailOpen] = useState(
    Boolean(routeAgentId),
  );
  const [busyAgentId, setBusyAgentId] = useState<string | null>(null);
  const [cancellingAgentId, setCancellingAgentId] = useState<string | null>(
    null,
  );

  const { overview, loading, error, load, applyUpdatedSession } =
    useWorkspaceSessionsStream(statusFilter);

  useEffect(() => {
    if (routeAgentId) {
      setSelectedAgentId(routeAgentId);
      setMobileDetailOpen(true);
    }
  }, [routeAgentId]);

  const filteredGroups = useMemo<WorkspaceSessionGroup[]>(() => {
    if (!overview) return [];
    const q = query.trim().toLowerCase();
    if (!q) return overview.workspaces;
    return overview.workspaces
      .map((group) => {
        const wsHit =
          group.workspace_name.toLowerCase().includes(q) ||
          group.workspace_path.toLowerCase().includes(q);
        const sessions = wsHit
          ? group.sessions
          : group.sessions.filter(
              (item) =>
                item.name.toLowerCase().includes(q) ||
                item.engine.toLowerCase().includes(q) ||
                (item.live_draft_preview ?? "").toLowerCase().includes(q) ||
                item.last_message_preview.toLowerCase().includes(q),
            );
        return { ...group, sessions };
      })
      .filter((group) => group.sessions.length > 0);
  }, [overview, query]);

  const allEntries = useMemo(
    () =>
      (overview?.workspaces ?? []).flatMap((group) =>
        group.sessions.map((session) => ({ group, session })),
      ),
    [overview],
  );

  const flatEntries = useMemo(
    () =>
      filteredGroups.flatMap((group) =>
        group.sessions.map((session) => ({ group, session })),
      ),
    [filteredGroups],
  );

  const targetAgentId = routeAgentId ?? selectedAgentId;
  const missingRouteTarget = Boolean(
    routeAgentId &&
      !loading &&
      overview &&
      !allEntries.some((entry) => entry.session.agent_id === routeAgentId),
  );

  const activeEntry = useMemo(() => {
    if (missingRouteTarget) return null;
    if (targetAgentId) {
      const hit = allEntries.find(
        (entry) => entry.session.agent_id === targetAgentId,
      );
      if (hit) return hit;
    }
    return flatEntries[0] ?? allEntries[0] ?? null;
  }, [allEntries, flatEntries, missingRouteTarget, targetAgentId]);

  const activeThreadId =
    routeAgentId === activeEntry?.session.agent_id && routeThreadId
      ? routeThreadId
      : activeEntry?.session.active_thread_id ?? undefined;

  const sessionChatHost = useMemo(
    () =>
      activeEntry
        ? {
            basePath: "/sessions",
            recipient: {
              id: activeEntry.session.agent_id,
              name: activeEntry.session.name,
            },
          }
        : null,
    [activeEntry],
  );

  const handleSelect = (session: WorkspaceAgentSession) => {
    setSelectedAgentId(session.agent_id);
    setMobileDetailOpen(true);
    const nextPath = session.active_thread_id
      ? `/sessions/${encodeURIComponent(session.agent_id)}/${encodeURIComponent(
          session.active_thread_id,
        )}`
      : `/sessions/${encodeURIComponent(session.agent_id)}`;
    navigate(nextPath, { replace: true });
  };

  const handleToggleRun = async (session: WorkspaceAgentSession) => {
    setBusyAgentId(session.agent_id);
    try {
      const updated =
        session.status === "stopped"
          ? await workspaceSessionsApi.start(session.agent_id)
          : await workspaceSessionsApi.stop(session.agent_id);
      applyUpdatedSession(updated);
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
          t("workspaceSessions.actionFailed", "操作智能体失败"),
          t,
        ),
      );
    } finally {
      setBusyAgentId(null);
    }
  };

  const handleCancelTurn = async (session: WorkspaceAgentSession) => {
    setCancellingAgentId(session.agent_id);
    try {
      const updated = await workspaceSessionsApi.cancel(
        session.agent_id,
        activeThreadId ?? session.active_thread_id,
      );
      applyUpdatedSession(updated);
      message.success(
        t("workspaceSessions.cancelledToast", {
          name: updated.name,
          defaultValue: `已中断 ${updated.name} 当前输出`,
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

  const handleOpenWorkspace = (workspaceId: string) => {
    if (!workspaceId || workspaceId.startsWith("local-")) {
      navigate("/workspaces");
      return;
    }
    navigate(`/workspaces/${encodeURIComponent(workspaceId)}`);
  };

  const statusLabel = (status: WorkspaceAgentSession["status"]) => {
    if (status === "running")
      return t("workspaceSessions.statusRunning", "运行中");
    if (status === "idle") return t("workspaceSessions.statusIdle", "待命中");
    return t("workspaceSessions.statusStopped", "已停止");
  };

  const showList = !narrow || !mobileDetailOpen;
  const showDetail = !narrow || mobileDetailOpen;
  const hasQuery = Boolean(query.trim());

  return (
    <div
      className={chatStyles.chatPage}
      style={{ display: "flex", height: "100%" }}
    >
      {showList && (
        <aside
          className={chatStyles.sessionList}
          style={{
            width: narrow ? "100%" : 288,
            flexShrink: 0,
            borderInlineEnd: narrow
              ? undefined
              : "1px solid var(--fn-border-primary)",
            padding: 12,
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Typography.Title level={5} style={{ margin: 0 }}>
              {t("nav.sessions", "会话")}
            </Typography.Title>
            <Button
              size="small"
              type="text"
              icon={<RefreshCw size={14} />}
              loading={loading}
              onClick={() => void load()}
              aria-label={t("common.refresh", "刷新")}
            />
          </div>

          <Input.Search
            size="small"
            allowClear
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t(
              "workspaceSessions.searchPlaceholder",
              "搜索工作区或智能体",
            )}
          />

          <Segmented
            block
            size="small"
            value={statusFilter}
            onChange={(val) => setStatusFilter(val as "all" | "running")}
            options={[
              {
                value: "all",
                label: `${t("common.all", "全部")} (${
                  overview?.total_sessions ?? 0
                })`,
              },
              {
                value: "running",
                label: `${t("workspaceSessions.statusRunning", "运行中")} (${
                  overview?.running_sessions ?? 0
                })`,
              },
            ]}
          />

          <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
            {loading && !overview ? (
              <div style={{ padding: 24, textAlign: "center" }}>
                <Spin size="small" />
              </div>
            ) : filteredGroups.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  hasQuery
                    ? t("workspaceSessions.emptySearch", "未找到匹配的智能体")
                    : statusFilter === "running"
                    ? t(
                        "workspaceSessions.emptyRunning",
                        "没有正在运行的智能体",
                      )
                    : t("workspaceSessions.empty", "暂无本地智能体")
                }
              >
                {hasQuery ? (
                  <Button size="small" onClick={() => setQuery("")}>
                    {t("workspaceSessions.clearSearch", "清除搜索")}
                  </Button>
                ) : statusFilter === "running" ? (
                  <Button size="small" onClick={() => setStatusFilter("all")}>
                    {t("workspaceSessions.showAll", "查看全部")}
                  </Button>
                ) : null}
              </Empty>
            ) : (
              filteredGroups.map((group) => (
                <div key={group.workspace_id} style={{ marginBottom: 12 }}>
                  <Typography.Text
                    type="secondary"
                    style={{
                      fontSize: 12,
                      display: "block",
                      padding: "4px 6px",
                      fontWeight: 600,
                    }}
                  >
                    {group.workspace_name} ({group.sessions.length})
                  </Typography.Text>
                  <Space
                    direction="vertical"
                    size={4}
                    style={{ width: "100%" }}
                  >
                    {group.sessions.map((session) => {
                      const selected =
                        activeEntry?.session.agent_id === session.agent_id;
                      const preview =
                        session.live_draft_preview ||
                        session.last_message_preview;
                      return (
                        <Button
                          key={session.agent_id}
                          type={selected ? "primary" : "text"}
                          ghost={selected}
                          block
                          onClick={() => handleSelect(session)}
                          style={{
                            height: "auto",
                            padding: "8px 10px",
                            textAlign: "left",
                            justifyContent: "flex-start",
                          }}
                        >
                          <div style={{ width: "100%", minWidth: 0 }}>
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 6,
                              }}
                            >
                              <Typography.Text strong ellipsis>
                                {session.name}
                              </Typography.Text>
                              <Tag
                                color={SESSION_STATUS_TAG_COLOR[session.status]}
                                style={{ marginInlineEnd: 0 }}
                              >
                                {statusLabel(session.status)}
                              </Tag>
                            </div>
                            <Typography.Text
                              type="secondary"
                              ellipsis
                              style={{ fontSize: 12, display: "block" }}
                            >
                              {preview || session.engine}
                            </Typography.Text>
                          </div>
                        </Button>
                      );
                    })}
                  </Space>
                </div>
              ))
            )}
          </div>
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
          ) : !activeEntry || !sessionChatHost ? (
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
                description={
                  missingRouteTarget
                    ? t("workspaceSessions.unavailable", "此会话暂时无法打开")
                    : t(
                        "workspaceSessions.selectHint",
                        "从左侧选择一个本地智能体查看最近消息",
                      )
                }
              />
            </div>
          ) : (
            <>
              <SessionDetailHeader
                group={activeEntry.group}
                session={activeEntry.session}
                activeThreadId={activeThreadId}
                narrow={narrow}
                busy={busyAgentId === activeEntry.session.agent_id}
                cancelling={cancellingAgentId === activeEntry.session.agent_id}
                statusLabel={statusLabel}
                onBack={() => setMobileDetailOpen(false)}
                onOpenWorkspace={handleOpenWorkspace}
                onSelectThread={(tid) =>
                  navigate(
                    `/sessions/${encodeURIComponent(
                      activeEntry.session.agent_id,
                    )}/${encodeURIComponent(tid)}`,
                    { replace: true },
                  )
                }
                onCancelTurn={(session) => void handleCancelTurn(session)}
                onToggleRun={(session) => void handleToggleRun(session)}
              />

              <div
                data-testid="session-live-stream-host"
                style={{
                  flex: 1,
                  minHeight: 0,
                  display: "flex",
                  flexDirection: "column",
                  overflow: "hidden",
                }}
              >
                <ChatRouteContext.Provider value={sessionChatHost}>
                  <ChatPage
                    key={activeEntry.session.agent_id}
                    routeParams={{
                      agentId: activeEntry.session.agent_id,
                      threadId: activeThreadId,
                    }}
                  />
                </ChatRouteContext.Provider>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
