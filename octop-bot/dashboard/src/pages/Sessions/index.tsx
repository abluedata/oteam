import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Alert, Button, Modal } from "antd";
import type { LocalSessionSummary } from "../../api/modules/localSessions";
import { useAgent } from "../../context/AgentContext";
import { useIsMobile } from "../../hooks/useIsMobile";
import { message } from "../../utils/antdMessage";
import chatStyles from "../Chat/index.module.less";
import { LocalSessionsRail } from "./LocalSessionsRail";
import { SessionInitPanel } from "./SessionInitPanel";
import { SessionPaneContent } from "./SessionPaneContent";
import { SessionTabStrip, type SessionTabDescriptor } from "./SessionTabStrip";
import { revealSessionInRail } from "./SessionMoreActionsPopover";
import { SessionsWorkbenchOverlays } from "./SessionsWorkbenchOverlays";
import { useLocalSessionsStream } from "./useLocalSessionsStream";
import {
  MAX_OPEN_TABS,
  MAX_SESSION_PANES,
  resolvePaneSession,
  selectSplitVisiblePanes,
  useSessionPanes,
  type SessionPane,
} from "./useSessionPanes";
import {
  useSessionWorkspaceState,
  type CompanionDrawerTab,
} from "./useSessionWorkspaceState";
import styles from "./Sessions.module.less";
import railStyles from "./SessionsRail.module.less";

const MIRA_RAIL_WIDTH = 236;

