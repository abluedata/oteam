import { useSessionVisible } from "./sessionVisibility";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Alert, Button } from "antd";
import type { LocalSessionSummary } from "../../api/modules/localSessions";
import { useAgent } from "../../context/AgentContext";
import { useIsMobile } from "../../hooks/useIsMobile";
import { message } from "../../utils/antdMessage";
import chatStyles from "../Chat/index.module.less";
import { SessionAssistantDock } from "./SessionAssistantDock";
import { LocalSessionsRail } from "./LocalSessionsRail";
import { ResizableSessionPanes } from "./ResizableSessionPanes";
import { SessionInitPanel } from "./SessionInitPanel";
import { WorkspaceReference, type AddReference } from "./WorkspaceReference";
import { SessionPaneContent } from "./SessionPaneContent";
import { SessionSinglePaneView } from "./SessionSinglePaneView";
import { revealSessionInRail } from "./SessionMoreActionsPopover";
import { SessionPanorama } from "./SessionPanorama";
import { describeSessionTabs } from "./describeSessionTabs";
import {
  SessionScopeModal,
  SessionsWorkbenchOverlays,
} from "./SessionsWorkbenchOverlays";
import { useSessionWorkspaceLinkNavigation } from "./sessionWorkspaceLinkNavigation";
import { useLocalSessionsStream } from "./useLocalSessionsStream";
import { useSessionNavigation } from "./useSessionNavigation";
import {
  MAX_OPEN_TABS,
  MAX_SESSION_PANES,
  resolvePaneSession,
  selectSplitVisiblePanes,
  type SessionPane,
} from "./useSessionPanes";
import {
  useSessionWorkspaceState,
  type CompanionDrawerTab,
} from "./useSessionWorkspaceState";
import styles from "./Sessions.module.less";
import railStyles from "./SessionsRail.module.less";

const MIRA_RAIL_WIDTH = 236;

