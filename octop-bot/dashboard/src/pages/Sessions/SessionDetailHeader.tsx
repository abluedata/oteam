import { useTranslation } from "react-i18next";
import { Button, Popconfirm, Select, Space, Tag, Typography } from "antd";
import {
  ArrowLeft,
  FolderOpen,
  OctagonX,
  Play,
  Square,
  TerminalSquare,
} from "lucide-react";
import type {
  WorkspaceAgentSession,
  WorkspaceSessionGroup,
} from "../../api/modules/workspaceSessions";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { formatServerDateTime } from "../../utils/formatMessageTime";

export const SESSION_STATUS_TAG_COLOR: Record<
  WorkspaceAgentSession["status"],
  string
> = {
  running: "success",
  idle: "processing",
  stopped: "default",
};

interface Props {
  group: WorkspaceSessionGroup;
  session: WorkspaceAgentSession;
  activeThreadId?: string;
  narrow: boolean;
  busy: boolean;
  cancelling: boolean;
  statusLabel: (status: WorkspaceAgentSession["status"]) => string;
  onBack: () => void;
  onOpenWorkspace: (workspaceId: string) => void;
  onSelectThread: (threadId: string) => void;
  onCancelTurn: (session: WorkspaceAgentSession) => void;
  onToggleRun: (session: WorkspaceAgentSession) => void;
}

/**
 * Execution-layer session header: thread switch, per-thread turn cancel,
 * workspace jump, and agent start/stop controls — strictly zero approval controls.
 */
export function SessionDetailHeader({
  group,
  session,
  activeThreadId,
  narrow,
  busy,
  cancelling,
  statusLabel,
  onBack,
  onOpenWorkspace,
  onSelectThread,
  onCancelTurn,
  onToggleRun,
}: Props) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  const threads = session.recent_threads ?? [];
  const effectiveThreadId =
    activeThreadId ?? session.active_thread_id ?? undefined;
  const viewedThread = effectiveThreadId
    ? threads.find((th) => th.thread_id === effectiveThreadId)
    : undefined;
  const showTurnCancel = viewedThread
    ? Boolean(viewedThread.is_turn_active)
    : Boolean(session.is_turn_active);
  const directWorkspace = Boolean(
    group.workspace_id && !group.workspace_id.startsWith("local-"),
  );

  return (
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
      <div style={{ minWidth: 0 }}>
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
          <TerminalSquare size={16} />
          <Typography.Text strong style={{ fontSize: 15 }}>
            {session.name}
          </Typography.Text>
          <Tag color={SESSION_STATUS_TAG_COLOR[session.status]}>
            {statusLabel(session.status)}
          </Tag>
          <Tag>{session.engine}</Tag>
          {threads.length > 1 && (
            <Select
              size="small"
              style={{ minWidth: 160, maxWidth: 240 }}
              aria-label={t("workspaceSessions.switchThread", "切换会话")}
              value={effectiveThreadId}
              onChange={onSelectThread}
              options={threads.map((th) => {
                const untitled = th.updated_at
                  ? `${t(
                      "workspaceSessions.untitledSession",
                      "未命名会话",
                    )} · ${formatServerDateTime(
                      th.updated_at * 1000,
                      timeZone,
                    )}`
                  : t("workspaceSessions.untitledSession", "未命名会话");
                return {
                  value: th.thread_id,
                  label: th.title || untitled,
                };
              })}
            />
          )}
          {showTurnCancel && (
            <Button
              size="small"
              icon={<OctagonX size={14} />}
              loading={cancelling}
              onClick={() => onCancelTurn(session)}
            >
              {t("workspaceSessions.cancelTurn", "中断本次输出")}
            </Button>
          )}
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
          {group.workspace_path}
          {group.branch ? ` · ${group.branch}` : ""}
        </Typography.Text>
      </div>
      <Space wrap>
        <Button
          size="small"
          icon={<FolderOpen size={14} />}
          onClick={() => onOpenWorkspace(group.workspace_id)}
        >
          {directWorkspace
            ? t("workspaceSessions.openWorkspace", "打开工作区")
            : t("workspaceSessions.openWorkspaceList", "查看工作区列表")}
        </Button>
        {session.status === "stopped" ? (
          <Button
            size="small"
            type="primary"
            loading={busy}
            icon={<Play size={14} />}
            onClick={() => onToggleRun(session)}
          >
            {t("workspaceSessions.start", "启动智能体")}
          </Button>
        ) : (
          <Popconfirm
            title={t("workspaceSessions.confirmStop", {
              name: session.name,
              defaultValue: `停止 ${session.name}？`,
            })}
            okText={t("workspaceSessions.stop", "停止智能体")}
            okButtonProps={{ danger: true }}
            onConfirm={() => onToggleRun(session)}
          >
            <Button
              size="small"
              danger
              loading={busy}
              icon={<Square size={14} />}
            >
              {t("workspaceSessions.stop", "停止智能体")}
            </Button>
          </Popconfirm>
        )}
      </Space>
    </header>
  );
}