/**
 * Multi-agent local Workspace Sessions hub: aggregates Codex, Claude Code,
 * Antigravity CLI, and Oteam sessions by project workspace (including Git
 * worktrees), supports single-session tabs, side-by-side split panes,
 * companion workspace files/Git drawer, and Ctrl+K quick switcher — strictly
 * zero approval controls.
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
  const [mobileDetailOpen, setMobileDetailOpen] = useState(
    Boolean(routeSessionKey || routeAgentId),
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<CompanionDrawerTab>("files");
  const [quickOpen, setQuickOpen] = useState(false);
  const [initModalOpen, setInitModalOpen] = useState(false);
  const [terminalMode, setTerminalMode] = useState(false);
  const [splitDirection, setSplitDirection] = useState<
    "horizontal" | "vertical"
  >("horizontal");

  const { overview, loading, error, load, applyUpdatedSession } =
    useLocalSessionsStream("all");

  const {
    panes,
    activePane,
    activePaneId,
    viewMode,
    focusPane,
    maximizePane,
    setViewMode,
    openSessionInActivePane,
    openSessionInSplit,
    openNewInPane,
    assignPaneSession,
    closePane,
  } = useSessionPanes(
    routeSessionKey ? decodeURIComponent(routeSessionKey) : null,
  );

  useEffect(() => {
    if (routeSessionKey) {
      openSessionInActivePane(decodeURIComponent(routeSessionKey));
      setMobileDetailOpen(true);
    } else if (routeAgentId) {
      setMobileDetailOpen(true);
    }
  }, [openSessionInActivePane, routeAgentId, routeSessionKey]);

  const allSessions = useMemo(() => {
    const map = new Map<string, LocalSessionSummary>();
    for (const s of overview?.recent ?? []) map.set(s.session_key, s);
    for (const g of overview?.workspaces ?? []) {
      for (const s of g.sessions) map.set(s.session_key, s);
    }
    return [...map.values()];
  }, [overview]);

  const defaultSession = overview?.recent?.[0] ?? allSessions[0] ?? null;

  useEffect(() => {
    if (searchParams.get("create") !== "1") return;
    openNewInPane(searchParams.get("workspace"), {
      newTab: true,
      fallbackPrimaryKey: defaultSession?.session_key ?? null,
    });
    setMobileDetailOpen(true);
    const next = new URLSearchParams(searchParams);
    next.delete("create");
    next.delete("workspace");
    setSearchParams(next, { replace: true });
  }, [
    defaultSession?.session_key,
    openNewInPane,
    searchParams,
    setSearchParams,
  ]);

  const resolveSessionForPane = (
    pane: SessionPane,
    isPrimary: boolean,
  ): LocalSessionSummary | null =>
    resolvePaneSession({
      pane,
      isPrimary,
      allSessions,
      defaultSession,
      routeSessionKey,
      routeAgentId,
      routeThreadId,
    });

  const isSplitView = !narrow && viewMode === "split" && panes.length > 1;
  const visiblePanes = isSplitView
    ? selectSplitVisiblePanes(panes, activePaneId)
    : [activePane];

  const activeResolved = resolveSessionForPane(
    activePane,
    activePane.id === panes[0]?.id,
  );
  const activeWorkspaceId =
    activePane.mode === "new"
      ? activePane.newWorkspaceId || ""
      : activeResolved?.workspace_id || "";
  const activeDirectWorkspace = Boolean(
    activeWorkspaceId && !activeWorkspaceId.startsWith("local-"),
  );
  const activeWsGroup = (overview?.workspaces ?? []).find(
    (w) => w.workspace_id === activeWorkspaceId,
  );
  const drawerWorkspace = useSessionWorkspaceState(
    activeWorkspaceId || null,
    drawerOpen,
  );

  const openSessionKeys = useMemo(() => {
    const keys: string[] = [];
    panes.forEach((pane, idx) => {
      const resolved = resolveSessionForPane(pane, idx === 0);
      if (resolved) keys.push(resolved.session_key);
    });
    return keys;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    allSessions,
    defaultSession,
    panes,
    routeAgentId,
    routeSessionKey,
    routeThreadId,
  ]);

  const tabDescriptors = useMemo<SessionTabDescriptor[]>(() => {
    return panes.map((pane, idx) => {
      if (pane.mode === "new") {
        return {
          paneId: pane.id,
          title: t("workspaceSessions.newSession", "新建会话"),
          isNew: true,
          isRunning: false,
        };
      }
      const resolved = resolveSessionForPane(pane, idx === 0);
      return {
        paneId: pane.id,
        title:
          resolved?.title ||
          t("workspaceSessions.untitledSession", "未命名会话"),
        isNew: false,
        isRunning: Boolean(resolved?.is_turn_active),
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    allSessions,
    defaultSession,
    panes,
    routeAgentId,
    routeSessionKey,
    routeThreadId,
    t,
  ]);

  const handleToggleDrawer = (
    paneId: string,
    preferredTab?: CompanionDrawerTab,
  ) => {
    focusPane(paneId);
    if (drawerOpen && (!preferredTab || drawerTab === preferredTab)) {
      setDrawerOpen(false);
      return;
    }
    if (preferredTab) setDrawerTab(preferredTab);
    setDrawerOpen(true);
  };

  const handleSelectSession = (
    session: LocalSessionSummary,
    options?: { split?: boolean },
  ) => {
    const shouldSplit = Boolean(!narrow && options?.split);
    setMobileDetailOpen(true);
    if (shouldSplit) {
      const alreadyOpen = panes.some(
        (p) => p.mode === "session" && p.sessionKey === session.session_key,
      );
      if (!alreadyOpen && panes.length >= MAX_SESSION_PANES) {
        message.info(
          t(
            "workspaceSessions.splitLimitReached",
            "最多同时查看 3 个会话，请先关闭一栏",
          ),
        );
        return;
      }
      openSessionInSplit(session, defaultSession?.session_key ?? null);
    } else {
      openSessionInActivePane(
        session.session_key,
        defaultSession?.session_key ?? null,
      );
      navigate(`/sessions/s/${encodeURIComponent(session.session_key)}`, {
        replace: true,
      });
    }
  };

  const handleOpenNewSession = (
    workspaceId: string | null = null,
    options?: { split?: boolean; newTab?: boolean },
  ) => {
    const wantSplit = Boolean(!narrow && options?.split);
    if (wantSplit && panes.length >= MAX_SESSION_PANES) {
      message.info(
        t(
          "workspaceSessions.splitLimitReached",
          "最多同时查看 3 个会话，请先关闭一栏",
        ),
      );
      return;
    }
    const wantNewTab = options?.newTab ?? !wantSplit;
    if (
      wantNewTab &&
      activePane.mode !== "new" &&
      panes.length >= MAX_OPEN_TABS
    ) {
      message.info(
        t(
          "workspaceSessions.tabLimitReached",
          "已达到标签页上限，请先关闭一个标签",
        ),
      );
      return;
    }
    setMobileDetailOpen(true);
    openNewInPane(workspaceId, {
      split: wantSplit,
      newTab: wantNewTab,
      fallbackPrimaryKey: defaultSession?.session_key ?? null,
    });
  };

  const handleToggleViewMode = () => {
    if (narrow) return;
    setSplitDirection("horizontal");
    setViewMode(
      isSplitView ? "single" : "split",
      defaultSession?.session_key ?? null,
    );
  };

  const handleSplitWithDirection = (
    direction: "horizontal" | "vertical",
    wsId: string | null,
  ) => {
    if (narrow) return;
    setSplitDirection(direction);
    if (!isSplitView && panes.length >= 2) {
      setViewMode("split", defaultSession?.session_key ?? null);
      return;
    }
    handleOpenNewSession(wsId, { split: true });
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (event.ctrlKey && !event.metaKey && event.key === "`") {
        event.preventDefault();
        setTerminalMode((prev) => !prev);
        return;
      }
      if (!mod) return;
      const key = event.key.toLowerCase();
      if (event.shiftKey && key === "t") {
        event.preventDefault();
        handleOpenNewSession(activeWorkspaceId || null, { newTab: true });
      } else if (event.shiftKey && key === "l") {
        event.preventDefault();
        revealSessionInRail(activeResolved?.session_key ?? null);
      } else if (key === "d" && !narrow) {
        event.preventDefault();
        handleSplitWithDirection(
          event.shiftKey ? "vertical" : "horizontal",
          activeWorkspaceId || null,
        );
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeResolved?.session_key,
    activeWorkspaceId,
    isSplitView,
    narrow,
    panes.length,
  ]);

  const handleSelectTab = (paneId: string) => {
    focusPane(paneId);
    const targetIdx = panes.findIndex((p) => p.id === paneId);
    if (targetIdx >= 0) {
      const resolved = resolveSessionForPane(panes[targetIdx], targetIdx === 0);
      if (resolved) {
        navigate(`/sessions/s/${encodeURIComponent(resolved.session_key)}`, {
          replace: true,
        });
      }
    }
  };

  const handleSessionCreated = async (
    paneId: string,
    created: LocalSessionSummary,
  ) => {
    assignPaneSession(paneId, created.session_key);
    setMobileDetailOpen(true);
    if (created.provider === "oteam") {
      await Promise.all([refreshAgents({ force: true }), load()]);
    } else {
      void load();
    }
    if (panes.length <= 1 || paneId === activePaneId) {
      navigate(`/sessions/s/${encodeURIComponent(created.session_key)}`, {
        replace: true,
      });
    }
  };

  const handleOpenWorkspace = (workspaceId: string) => {
    if (!workspaceId || workspaceId.startsWith("local-")) {
      navigate("/workspaces");
      return;
    }
    navigate(`/workspaces/${encodeURIComponent(workspaceId)}`);
  };

  const showList = !narrow || !mobileDetailOpen;
  const showDetail = !narrow || mobileDetailOpen;
  const canSplit = !narrow && panes.length < MAX_SESSION_PANES;

  const renderPaneNode = (
    pane: SessionPane,
    index: number,
    splitMode: boolean,
  ) => {
    const isPrimary = pane.id === panes[0]?.id;
    return (
      <SessionPaneContent
        key={pane.id}
        pane={pane}
        isPrimary={isPrimary}
        isLastPane={index === visiblePanes.length - 1}
        isActive={pane.id === activePane.id}
        splitMode={splitMode}
        visiblePaneCount={visiblePanes.length}
        resolved={resolveSessionForPane(pane, isPrimary)}
        allSessions={allSessions}
        workspaces={overview?.workspaces ?? []}
        engines={overview?.engines ?? []}
        loading={loading}
        hasOverview={Boolean(overview)}
        routeSessionKey={routeSessionKey}
        routeAgentId={routeAgentId}
        routeThreadId={routeThreadId}
        narrow={narrow}
        canSplit={canSplit}
        terminalMode={terminalMode}
        activeWorkspaceId={activeWorkspaceId}
        changedCount={drawerWorkspace.changedCount}
        drawerOpen={drawerOpen}
        onBack={() => setMobileDetailOpen(false)}
        onReload={() => void load()}
        onOpenWorkspace={handleOpenWorkspace}
        onManageWorkspaces={() => navigate("/workspaces")}
        onToggleDrawer={handleToggleDrawer}
        onMaximizePane={maximizePane}
        onSplitNew={(wsId) => handleSplitWithDirection("horizontal", wsId)}
        onSplitDown={(wsId) => handleSplitWithDirection("vertical", wsId)}
        onNewTab={() =>
          handleOpenNewSession(activeWorkspaceId || null, { newTab: true })
        }
        onToggleTerminalMode={() => setTerminalMode((prev) => !prev)}
        onNewSession={() => handleOpenNewSession(null)}
        onClosePane={closePane}
        onSelectOteamThread={(paneId, agentId, tid) => {
          const key = `oteam:${agentId}:${tid}`;
          assignPaneSession(paneId, key);
          navigate(`/sessions/s/${encodeURIComponent(key)}`, { replace: true });
        }}
        onSessionOpened={handleSessionCreated}
        onSessionUpdated={applyUpdatedSession}
      />
    );
  };

  return (
    <div className={`${chatStyles.chatPage} ${styles.sessionsRoot}`}>
      {showList && (
        <aside
          data-testid="sessions-left-rail"
          className={railStyles.leftRail}
          style={{
            flex: narrow ? "1 1 auto" : `0 0 ${MIRA_RAIL_WIDTH}px`,
            width: narrow ? "100%" : MIRA_RAIL_WIDTH,
            minWidth: narrow ? 0 : MIRA_RAIL_WIDTH,
            maxWidth: narrow ? "100%" : MIRA_RAIL_WIDTH,
          }}
        >
          <LocalSessionsRail
            overview={overview}
            loading={loading}
            query={query}
            statusFilter={statusFilter}
            selectedSessionKey={
              activePane.mode === "new"
                ? null
                : activeResolved?.session_key ?? null
            }
            openSessionKeys={openSessionKeys}
            canSplit={canSplit}
            viewMode={isSplitView ? "split" : "single"}
            paneCount={panes.length}
            onQueryChange={setQuery}
            onStatusFilterChange={setStatusFilter}
            onOpenQuickSwitcher={() => setQuickOpen(true)}
            onOpenInitModal={() => setInitModalOpen(true)}
            onToggleViewMode={handleToggleViewMode}
            onRefresh={() => void load()}
            onSelectSession={handleSelectSession}
            onCreateSession={handleOpenNewSession}
          />
        </aside>
      )}

      {showDetail && (
        <section
          data-testid="sessions-panes-stage"
          className={`${styles.stageOuter} ${
            narrow ? styles.stageOuterNarrow : ""
          }`}
        >
          <div
            className={`${styles.stageFrame} ${
              narrow ? styles.stageFrameNarrow : ""
            }`}
          >
            {error ? (
              <div style={{ padding: 20, width: "100%" }}>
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
            ) : overview?.initialized === false &&
              !routeSessionKey &&
              !routeAgentId ? (
              <div style={{ padding: 20, width: "100%", overflowY: "auto" }}>
                <SessionInitPanel onCompleted={() => void load()} />
              </div>
            ) : isSplitView ? (
              <div
                className={`${styles.splitRow} ${
                  splitDirection === "vertical" ? styles.splitRowVertical : ""
                }`}
                data-testid="sessions-split-row"
              >
                {visiblePanes.map((pane, idx) => (
                  <div
                    key={pane.id}
                    data-testid={`session-pane-${pane.id}`}
                    className={styles.splitPane}
                    onMouseDown={() => focusPane(pane.id)}
                  >
                    {renderPaneNode(pane, idx, true)}
                  </div>
                ))}
              </div>
            ) : (
              <>
                <div data-testid="session-pane-header">
                  <SessionTabStrip
                    tabs={tabDescriptors}
                    activePaneId={activePane.id}
                    narrow={narrow}
                    canSplit={canSplit}
                    activeWorkspaceId={activeWorkspaceId}
                    activeDirectWorkspace={activeDirectWorkspace}
                    activeSession={
                      activePane.mode === "new" ? null : activeResolved
                    }
                    workspaces={overview?.workspaces ?? []}
                    terminalMode={terminalMode}
                    changedCount={drawerWorkspace.changedCount}
                    drawerOpen={drawerOpen}
                    onBack={() => setMobileDetailOpen(false)}
                    onSelectTab={handleSelectTab}
                    onCloseTab={closePane}
                    onNewTab={() =>
                      handleOpenNewSession(activeWorkspaceId || null, {
                        newTab: true,
                      })
                    }
                    onSwitchToSplit={() =>
                      handleSplitWithDirection(
                        "horizontal",
                        activeWorkspaceId || null,
                      )
                    }
                    onSplitDown={() =>
                      handleSplitWithDirection(
                        "vertical",
                        activeWorkspaceId || null,
                      )
                    }
                    onToggleTerminalMode={() =>
                      setTerminalMode((prev) => !prev)
                    }
                    onToggleDrawer={(tab) =>
                      handleToggleDrawer(activePane.id, tab)
                    }
                    onOpenWorkspace={handleOpenWorkspace}
                  />
                </div>
                <div
                  key={activePane.id}
                  data-testid={`session-pane-${activePane.id}`}
                  className={styles.singlePaneHost}
                >
                  {renderPaneNode(activePane, 0, false)}
                </div>
              </>
            )}
          </div>
        </section>
      )}

      <SessionsWorkbenchOverlays
        narrow={narrow}
        canSplit={canSplit}
        drawerOpen={drawerOpen}
        drawerTab={drawerTab}
        onDrawerTabChange={setDrawerTab}
        onCloseDrawer={() => setDrawerOpen(false)}
        quickOpen={quickOpen}
        onQuickOpenChange={setQuickOpen}
        activeWorkspaceId={activeWorkspaceId || null}
        activeWorkspaceName={
          activeResolved?.workspace_name || activeWsGroup?.workspace_name || ""
        }
        activeBranch={activeResolved?.branch || activeWsGroup?.branch || null}
        drawerWorkspace={drawerWorkspace}
        allSessions={allSessions}
        workspaces={overview?.workspaces ?? []}
        onSelectSession={handleSelectSession}
        onCreateInWorkspace={(wsId, opts) => handleOpenNewSession(wsId, opts)}
        onOpenFullWorkspace={() => handleOpenWorkspace(activeWorkspaceId)}
      />

      <Modal
        open={initModalOpen}
        onCancel={() => setInitModalOpen(false)}
        footer={null}
        width={680}
        destroyOnHidden
        title={t(
          "workspaceSessions.initModalTitle",
          "初始化 / 调整工作区会话范围",
        )}
      >
        {initModalOpen ? (
          <SessionInitPanel
            isModal
            onCompleted={() => {
              setInitModalOpen(false);
              void load();
            }}
            onCancel={() => setInitModalOpen(false)}
          />
        ) : null}
      </Modal>
    </div>
  );
}
