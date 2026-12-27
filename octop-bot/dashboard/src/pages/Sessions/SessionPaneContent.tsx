import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Empty, Space, Spin } from "antd";
import { FolderOpen, Plus } from "lucide-react";
import type {
  LocalSessionEngineInfo,
  LocalSessionSummary,
  LocalSessionWorkspaceGroup,
} from "../../api/modules/localSessions";
import { ExternalSessionConversation } from "./ExternalSessionConversation";
import { OteamSessionPane } from "./OteamSessionPane";
import type { SessionPane } from "./useSessionPanes";
import type { CompanionDrawerTab } from "./useSessionWorkspaceState";
import styles from "./Sessions.module.less";

interface Props {
  pane: SessionPane;
  isLastPane: boolean;
  isActive: boolean;
  splitMode: boolean;
  visiblePaneCount: number;
  resolved: LocalSessionSummary | null;
  allSessions: LocalSessionSummary[];
  workspaces: LocalSessionWorkspaceGroup[];
  engines: LocalSessionEngineInfo[];
  loading: boolean;
  hasOverview: boolean;
  routeSessionKey?: string;
  routeAgentId?: string;
  routeThreadId?: string;
  narrow: boolean;
  canSplit: boolean;
  terminalMode?: boolean;
  activeWorkspaceId: string;
  changedCount: number;
  drawerOpen: boolean;
  onBack: () => void;
  onReload: () => Promise<boolean>;
  onOpenWorkspace: (workspaceId: string) => void;
  onSelectAppWorkspace?: () => void;
  onManageWorkspaces: () => void;
  onToggleDrawer: (paneId: string, tab?: CompanionDrawerTab) => void;
  onMaximizePane: (paneId: string) => void;
  onSplitNew: (workspaceId: string | null) => void;
  onSplitDown?: (workspaceId: string | null) => void;
  onNewTab?: () => void;
  onToggleTerminalMode?: () => void;
  onNewSession: () => void;
  onClosePane: (paneId: string) => void;
  onUpdatePaneWorkspace?: (paneId: string, workspaceId: string) => void;
  onSelectOteamThread: (paneId: string, agentId: string, tid: string) => void;
  onSessionOpened: (
    paneId: string,
    created: LocalSessionSummary,
  ) => void | Promise<void>;
  onSessionUpdated: (session: LocalSessionSummary) => void;
}