export default function SessionsPage() {
  const visible = useSessionVisible();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { refresh: refreshAgents } = useAgent();
  const [searchParams, setSearchParams] = useSearchParams();
  const narrow = useIsMobile();
  const [statusFilter, setStatusFilter] = useState<"all" | "running">("all");
  const [query, setQuery] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<CompanionDrawerTab>("files");
  const [panoramaOpen, setPanoramaOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [initModalOpen, setInitModalOpen] = useState(false);
  const [terminalMode, setTerminalMode] = useState(false);
  const [splitDirection, setSplitDirection] = useState<
    "horizontal" | "vertical"
  >("horizontal");

  const { overview, loading, error, load, applyUpdatedSession } =
    useLocalSessionsStream("all");

  const allSessions = useMemo(() => {
    const map = new Map<string, LocalSessionSummary>();
    for (const s of overview?.recent ?? []) map.set(s.session_key, s);
    for (const g of overview?.workspaces ?? []) {
      for (const s of g.sessions) map.set(s.session_key, s);
    }
    return [...map.values()];
  }, [overview]);
  const defaultSession = overview?.recent?.[0] ?? allSessions[0] ?? null;
  const {
    routeSessionKey,
    routeAgentId,
    routeThreadId,
    mobileDetailOpen,
    setMobileDetailOpen,
    backToList,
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
    updatePaneWorkspace,
    closePane,
  } = useSessionNavigation(
    allSessions,
    defaultSession?.session_key ?? null,
    narrow,
  );

  useEffect(() => {
    if (!visible || searchParams.get("create") !== "1") return;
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
    visible,
    defaultSession?.session_key,
    openNewInPane,
    setMobileDetailOpen,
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
  const visiblePanes =
    !narrow && viewMode === "split"
      ? selectSplitVisiblePanes(panes, activePaneId)
      : [activePane];
  const isSplitView = visiblePanes.length > 1;

  const preferredWorkspaceId = useMemo(
    () =>
      (overview?.workspaces ?? []).find(
        (w) => w.is_registered && w.workspace_id !== "default",
      )?.workspace_id ??
      overview?.workspaces?.[0]?.workspace_id ??
      "",
    [overview?.workspaces],
  );
  const activeResolved = resolveSessionForPane(
    activePane,
    activePane.id === panes[0]?.id,
  );
  const activeWorkspaceId =
    activePane.mode === "new"
      ? activePane.newWorkspaceId ||
        activeResolved?.workspace_id ||
        preferredWorkspaceId
      : activeResolved?.workspace_id || "";
  const activeWsGroup = (overview?.workspaces ?? []).find(
    (w) => w.workspace_id === activeWorkspaceId,
  );
  const drawerWorkspace = useSessionWorkspaceState(
    activeWorkspaceId || null,
    drawerOpen,
  );
  const fileLink = useSessionWorkspaceLinkNavigation(
    activeResolved?.session_key,
    () =>
      visiblePanes.map((pane) => ({
        paneId: pane.id,
        session: resolveSessionForPane(pane, pane.id === panes[0]?.id),
      })),
    overview?.workspaces ?? [],
    (paneId) => {
      focusPane(paneId);
      setDrawerTab("files");
      setDrawerOpen(true);
    },
  );

  const { openSessionKeys, tabDescriptors } = describeSessionTabs(
    panes,
    resolveSessionForPane,
    t("workspaceSessions.newSession", "新建会话"),
    t("workspaceSessions.untitledSession", "未命名会话"),
  );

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
    const effectiveWorkspaceId =
      workspaceId ?? (activeWorkspaceId || preferredWorkspaceId || null);
    openNewInPane(effectiveWorkspaceId, {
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
      activeWorkspaceId || preferredWorkspaceId || null,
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
    if (!visible) return;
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
    visible,
    activeResolved?.session_key,
    activeWorkspaceId,
    isSplitView,
    narrow,
    panes.length,
  ]);

  const handleSessionCreated = (
    paneId: string,
    created: LocalSessionSummary,
  ) => {
    applyUpdatedSession(created, true);
    assignPaneSession(paneId, created.session_key, true);
    if (created.provider === "oteam") {
      void refreshAgents({ force: true });
    }
    void load();
  };

  const handleOpenWorkspace = (workspaceId: string) => {
    if (!workspaceId || workspaceId.startsWith("local-")) {
      navigate("/workspaces");
      return;
    }
    navigate(`/workspaces/${encodeURIComponent(workspaceId)}`);
  };
  const addReference = useRef<AddReference>(null);
  const showList = !narrow || !mobileDetailOpen;
  const showDetail = !narrow || mobileDetailOpen;
  const canSplit = !narrow && panes.length < MAX_SESSION_PANES;

  const renderPaneNode = (
    pane: SessionPane,
    index: number,
    splitMode: boolean,
  ) => {
    const isPrimary = pane.id === panes[0]?.id;
    const content = (
      <SessionPaneContent
        pane={pane}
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
        onBack={backToList}
        onReload={() => load(true)}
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
        onUpdatePaneWorkspace={updatePaneWorkspace}
        onSelectOteamThread={(paneId, agentId, tid) => {
          const key = `oteam:${agentId}:${tid}`;
          assignPaneSession(paneId, key);
        }}
        onSessionOpened={handleSessionCreated}
        onSessionUpdated={applyUpdatedSession}
      />
    );
    return (
      <WorkspaceReference.Provider
        key={pane.id}
        value={pane.id === activePane.id ? addReference : null}
      >
        {content}
      </WorkspaceReference.Provider>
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
            onOpenPanorama={() => setPanoramaOpen(true)}
            onOpenQuickSwitcher={() => setQuickOpen(true)}
            onOpenInitModal={() => setInitModalOpen(true)}
            onToggleViewMode={handleToggleViewMode}
            onRefresh={() => load(true)}
            onSelectSession={handleSelectSession}
            onCreateSession={handleOpenNewSession}
          />
        </aside>
      )}

      <SessionAssistantDock>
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
                <ResizableSessionPanes
                  direction={splitDirection}
                  panes={visiblePanes.map((pane, idx) => ({
                    id: pane.id,
                    content: (
                      <div
                        data-testid={`session-pane-${pane.id}`}
                        className={styles.splitPane}
                        onMouseDown={() => focusPane(pane.id)}
                      >
                        {renderPaneNode(pane, idx, true)}
                      </div>
                    ),
                  }))}
                />
              ) : (
                <SessionSinglePaneView
                  tabs={tabDescriptors}
                  activePane={activePane}
                  narrow={narrow}
                  canSplit={canSplit}
                  activeWorkspaceId={activeWorkspaceId}
                  activeDirectWorkspace={drawerWorkspace.registered}
                  activeResolved={activeResolved}
                  workspaces={overview?.workspaces ?? []}
                  terminalMode={terminalMode}
                  changedCount={drawerWorkspace.changedCount}
                  drawerOpen={drawerOpen}
                  onBack={backToList}
                  onSelectTab={focusPane}
                  onCloseTab={(ids) =>
                    closePane(ids, activeWorkspaceId || null)
                  }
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
                  onToggleTerminalMode={() => setTerminalMode((prev) => !prev)}
                  onToggleDrawer={(tab) =>
                    handleToggleDrawer(activePane.id, tab)
                  }
                  onOpenWorkspace={handleOpenWorkspace}
                  paneContent={renderPaneNode(activePane, 0, false)}
                />
              )}
            </div>
          </section>
        )}
      </SessionAssistantDock>
      {visible && panoramaOpen && (
        <SessionPanorama
          sessions={allSessions}
          onClose={() => setPanoramaOpen(false)}
        />
      )}
      {visible && (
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
            activeResolved?.workspace_name ||
            activeWsGroup?.workspace_name ||
            ""
          }
          activeBranch={activeResolved?.branch || activeWsGroup?.branch || null}
          onAttach={
            activeResolved?.provider === "oteam"
              ? undefined
              : (path) => {
                  if (!addReference.current?.(activeWorkspaceId, path)) {
                    message.warning(t("workspaceMenu.draftUnavailable"));
                  } else if (narrow) setDrawerOpen(false);
                }
          }
          drawerWorkspace={drawerWorkspace}
          fileLink={fileLink}
          allSessions={allSessions}
          workspaces={overview?.workspaces ?? []}
          onSelectSession={handleSelectSession}
          onCreateInWorkspace={(wsId, opts) => handleOpenNewSession(wsId, opts)}
          onOpenFullWorkspace={() => handleOpenWorkspace(activeWorkspaceId)}
        />
      )}

      <SessionScopeModal
        open={visible && initModalOpen}
        onClose={() => setInitModalOpen(false)}
        onReload={() => void load()}
      />
    </div>
  );
}
