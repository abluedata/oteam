import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { Badge, Button, Dropdown, Space, Tooltip, type MenuProps } from "antd";
import { Send, TerminalSquare } from "lucide-react";
import { message as antMessage } from "@/utils/antdMessage";
import {
  organizationMessagesApi,
  type DispatchedSessionAgent,
  type LinkedTaskMessage,
} from "../../../api/modules/organizationMessages";
import {
  workspaceSessionsApi,
  type WorkspaceSessionsOverview,
} from "../../../api/modules/workspaceSessions";
import { apiErrorMessage } from "../../../utils/apiError";

const AGENT_BADGE_STATUS: Record<
  DispatchedSessionAgent["status"],
  "processing" | "success" | "default"
> = {
  running: "processing",
  idle: "success",
  stopped: "default",
};

interface Props {
  item: LinkedTaskMessage;
  canDispatch: boolean;
  onTaskUpdated?: (updated: LinkedTaskMessage) => void;
}

/**
 * Click-through status capsules for workspace session agents executing a
 * published task message, plus an optional workspace-agent dispatch menu.
 */
export function TaskSessionAgentPills({
  item,
  canDispatch,
  onTaskUpdated,
}: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [dispatching, setDispatching] = useState(false);
  const [sessionsCache, setSessionsCache] =
    useState<WorkspaceSessionsOverview | null>(null);
  const [loadingAgents, setLoadingAgents] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  const dispatched = item.dispatched_agents ?? [];
  const legacyAgentId =
    dispatched.length === 0 && item.agent_id && item.agent_id !== "main"
      ? item.agent_id
      : null;

  const statusText = (status: DispatchedSessionAgent["status"]) => {
    if (status === "running")
      return t("workspaceSessions.statusRunning", "运行中");
    if (status === "idle") return t("workspaceSessions.statusIdle", "待命中");
    return t("workspaceSessions.statusStopped", "已停止");
  };

  const openAgentSession = (agentId: string, threadId?: string | null) => {
    const path = threadId
      ? `/sessions/${encodeURIComponent(agentId)}/${encodeURIComponent(
          threadId,
        )}`
      : `/sessions/${encodeURIComponent(agentId)}`;
    navigate(path);
  };

  const fetchAgents = () => {
    if (loadingAgents) return;
    setLoadingAgents(true);
    setLoadFailed(false);
    void workspaceSessionsApi
      .list("all")
      .then((data) => setSessionsCache(data))
      .catch(() => setLoadFailed(true))
      .finally(() => setLoadingAgents(false));
  };

  const handleDispatch = async (agentId?: string) => {
    setDispatching(true);
    try {
      const updated = await organizationMessagesApi.dispatch(item.group_id, {
        agent_id: agentId ?? null,
        source_kind: item.source_kind,
        source_id: item.source_id,
      });
      onTaskUpdated?.(updated);
      const pickedName =
        updated.dispatched_agents?.find(
          (a) => !agentId || a.agent_id === agentId,
        )?.name ?? updated.dispatched_agents?.[0]?.name;
      antMessage.success(
        pickedName
          ? t("chat.publishTask.dispatchedToToast", {
              name: pickedName,
              defaultValue: `已派给 ${pickedName}`,
            })
          : t("chat.publishTask.dispatchedToast", "已派给本地智能体"),
      );
    } catch (err) {
      antMessage.error(
        apiErrorMessage(
          err,
          t("chat.publishTask.dispatchFailed", "派任务失败，请重试"),
          t,
        ),
      );
    } finally {
      setDispatching(false);
    }
  };

  const handleMenuOpenChange = (open: boolean) => {
    if (!open || loadingAgents) return;
    fetchAgents();
  };

  const hasAvailableAgents = Boolean(
    sessionsCache?.workspaces.some((g) => g.sessions.length > 0),
  );
  const confirmedEmpty = Boolean(
    !loadingAgents && !loadFailed && sessionsCache && !hasAvailableAgents,
  );

  const manualItems: NonNullable<MenuProps["items"]> = loadingAgents
    ? [
        {
          key: "__loading__",
          disabled: true,
          label: t("chat.publishTask.loadingAgents", "正在加载智能体…"),
        },
      ]
    : loadFailed
    ? [
        {
          key: "__retry__",
          label: t("chat.publishTask.retryLoadAgents", "加载失败，重试"),
          onClick: () => fetchAgents(),
        },
      ]
    : hasAvailableAgents && sessionsCache
    ? sessionsCache.workspaces.flatMap((group) =>
        group.sessions.map((session) => ({
          key: session.agent_id,
          label: `${session.name} · ${group.workspace_name}（${statusText(
            session.status,
          )}）`,
          onClick: () => void handleDispatch(session.agent_id),
        })),
      )
    : confirmedEmpty
    ? [
        {
          key: "__empty__",
          disabled: true,
          label: t("chat.publishTask.noAgents", "暂无可派发的智能体"),
        },
        {
          key: "__create_agent__",
          label: t("chat.publishTask.goCreateAgent", "去会话页新建会话"),
          onClick: () => navigate("/sessions?create=1"),
        },
      ]
    : [];

  const menuItems: MenuProps["items"] = confirmedEmpty
    ? manualItems
    : [
        {
          key: "__auto__",
          label: t("chat.publishTask.dispatchAuto", "自动选一个智能体"),
          onClick: () => void handleDispatch(),
        },
        ...(manualItems.length
          ? [{ type: "divider" as const }, ...manualItems]
          : []),
      ];

  if (!dispatched.length && !legacyAgentId && !canDispatch) return null;

  return (
    <Space size={6} wrap>
      {dispatched.map((agent) => {
        const tooltip = [
          t("chat.publishTask.openSessionPrefix", "打开会话"),
          agent.workspace_name,
          agent.live_preview || "",
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <Tooltip key={agent.agent_id} title={tooltip}>
            <Button
              size="small"
              data-testid={`task-session-pill-${agent.agent_id}`}
              style={{
                borderRadius: 999,
                fontSize: 12,
                paddingInline: 8,
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
              }}
              onClick={() =>
                openAgentSession(agent.agent_id, agent.active_thread_id)
              }
            >
              <Badge status={AGENT_BADGE_STATUS[agent.status]} />
              <TerminalSquare size={12} />
              <span>
                {agent.name} · {statusText(agent.status)}
              </span>
            </Button>
          </Tooltip>
        );
      })}

      {legacyAgentId && (
        <Button
          size="small"
          data-testid={`task-session-pill-${legacyAgentId}`}
          style={{ borderRadius: 999, fontSize: 12, paddingInline: 8 }}
          icon={<TerminalSquare size={12} />}
          onClick={() => openAgentSession(legacyAgentId)}
        >
          {t("chat.publishTask.viewSession", "查看会话")}
        </Button>
      )}

      {canDispatch && (
        <Dropdown
          trigger={["click"]}
          menu={{ items: menuItems }}
          onOpenChange={handleMenuOpenChange}
        >
          <Button
            size="small"
            type="dashed"
            loading={dispatching}
            icon={<Send size={12} />}
            data-testid={`task-dispatch-btn-${item.group_id}`}
          >
            {t("chat.publishTask.dispatchAgent", "派给本地智能体")}
          </Button>
        </Dropdown>
      )}
    </Space>
  );
}