export function SessionPaneContent({
  pane,
  isLastPane,
  isActive,
  splitMode,
  visiblePaneCount,
  resolved: listed,
  allSessions,
  workspaces,
  engines,
  loading,
  hasOverview,
  routeSessionKey,
  routeAgentId,
  routeThreadId,
  narrow,
  canSplit,
  terminalMode = false,
  activeWorkspaceId,
  changedCount,
  drawerOpen,
  onBack,
  onReload,
  onOpenWorkspace,
  onSelectAppWorkspace,
  onManageWorkspaces,
  onToggleDrawer,
  onMaximizePane,
  onSplitNew,
  onSplitDown,
  onNewTab,
  onToggleTerminalMode,
  onNewSession,
  onClosePane,
  onUpdatePaneWorkspace,
  onSelectOteamThread,
  onSessionOpened,
  onSessionUpdated,
}: Props) {
  const { t } = useTranslation();
  // A direct link already identifies the transcript. The workspace scan can
  // finish later, without blocking the single-session request or repeating it.
  const openingKey =
    !hasOverview &&
    isActive &&
    routeSessionKey &&
    routeSessionKey === pane.sessionKey &&
    /^(codex|claude_code|antigravity|pi):.+/.test(routeSessionKey)
      ? routeSessionKey
      : null;
  const [opening, setOpening] = useState<LocalSessionSummary | null>(null);
  const resolved =
    listed ?? (opening?.session_key === openingKey ? opening : null);

  // Creating a session remounts the composer. Keep only this pane's first
  // live turn, including the transition from its pending key to a native ID.
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const firstTurnHere = Boolean(
    createdKey &&
      resolved?.is_turn_active &&
      resolved.can_cancel &&
      (createdKey === resolved.session_key ||
        createdKey === resolved.pending_session_key),
  );
  useEffect(() => {
    if (createdKey && !firstTurnHere && pane.mode === "session" && resolved) {
      setCreatedKey(null);
    }
  }, [createdKey, firstTurnHere, pane.mode, resolved]);

  const missingRoute = Boolean(
    pane.mode === "session" &&
      !loading &&
      hasOverview &&
      pane.sessionKey &&
      !(isActive && routeAgentId && !routeSessionKey) &&
      !resolved,
  );

  const oteamAgentId =
    pane.mode === "session" && resolved?.provider === "oteam"
      ? resolved.agent_id
      : pane.mode === "session" && isActive && routeAgentId && !routeSessionKey
      ? routeAgentId
      : null;
  const oteamThreadId =
    pane.mode === "session" && resolved?.provider === "oteam"
      ? resolved.thread_id ?? undefined
      : pane.mode === "session" && isActive && routeAgentId && !routeSessionKey
      ? routeThreadId
      : undefined;

  if (pane.mode === "new") {
    return (
      <ExternalSessionConversation
        key={pane.id}
        paneId={pane.id}
        mode="new"
        session={null}
        workspaces={workspaces}
        engines={engines}
        onRefreshAgents={onReload}
        initialWorkspaceId={pane.newWorkspaceId}
        onSelectAppWorkspace={onSelectAppWorkspace}
        narrow={narrow}
        paneCount={splitMode ? visiblePaneCount : 1}
        showHeader={splitMode}
        isActivePane={isActive}
        isLastPane={isLastPane && !drawerOpen}
        canSplit={canSplit}
        terminalMode={terminalMode}
        changedCount={isActive ? changedCount : 0}
        drawerOpen={drawerOpen}
        onBack={onBack}
        onOpenWorkspace={onOpenWorkspace}
        onToggleDrawer={(tab) => onToggleDrawer(pane.id, tab)}
        onMaximizePane={() => onMaximizePane(pane.id)}
        onSplitNew={() =>
          onSplitNew(pane.newWorkspaceId || activeWorkspaceId || null)
        }
        onSplitDown={onSplitDown ? () => onSplitDown(null) : undefined}
        onNewTab={onNewTab}
        onToggleTerminalMode={onToggleTerminalMode}
        onClosePane={() => onClosePane(pane.id)}
        onWorkspaceChange={(wsId) => onUpdatePaneWorkspace?.(pane.id, wsId)}
        onSessionOpened={(created) => {
          if (created.is_turn_active && created.can_cancel)
            setCreatedKey(created.session_key);
          return onSessionOpened(pane.id, created);
        }}
        onSessionUpdated={onSessionUpdated}
      />
    );
  }

  if (missingRoute) {
    return (
      <div key={pane.id} className={styles.paneFallback}>
        <Empty
          description={t("workspaceSessions.unavailable", "此会话暂时无法打开")}
        >
          <Button size="small" onClick={onReload}>
            {t("common.retry", "重试")}
          </Button>
        </Empty>
      </div>
    );
  }

  if (oteamAgentId) {
    return (
      <OteamSessionPane
        key={pane.id}
        agentId={oteamAgentId}
        threadId={oteamThreadId}
        primary={resolved}
        allSessions={allSessions}
        workspaces={workspaces}
        narrow={narrow}
        paneCount={splitMode ? visiblePaneCount : 1}
        isActivePane={isActive}
        isLastPane={isLastPane && !drawerOpen}
        canSplit={canSplit}
        onBack={onBack}
        onOpenWorkspace={onOpenWorkspace}
        onSelectThread={(tid) =>
          onSelectOteamThread(pane.id, oteamAgentId, tid)
        }
        onMaximizePane={() => onMaximizePane(pane.id)}
        onSplitNew={() => onSplitNew(resolved?.workspace_id ?? null)}
        onClosePane={() => onClosePane(pane.id)}
        onRefresh={onReload}
      />
    );
  }

  if (resolved || openingKey) {
    return (
      <ExternalSessionConversation
        key={`session:${pane.id}`}
        firstTurnHere={firstTurnHere}
        paneId={pane.id}
        mode="session"
        session={resolved}
        openingKey={openingKey}
        workspaces={workspaces}
        engines={engines}
        onRefreshAgents={onReload}
        narrow={narrow}
        paneCount={splitMode ? visiblePaneCount : 1}
        showHeader={splitMode}
        isActivePane={isActive}
        isLastPane={isLastPane && !drawerOpen}
        canSplit={canSplit}
        terminalMode={terminalMode}
        changedCount={
          resolved?.workspace_id === activeWorkspaceId ? changedCount : 0
        }
        drawerOpen={drawerOpen}
        onBack={onBack}
        onOpenWorkspace={onOpenWorkspace}
        onToggleDrawer={(tab) => onToggleDrawer(pane.id, tab)}
        onMaximizePane={() => onMaximizePane(pane.id)}
        onSplitNew={() => onSplitNew(resolved?.workspace_id ?? null)}
        onSplitDown={
          onSplitDown
            ? () => onSplitDown(resolved?.workspace_id ?? null)
            : undefined
        }
        onNewTab={onNewTab}
        onToggleTerminalMode={onToggleTerminalMode}
        onClosePane={() => onClosePane(pane.id)}
        onSessionOpened={(created) => onSessionOpened(pane.id, created)}
        onSessionUpdated={openingKey ? setOpening : onSessionUpdated}
      />
    );
  }

  if (loading)
    return (
      <div className={styles.paneFallback}>
        <Spin />
      </div>
    );

  return (
    <div key={pane.id} className={styles.paneFallback}>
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
            onClick={onNewSession}
          >
            {t("workspaceSessions.newSession", "新建会话")}
          </Button>
          <Button icon={<FolderOpen size={14} />} onClick={onManageWorkspaces}>
            {t("workspaceSessions.manageWorkspaces", "管理工作区")}
          </Button>
        </Space>
      </Empty>
    </div>
  );
}
