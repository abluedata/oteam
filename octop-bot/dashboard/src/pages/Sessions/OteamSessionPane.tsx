import { useSessionVisible } from "./sessionVisibility";
import { useMemo, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type {
  LocalSessionSummary,
  LocalSessionWorkspaceGroup,
} from "../../api/modules/localSessions";
import {
  workspaceSessionsApi,
  type WorkspaceAgentSession,
  type WorkspaceSessionGroup,
} from "../../api/modules/workspaceSessions";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "../../utils/antdMessage";
import ChatPage from "../Chat";
import { ChatRouteContext } from "../Chat/ChatRouteContext";
import { ExternalSessionHeader } from "./ExternalSessionHeader";
import { SessionDetailHeader } from "./SessionDetailHeader";
import {
  SESSION_SCROLL_EVENT,
  type SessionScrollDetail,
} from "./SessionMoreActionsPopover";

interface Props {
  agentId: string;
  threadId?: string;
  primary: LocalSessionSummary | null;
  allSessions: LocalSessionSummary[];
  workspaces: LocalSessionWorkspaceGroup[];
  narrow: boolean;
  paneCount?: number;
  isActivePane?: boolean;
  isLastPane?: boolean;
  canSplit?: boolean;
  onBack: () => void;
  onOpenWorkspace: (workspaceId: string) => void;
  onSelectThread: (threadId: string) => void;
  onMaximizePane?: () => void;
  onSplitNew?: () => void;
  onClosePane?: () => void;
  onRefresh: () => void;
}

export function OteamSessionPane({
  agentId,
  threadId,
  primary,
  allSessions,
  workspaces,
  narrow,
  paneCount = 1,
  isActivePane = true,
  isLastPane = true,
  canSplit = false,
  onBack,
  onOpenWorkspace,
  onSelectThread,
  onMaximizePane,
  onSplitNew,
  onClosePane,
  onRefresh,
}: Props) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const payload = useMemo<{
    group: WorkspaceSessionGroup;
    session: WorkspaceAgentSession;
  }>(() => {
    const siblingSessions = allSessions.filter(
      (s) => s.provider === "oteam" && s.agent_id === agentId,
    );
    const wsGroup = workspaces.find(
      (g) => g.workspace_id === primary?.workspace_id,
    );
    const agentSession: WorkspaceAgentSession = {
      agent_id: agentId,
      name: primary?.title || primary?.provider_label || "Oteam",
      engine: primary?.model || "oteam",
      source: "managed",
      status: primary?.status ?? "idle",
      active_thread_id: threadId ?? primary?.thread_id ?? null,
      active_thread_title: primary?.title ?? "",
      is_turn_active: Boolean(primary?.is_turn_active),
      live_draft_preview: primary?.live_draft_preview ?? "",
      recent_threads: siblingSessions
        .filter((s) => Boolean(s.thread_id))
        .map((s) => ({
          thread_id: s.thread_id as string,
          title: s.title,
          is_active: s.thread_id === (threadId ?? primary?.thread_id),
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
  }, [agentId, allSessions, primary, threadId, workspaces]);

  const visible = useSessionVisible();
  const chatHost = useMemo(
    () => ({
      basePath: "/sessions",
      subscribeTurnJump: (id: string, jump: (messageId: string) => void) => {
        const handleJump = (event: Event) => {
          const detail = (event as CustomEvent<SessionScrollDetail>).detail;
          if (id === threadId && detail?.sessionKey === primary?.session_key) {
            jump(detail.messageId);
          }
        };
        window.addEventListener(SESSION_SCROLL_EVENT, handleJump);
        return () =>
          window.removeEventListener(SESSION_SCROLL_EVENT, handleJump);
      },
      recipient: {
        id: agentId,
        name: primary?.workspace_name || primary?.title || "Oteam",
      },
    }),
    [
      agentId,
      threadId,
      primary?.session_key,
      primary?.title,
      primary?.workspace_name,
    ],
  );

  const statusLabel = (status: WorkspaceAgentSession["status"]) => {
    if (status === "running")
      return t("workspaceSessions.statusRunning", "运行中");
    if (status === "idle") return t("workspaceSessions.statusIdle", "待命中");
    return t("workspaceSessions.statusStopped", "已停止");
  };

  const handleToggleRun = async (agentSession: WorkspaceAgentSession) => {
    setBusy(true);
    try {
      const updated =
        agentSession.status === "stopped"
          ? await workspaceSessionsApi.start(agentSession.agent_id)
          : await workspaceSessionsApi.stop(agentSession.agent_id);
      onRefresh();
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
      setBusy(false);
    }
  };

  const handleCancelTurn = async (agentSession: WorkspaceAgentSession) => {
    setCancelling(true);
    try {
      await workspaceSessionsApi.cancel(
        agentSession.agent_id,
        threadId ?? agentSession.active_thread_id,
      );
      onRefresh();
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
      setCancelling(false);
    }
  };

  const isSplit = paneCount > 1;
  const directWorkspace = Boolean(
    payload.group.workspace_id &&
      !payload.group.workspace_id.startsWith("local-"),
  );

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        height: "100%",
      }}
    >
      {isSplit ? (
        <ExternalSessionHeader
          mode="session"
          session={primary}
          workspaces={workspaces}
          title={payload.session.name}
          workspaceId={payload.group.workspace_id}
          workspaceName={payload.group.workspace_name}
          directWorkspace={directWorkspace}
          isRunning={payload.session.status === "running"}
          showCancel={Boolean(payload.session.is_turn_active)}
          cancelling={cancelling}
          narrow={narrow}
          paneCount={paneCount}
          isActivePane={isActivePane}
          isLastPane={isLastPane}
          canSplit={canSplit}
          onBack={onBack}
          onCancel={() => void handleCancelTurn(payload.session)}
          onOpenWorkspace={onOpenWorkspace}
          onMaximizePane={onMaximizePane}
          onSplitNew={onSplitNew}
          onClosePane={onClosePane}
        />
      ) : (
        <SessionDetailHeader
          group={payload.group}
          session={payload.session}
          activeThreadId={threadId}
          narrow={narrow}
          busy={busy}
          cancelling={cancelling}
          statusLabel={statusLabel}
          onBack={onBack}
          onOpenWorkspace={onOpenWorkspace}
          onSelectThread={onSelectThread}
          onCancelTurn={(s) => void handleCancelTurn(s)}
          onToggleRun={(s) => void handleToggleRun(s)}
        />
      )}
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
          } as CSSProperties
        }
      >
        <ChatRouteContext.Provider value={chatHost}>
          <ChatPage
            isVisible={visible}
            key={agentId}
            routeParams={{ agentId, threadId }}
          />
        </ChatRouteContext.Provider>
      </div>
    </div>
  );
}
