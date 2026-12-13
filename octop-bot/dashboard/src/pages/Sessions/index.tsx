import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Button,
  Empty,
  Input,
  Popconfirm,
  Segmented,
  Space,
  Spin,
  Tag,
  Typography,
} from "antd";
import {
  ArrowLeft,
  FolderOpen,
  MessageSquare,
  Play,
  RefreshCw,
  Square,
  TerminalSquare,
} from "lucide-react";
import {
  workspaceSessionsApi,
  type WorkspaceAgentSession,
  type WorkspaceSessionGroup,
  type WorkspaceSessionsOverview,
} from "../../api/modules/workspaceSessions";
import { apiErrorMessage } from "../../utils/apiError";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { useIsMobile } from "../../hooks/useIsMobile";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { message } from "../../utils/antdMessage";
import chatStyles from "../Chat/index.module.less";

const STATUS_TAG_COLOR: Record<WorkspaceAgentSession["status"], string> = {
  running: "success",
  idle: "processing",
  stopped: "default",
};

/**
 * Execution-layer Sessions view: manages local workspace agents (excluding the
 * personal assistant) grouped by workspace, without any approval controls.
 */
export default function SessionsPage() {
  const { t } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const navigate = useNavigate();
  const { agentId: routeAgentId } = useParams<{ agentId?: string }>();
  const timeZone = useServerTimezone();
  const narrow = useIsMobile();

  const [overview, setOverview] = useState<WorkspaceSessionsOverview | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "running">("all");
  const [query, setQuery] = useState("");
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(
    routeAgentId ?? null,
  );
  const [mobileDetailOpen, setMobileDetailOpen] = useState(
    Boolean(routeAgentId),
  );
  const [busyAgentId, setBusyAgentId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await workspaceSessionsApi.list(statusFilter);
      setOverview(data);
    } catch (err) {
      setError(
        apiErrorMessage(
          err,
          tRef.current(
            "workspaceSessions.loadFailed",
            "未能加载工作区智能体会话",
          ),
          tRef.current,
        ),
      );
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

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
                item.last_message_preview.toLowerCase().includes(q),
            );
        return { ...group, sessions };
      })
      .filter((group) => group.sessions.length > 0);
  }, [overview, query]);

  const flatEntries = useMemo(
    () =>
      filteredGroups.flatMap((group) =>
        group.sessions.map((session) => ({ group, session })),
      ),
    [filteredGroups],
  );

  const activeEntry = useMemo(() => {
    if (flatEntries.length === 0) return null;
    return (
      flatEntries.find((entry) => entry.session.agent_id === selectedAgentId) ??
      flatEntries[0]
    );
  }, [flatEntries, selectedAgentId]);

  const handleSelect = (agentId: string) => {
    setSelectedAgentId(agentId);
    setMobileDetailOpen(true);
    navigate(`/sessions/${encodeURIComponent(agentId)}`, { replace: true });
  };

  const handleToggleRun = async (session: WorkspaceAgentSession) => {
    setBusyAgentId(session.agent_id);
    try {
      const updated =
        session.status === "stopped"
          ? await workspaceSessionsApi.start(session.agent_id)
          : await workspaceSessionsApi.stop(session.agent_id);
      setOverview((prev) => {
        if (!prev) return prev;
        let runningTotal = 0;
        const workspaces = prev.workspaces.map((group) => {
          const sessions = group.sessions.map((item) =>
            item.agent_id === updated.agent_id ? updated : item,
          );
          const runningCount = sessions.filter(
            (item) => item.status === "running",
          ).length;
          runningTotal += runningCount;
          return { ...group, sessions, running_count: runningCount };
        });
        return { ...prev, workspaces, running_sessions: runningTotal };
      });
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
          t("workspaceSessions.actionFailed", "操作会话智能体失败"),
          t,
        ),
      );
    } finally {
      setBusyAgentId(null);
    }
  };

  const openDirectChat = (session: WorkspaceAgentSession) => {
    const path = session.active_thread_id
      ? `/chat/${encodeURIComponent(session.agent_id)}/${encodeURIComponent(
          session.active_thread_id,
        )}`
      : `/chat/${encodeURIComponent(session.agent_id)}`;
    navigate(path);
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
                      return (
                        <Button
                          key={session.agent_id}
                          type={selected ? "primary" : "text"}
                          ghost={selected}
                          block
                          onClick={() => handleSelect(session.agent_id)}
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
                                color={STATUS_TAG_COLOR[session.status]}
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
                              {session.engine}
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
          ) : !activeEntry ? (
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
                  "workspaceSessions.selectHint",
                  "从左侧选择一个本地智能体查看最近消息",
                )}
              />
            </div>
          ) : (
            <>
              <header
                style={{
                  padding: "12px 20px",
                  borderBottom: "1px solid var(--fn-border-primary)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  flexWrap: "wrap",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <Space size={8} wrap>
                    {narrow && (
                      <Button
                        size="small"
                        type="text"
                        icon={<ArrowLeft size={14} />}
                        onClick={() => setMobileDetailOpen(false)}
                      >
                        {t("workspaceSessions.backToList", "返回会话")}
                      </Button>
                    )}
                    <TerminalSquare size={16} />
                    <Typography.Text strong style={{ fontSize: 15 }}>
                      {activeEntry.session.name}
                    </Typography.Text>
                    <Tag color={STATUS_TAG_COLOR[activeEntry.session.status]}>
                      {statusLabel(activeEntry.session.status)}
                    </Tag>
                    <Tag>{activeEntry.session.engine}</Tag>
                  </Space>
                  <Typography.Text
                    type="secondary"
                    style={{
                      display: "block",
                      fontSize: 12,
                      marginTop: 2,
                      overflowWrap: "anywhere",
                    }}
                  >
                    {activeEntry.group.workspace_path}
                    {activeEntry.group.branch
                      ? ` · ${activeEntry.group.branch}`
                      : ""}
                  </Typography.Text>
                </div>
                <Space wrap>
                  <Button
                    size="small"
                    icon={<FolderOpen size={14} />}
                    onClick={() =>
                      navigate(
                        `/workspaces/${encodeURIComponent(
                          activeEntry.group.workspace_id,
                        )}`,
                      )
                    }
                  >
                    {t("workspaceSessions.openWorkspace", "打开工作区")}
                  </Button>
                  <Button
                    size="small"
                    icon={<MessageSquare size={14} />}
                    onClick={() => openDirectChat(activeEntry.session)}
                  >
                    {activeEntry.session.active_thread_id
                      ? t("workspaceSessions.joinSession", "加入会话")
                      : t("workspaceSessions.openStream", "打开对话")}
                  </Button>
                  {activeEntry.session.status === "stopped" ? (
                    <Button
                      size="small"
                      type="primary"
                      loading={busyAgentId === activeEntry.session.agent_id}
                      icon={<Play size={14} />}
                      onClick={() => void handleToggleRun(activeEntry.session)}
                    >
                      {t("workspaceSessions.start", "启动")}
                    </Button>
                  ) : (
                    <Popconfirm
                      title={t("workspaceSessions.confirmStop", {
                        name: activeEntry.session.name,
                        defaultValue: `停止 ${activeEntry.session.name}？`,
                      })}
                      okText={t("workspaceSessions.stop", "停止智能体")}
                      okButtonProps={{ danger: true }}
                      onConfirm={() =>
                        void handleToggleRun(activeEntry.session)
                      }
                    >
                      <Button
                        size="small"
                        danger
                        loading={busyAgentId === activeEntry.session.agent_id}
                        icon={<Square size={14} />}
                      >
                        {t("workspaceSessions.stop", "停止智能体")}
                      </Button>
                    </Popconfirm>
                  )}
                </Space>
              </header>

              <div style={{ flex: 1, overflowY: "auto", padding: 24 }}>
                <div
                  style={{
                    width: "100%",
                    maxWidth: 780,
                    padding: 16,
                    borderRadius: 10,
                    border: "1px solid var(--fn-border-primary)",
                    background: "var(--fn-bg-primary)",
                  }}
                >
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t("workspaceSessions.latestSync", "最近消息")}
                    {activeEntry.session.updated_at
                      ? ` · ${formatServerDateTime(
                          activeEntry.session.updated_at * 1000,
                          timeZone,
                        )}`
                      : ""}
                  </Typography.Text>
                  <Typography.Paragraph
                    style={{ marginTop: 8, marginBottom: 0 }}
                  >
                    {activeEntry.session.last_message_preview ||
                      t("workspaceSessions.noPreview", "暂无消息")}
                  </Typography.Paragraph>
                </div>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
