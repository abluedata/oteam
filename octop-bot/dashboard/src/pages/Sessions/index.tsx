import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Alert, Button, Empty, Space } from "antd";
import { FolderOpen, Plus } from "lucide-react";
import type { LocalSessionSummary } from "../../api/modules/localSessions";
import { useAgent } from "../../context/AgentContext";
import { useIsMobile } from "../../hooks/useIsMobile";
import chatStyles from "../Chat/index.module.less";
import { ExternalSessionConversation } from "./ExternalSessionConversation";
import { LocalSessionsRail } from "./LocalSessionsRail";
import { OteamSessionPane } from "./OteamSessionPane";
import { useLocalSessionsStream } from "./useLocalSessionsStream";
import {
  MAX_SESSION_PANES,
  useSessionPanes,
  type SessionPane,
} from "./useSessionPanes";

const MIRA_RAIL_WIDTH = 236;

/**
 * Multi-agent local Workspace Sessions hub: aggregates Codex, Claude Code,
 * Antigravity CLI, and Oteam sessions by project workspace (including Git
 * worktrees), supports side-by-side split panes, viewing history, resuming,
 * interrupting output, and creating new sessions directly — strictly zero
 * approval controls.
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

  const { overview, loading, error, load, applyUpdatedSession } =
    useLocalSessionsStream(statusFilter);

  const {
    panes,
    activePaneId,
    focusPane,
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
  ): LocalSessionSummary | null => {
    if (pane.mode === "new") return null;
    if (pane.sessionKey) {
      const hit = allSessions.find((s) => s.session_key === pane.sessionKey);
      if (hit) return hit;
      if (
        isPrimary &&
        routeSessionKey &&
        decodeURIComponent(routeSessionKey) === pane.sessionKey
      ) {
        return null;
      }
    }
    if (isPrimary && routeAgentId && !routeSessionKey) {
      if (routeThreadId) {
        return (
          allSessions.find(
            (s) =>
              s.provider === "oteam" &&
              s.agent_id === routeAgentId &&
              s.thread_id === routeThreadId,
          ) ?? null
        );
      }
      return (
        allSessions.find(
          (s) => s.provider === "oteam" && s.agent_id === routeAgentId,
        ) ?? null
      );
    }
    return isPrimary ? defaultSession : null;
  };

  const activePane = panes.find((p) => p.id === activePaneId) ?? panes[0];
  const visiblePanes = narrow ? [activePane] : panes;
  const activeResolved = resolveSessionForPane(
    activePane,
    activePane.id === panes[0]?.id,
  );
  const openSessionKeys = useMemo(() => {
    const keys: string[] = [];
    visiblePanes.forEach((pane, idx) => {
      const resolved = resolveSessionForPane(pane, idx === 0);
      if (resolved) keys.push(resolved.session_key);
    });
    return keys;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    allSessions,
    defaultSession,
    routeAgentId,
    routeSessionKey,
    routeThreadId,
    visiblePanes,
  ]);

  const handleSelectSession = (
    session: LocalSessionSummary,
    options?: { split?: boolean },
  ) => {
    const shouldSplit = Boolean(!narrow && options?.split);
    setMobileDetailOpen(true);
    if (shouldSplit) {
      openSessionInSplit(session, defaultSession?.session_key ?? null);
    } else {
      openSessionInActivePane(session.session_key);
      navigate(`/sessions/s/${encodeURIComponent(session.session_key)}`, {
        replace: true,
      });
    }
  };

  const handleOpenNewSession = (
    workspaceId: string | null = null,
    options?: { split?: boolean },
  ) => {
    setMobileDetailOpen(true);
    openNewInPane(workspaceId, {
      split: Boolean(!narrow && options?.split),
      fallbackPrimaryKey: defaultSession?.session_key ?? null,
    });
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

  const renderPane = (pane: SessionPane, index: number) => {
    const isPrimary = index === 0;
    const isLastPane = index === visiblePanes.length - 1;
    const isActive = pane.id === activePane.id;
    const resolved = resolveSessionForPane(pane, isPrimary);
    const missingRoute = Boolean(
      pane.mode === "session" &&
        isPrimary &&
        !loading &&
        overview &&
        routeSessionKey &&
        !resolved,
    );

    const oteamAgentId =
      pane.mode === "session" && resolved?.provider === "oteam"
        ? resolved.agent_id
        : pane.mode === "session" &&
          isPrimary &&
          routeAgentId &&
          !routeSessionKey
        ? routeAgentId
        : null;
    const oteamThreadId =
      pane.mode === "session" && resolved?.provider === "oteam"
        ? resolved.thread_id ?? undefined
        : pane.mode === "session" &&
          isPrimary &&
          routeAgentId &&
          !routeSessionKey
        ? routeThreadId
        : undefined;

    if (pane.mode === "new") {
      return (
        <ExternalSessionConversation
          key={pane.id}
          mode="new"
          session={null}
          workspaces={overview?.workspaces ?? []}
          engines={overview?.engines ?? []}
          initialWorkspaceId={pane.newWorkspaceId}
          narrow={narrow}
          paneCount={visiblePanes.length}
          isActivePane={isActive}
          isLastPane={isLastPane}
          canSplit={canSplit}
          onBack={() => setMobileDetailOpen(false)}
          onOpenWorkspace={handleOpenWorkspace}
          onSplitNew={() => handleOpenNewSession(null, { split: true })}
          onClosePane={() => closePane(pane.id)}
          onSessionOpened={(created) => handleSessionCreated(pane.id, created)}
          onSessionUpdated={applyUpdatedSession}
        />
      );
    }

    if (missingRoute) {
      return (
        <div
          key={pane.id}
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
              "workspaceSessions.unavailable",
              "此会话暂时无法打开",
            )}
          >
            <Button size="small" onClick={() => void load()}>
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
          workspaces={overview?.workspaces ?? []}
          narrow={narrow}
          onBack={() => setMobileDetailOpen(false)}
          onOpenWorkspace={handleOpenWorkspace}
          onSelectThread={(tid) => {
            const key = `oteam:${oteamAgentId}:${tid}`;
            assignPaneSession(pane.id, key);
            navigate(`/sessions/s/${encodeURIComponent(key)}`, {
              replace: true,
            });
          }}
          onRefresh={() => void load()}
        />
      );
    }

    if (resolved) {
      return (
        <ExternalSessionConversation
          key={pane.id}
          mode="session"
          session={resolved}
          workspaces={overview?.workspaces ?? []}
          engines={overview?.engines ?? []}
          narrow={narrow}
          paneCount={visiblePanes.length}
          isActivePane={isActive}
          isLastPane={isLastPane}
          canSplit={canSplit}
          onBack={() => setMobileDetailOpen(false)}
          onOpenWorkspace={handleOpenWorkspace}
          onSplitNew={() =>
            handleOpenNewSession(resolved.workspace_id, { split: true })
          }
          onClosePane={() => closePane(pane.id)}
          onSessionOpened={(created) => handleSessionCreated(pane.id, created)}
          onSessionUpdated={applyUpdatedSession}
        />
      );
    }

    return (
      <div
        key={pane.id}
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
            "workspaceSessions.emptyDetailHint",
            "选择一个已有会话继续对话，或直接新建一条工作区会话。",
          )}
        >
          <Space wrap>
            <Button
              type="primary"
              icon={<Plus size={14} />}
              onClick={() => handleOpenNewSession(null)}
            >
              {t("workspaceSessions.newSession", "新建会话")}
            </Button>
            <Button
              icon={<FolderOpen size={14} />}
              onClick={() => navigate("/workspaces")}
            >
              {t("workspaceSessions.manageWorkspaces", "管理工作区")}
            </Button>
          </Space>
        </Empty>
      </div>
    );
  };

  return (
    <div
      className={chatStyles.chatPage}
      style={{ display: "flex", height: "100%", width: "100%" }}
    >
      {showList && (
        <aside
          data-testid="sessions-left-rail"
          style={{
            flex: narrow ? "1 1 auto" : `0 0 ${MIRA_RAIL_WIDTH}px`,
            width: narrow ? "100%" : MIRA_RAIL_WIDTH,
            minWidth: narrow ? 0 : MIRA_RAIL_WIDTH,
            maxWidth: narrow ? "100%" : MIRA_RAIL_WIDTH,
            height: "100%",
            boxSizing: "border-box",
            background: "var(--fn-bg-sidebar, var(--fn-bg-secondary))",
            borderInlineEnd: narrow
              ? undefined
              : "1px solid var(--fn-border-primary)",
            padding: "10px 10px 12px",
            display: "flex",
            flexDirection: "column",
            gap: 8,
            overflow: "hidden",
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
            onQueryChange={setQuery}
            onStatusFilterChange={setStatusFilter}
            onRefresh={() => void load()}
            onSelectSession={handleSelectSession}
            onCreateSession={handleOpenNewSession}
          />
        </aside>
      )}

      {showDetail && (
        <section
          data-testid="sessions-panes-stage"
          style={{
            flex: 1,
            minWidth: 0,
            display: "flex",
            flexDirection: "row",
            height: "100%",
            overflow: "hidden",
          }}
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
          ) : (
            visiblePanes.map((pane, idx) => (
              <div
                key={pane.id}
                data-testid={`session-pane-${pane.id}`}
                onMouseDown={() => focusPane(pane.id)}
                style={{
                  flex: 1,
                  minWidth: 0,
                  display: "flex",
                  flexDirection: "column",
                  height: "100%",
                  overflow: "hidden",
                  borderInlineEnd:
                    idx < visiblePanes.length - 1
                      ? "1px solid var(--fn-border-primary)"
                      : undefined,
                }}
              >
                {renderPane(pane, idx)}
              </div>
            ))
          )}
        </section>
      )}
    </div>
  );
}
