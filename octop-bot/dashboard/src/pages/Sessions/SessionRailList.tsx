import { useTranslation } from "react-i18next";
import { Button, Empty, Space, Spin, Tag, Typography } from "antd";
import { Plus } from "lucide-react";
import type { StandaloneWorkspaceItem } from "../../api/modules/workspaces";
import type {
  WorkspaceAgentSession,
  WorkspaceSessionGroup,
} from "../../api/modules/workspaceSessions";
import { SESSION_STATUS_TAG_COLOR } from "./SessionDetailHeader";

interface Props {
  loading: boolean;
  hasOverview: boolean;
  hasQuery: boolean;
  statusFilter: "all" | "running";
  filteredGroups: WorkspaceSessionGroup[];
  unassignedWorkspaces: StandaloneWorkspaceItem[];
  activeAgentId?: string | null;
  statusLabel: (status: WorkspaceAgentSession["status"]) => string;
  onSelectSession: (session: WorkspaceAgentSession) => void;
  onClearSearch: () => void;
  onShowAll: () => void;
  onOpenCreate: (workspaceId: string | null) => void;
}

export function SessionRailList({
  loading,
  hasOverview,
  hasQuery,
  statusFilter,
  filteredGroups,
  unassignedWorkspaces,
  activeAgentId,
  statusLabel,
  onSelectSession,
  onClearSearch,
  onShowAll,
  onOpenCreate,
}: Props) {
  const { t } = useTranslation();

  if (loading && !hasOverview) {
    return (
      <div style={{ padding: 24, textAlign: "center" }}>
        <Spin size="small" />
      </div>
    );
  }

  if (filteredGroups.length === 0 && unassignedWorkspaces.length === 0) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={
          hasQuery
            ? t("workspaceSessions.emptySearch", "未找到匹配的工作区或智能体")
            : statusFilter === "running"
            ? t("workspaceSessions.emptyRunning", "没有正在运行的智能体")
            : t("workspaceSessions.empty", "暂无本地智能体")
        }
      >
        {hasQuery ? (
          <Button size="small" onClick={onClearSearch}>
            {t("workspaceSessions.clearSearch", "清除搜索")}
          </Button>
        ) : statusFilter === "running" ? (
          <Button size="small" onClick={onShowAll}>
            {t("workspaceSessions.showAll", "查看全部")}
          </Button>
        ) : (
          <Button
            size="small"
            type="primary"
            icon={<Plus size={12} />}
            onClick={() => onOpenCreate(null)}
          >
            {t("workspaceSessions.createAgent", "新建智能体")}
          </Button>
        )}
      </Empty>
    );
  }

  return (
    <>
      {filteredGroups.map((group) => (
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
          <Space direction="vertical" size={4} style={{ width: "100%" }}>
            {group.sessions.map((session) => {
              const selected = activeAgentId === session.agent_id;
              const preview =
                session.live_draft_preview || session.last_message_preview;
              return (
                <Button
                  key={session.agent_id}
                  type={selected ? "primary" : "text"}
                  ghost={selected}
                  block
                  onClick={() => onSelectSession(session)}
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
      ))}

      {unassignedWorkspaces.length > 0 && (
        <div style={{ marginTop: filteredGroups.length > 0 ? 12 : 0 }}>
          <Typography.Text
            type="secondary"
            style={{
              fontSize: 12,
              display: "block",
              padding: "4px 6px",
              fontWeight: 600,
            }}
          >
            {t("workspaceSessions.availableWorkspaces", "可新建智能体的工作区")}
          </Typography.Text>
          <Space direction="vertical" size={6} style={{ width: "100%" }}>
            {unassignedWorkspaces.map((ws) => (
              <div
                key={ws.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "6px 8px",
                  borderRadius: 8,
                  border: "1px dashed var(--fn-border-primary)",
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <Typography.Text strong ellipsis style={{ display: "block" }}>
                    {ws.name}
                  </Typography.Text>
                  <Typography.Text
                    type="secondary"
                    ellipsis
                    style={{ fontSize: 12, display: "block" }}
                  >
                    {ws.display_path}
                    {ws.branch ? ` · ${ws.branch}` : ""}
                  </Typography.Text>
                </div>
                <Button
                  size="small"
                  icon={<Plus size={12} />}
                  data-testid={`start-workspace-agent-${ws.id}`}
                  onClick={() => onOpenCreate(ws.id)}
                >
                  {t("workspaceSessions.startInWorkspace", "新建智能体")}
                </Button>
              </div>
            ))}
          </Space>
        </div>
      )}
    </>
  );
}
