import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Button,
  Empty,
  Input,
  Segmented,
  Space,
  Typography,
} from "antd";
import { FolderOpen, Plus, RefreshCw } from "lucide-react";
import {
  workspacesApi,
  type StandaloneWorkspaceItem,
} from "../../api/modules/workspaces";
import {
  workspaceSessionsApi,
  type WorkspaceAgentSession,
  type WorkspaceSessionGroup,
} from "../../api/modules/workspaceSessions";
import { useAgent } from "../../context/AgentContext";
import { apiErrorMessage } from "../../utils/apiError";
import { useIsMobile } from "../../hooks/useIsMobile";
import { message } from "../../utils/antdMessage";
import ChatPage from "../Chat";
import { ChatRouteContext } from "../Chat/ChatRouteContext";
import chatStyles from "../Chat/index.module.less";
import { CreateWorkspaceAgentModal } from "./CreateWorkspaceAgentModal";
import { SessionDetailHeader } from "./SessionDetailHeader";
import { SessionRailList } from "./SessionRailList";
import { useWorkspaceSessionsStream } from "./useWorkspaceSessionsStream";

/**
 * Execution-layer Sessions view: groups local workspace agents (excluding the
 * personal assistant) on the left and embeds their live execution stream for
 * direct observation and intervention on the right — zero approval controls.
 */
export default function SessionsPage() {
  const { t } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const navigate = useNavigate();
  const { refresh: refreshAgents } = useAgent();
  const [searchParams, setSearchParams] = useSearchParams();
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
  const [registeredWorkspaces, setRegisteredWorkspaces] = useState<
    StandaloneWorkspaceItem[]
  >([]);
  const [workspacesLoading, setWorkspacesLoading] = useState(true);
  const [workspacesError, setWorkspacesError] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [createWorkspaceId, setCreateWorkspaceId] = useState<string | null>(
    null,
  );

  const { overview, loading, error, load, applyUpdatedSession } =
    useWorkspaceSessionsStream(statusFilter);

  const loadWorkspaces = useCallback(async () => {
    setWorkspacesLoading(true);
    setWorkspacesError("");
    try {
      const res = await workspacesApi.list();
      setRegisteredWorkspaces(res.items ?? []);
    } catch (err) {
      setWorkspacesError(
        apiErrorMessage(
          err,
          tRef.current(
            "workspaceSessions.loadWorkspacesFailed",
            "工作区加载失败",
          ),
          tRef.current,
        ),
      );
    } finally {
      setWorkspacesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWorkspaces();
  }, [loadWorkspaces]);

  useEffect(() => {
    if (searchParams.get("create") !== "1") return;
    setCreateWorkspaceId(null);
    setCreateOpen(true);
    const next = new URLSearchParams(searchParams);
    next.delete("create");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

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

  const unassignedWorkspaces = useMemo(() => {
    if (statusFilter !== "all") return [];
    const activeIds = new Set(
      (overview?.workspaces ?? []).map((g) => g.workspace_id),
    );
    const q = query.trim().toLowerCase();
    return registeredWorkspaces
      .filter((ws) => ws.exists && !activeIds.has(ws.id))
      .filter(
        (ws) =>
          !q ||
          ws.name.toLowerCase().includes(q) ||
          ws.display_path.toLowerCase().includes(q),
      )
      .sort((a, b) => Number(a.id === "default") - Number(b.id === "default"));
  }, [overview?.workspaces, query, registeredWorkspaces, statusFilter]);

  const openCreateModal = (workspaceId: string | null = null) => {
    setCreateWorkspaceId(workspaceId);
    setCreateOpen(true);
  };

  const handleAgentCreated = async (agentId: string) => {
    setStatusFilter("all");
    setSelectedAgentId(agentId);
    setMobileDetailOpen(true);
    await Promise.all([refreshAgents({ force: true }), load()]);
    navigate(`/sessions/${encodeURIComponent(agentId)}`, { replace: true });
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
            <Space size={4}>
              <Button
                size="small"
                type="primary"
                icon={<Plus size={14} />}
                data-testid="sessions-create-agent-btn"
                onClick={() => openCreateModal(null)}
              >
                {t("workspaceSessions.createAgent", "新建智能体")}
              </Button>
              <Button
                size="small"
                type="text"
                icon={<RefreshCw size={14} />}
                loading={loading}
                onClick={() => {
                  void load();
                  void loadWorkspaces();
                }}
                aria-label={t("common.refresh", "刷新")}
              />
            </Space>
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
            <SessionRailList
              loading={loading}
              hasOverview={Boolean(overview)}
              hasQuery={hasQuery}
              statusFilter={statusFilter}
              filteredGroups={filteredGroups}
              unassignedWorkspaces={unassignedWorkspaces}
              activeAgentId={activeEntry?.session.agent_id}
              statusLabel={statusLabel}
              onSelectSession={handleSelect}
              onClearSearch={() => setQuery("")}
              onShowAll={() => setStatusFilter("all")}
              onOpenCreate={openCreateModal}
            />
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
                    : allEntries.length === 0
                    ? t(
                        "workspaceSessions.emptyDetailHint",
                        "选择一个工作区，新建智能体后即可开始对话。",
                      )
                    : t(
                        "workspaceSessions.selectHint",
                        "从左侧选择一个本地智能体查看最近消息",
                      )
                }
              >
                {missingRouteTarget ? (
                  <Button size="small" onClick={() => void load()}>
                    {t("common.retry", "重试")}
                  </Button>
                ) : allEntries.length === 0 ? (
                  registeredWorkspaces.some((ws) => ws.exists) ? (
                    <Space wrap>
                      <Button
                        type="primary"
                        icon={<Plus size={14} />}
                        onClick={() => openCreateModal(null)}
                      >
                        {t(
                          "workspaceSessions.createModalTitle",
                          "新建工作区智能体",
                        )}
                      </Button>
                      <Button
                        icon={<FolderOpen size={14} />}
                        onClick={() => navigate("/workspaces")}
                      >
                        {t("workspaceSessions.manageWorkspaces", "管理工作区")}
                      </Button>
                    </Space>
                  ) : (
                    <Button
                      type="primary"
                      icon={<FolderOpen size={14} />}
                      onClick={() => navigate("/workspaces")}
                    >
                      {t("workspaceSessions.addWorkspace", "添加工作区")}
                    </Button>
                  )
                ) : null}
              </Empty>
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
      <CreateWorkspaceAgentModal
        open={createOpen}
        workspaces={registeredWorkspaces}
        workspacesLoading={workspacesLoading}
        workspacesError={workspacesError}
        initialWorkspaceId={createWorkspaceId}
        onRetryWorkspaces={() => void loadWorkspaces()}
        onClose={() => setCreateOpen(false)}
        onOpenWorkspaces={() => navigate("/workspaces")}
        onCreated={handleAgentCreated}
      />
    </div>
  );
}
