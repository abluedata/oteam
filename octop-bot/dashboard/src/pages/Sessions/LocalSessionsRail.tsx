import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Empty, Spin, Tooltip } from "antd";
import {
  ChevronsDownUp,
  ChevronsUpDown,
  Columns2,
  ListFilter,
  Maximize2,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import type {
  LocalSessionSummary,
  LocalSessionWorkspaceGroup,
  LocalSessionsOverview,
} from "../../api/modules/localSessions";
import {
  SessionRailWorkspaceGroup,
  type WorkspaceTreeNode,
} from "./SessionRailWorkspaceGroup";
import { SessionRailActivitySections } from "./SessionRailActivitySections";
import type { SessionViewMode } from "./useSessionPanes";
import styles from "./SessionsRail.module.less";

interface Props {
  overview: LocalSessionsOverview | null;
  loading: boolean;
  query: string;
  statusFilter: "all" | "running";
  selectedSessionKey: string | null;
  openSessionKeys: string[];
  canSplit: boolean;
  viewMode: SessionViewMode;
  paneCount: number;
  onQueryChange: (next: string) => void;
  onStatusFilterChange: (next: "all" | "running") => void;
  onOpenQuickSwitcher?: () => void;
  onOpenInitModal?: () => void;
  onToggleViewMode: () => void;
  onRefresh: () => void;
  onSelectSession: (
    session: LocalSessionSummary,
    options?: { split?: boolean },
  ) => void;
  onCreateSession: (
    workspaceId?: string | null,
    options?: { split?: boolean },
  ) => void;
}

function matchesSession(item: LocalSessionSummary, query: string): boolean {
  if (!query) return true;
  return (
    item.title.toLowerCase().includes(query) ||
    item.workspace_name.toLowerCase().includes(query) ||
    item.workspace_path.toLowerCase().includes(query) ||
    (item.branch ?? "").toLowerCase().includes(query) ||
    item.provider_label.toLowerCase().includes(query) ||
    item.preview.toLowerCase().includes(query) ||
    item.model.toLowerCase().includes(query)
  );
}

export function LocalSessionsRail({
  overview,
  loading,
  query,
  statusFilter,
  selectedSessionKey,
  openSessionKeys,
  canSplit,
  viewMode,
  paneCount,
  onQueryChange,
  onStatusFilterChange,
  onOpenQuickSwitcher,
  onOpenInitModal,
  onToggleViewMode,
  onRefresh,
  onSelectSession,
  onCreateSession,
}: Props) {
  const { t } = useTranslation();
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<
    Record<string, boolean>
  >({});

  const openSet = useMemo(() => new Set(openSessionKeys), [openSessionKeys]);
  const q = query.trim().toLowerCase();

  const workspaceTree = useMemo<WorkspaceTreeNode[]>(() => {
    const rawGroups = overview?.workspaces ?? [];
    const filteredById = new Map<string, LocalSessionWorkspaceGroup>();

    for (const group of rawGroups) {
      const wsHit =
        !q ||
        group.workspace_name.toLowerCase().includes(q) ||
        group.workspace_path.toLowerCase().includes(q) ||
        (group.branch ?? "").toLowerCase().includes(q);
      const sessions = group.sessions.filter((item) => {
        if (statusFilter === "running" && !item.is_turn_active) {
          return false;
        }
        return wsHit || matchesSession(item, q);
      });
      filteredById.set(group.workspace_id, { ...group, sessions });
    }

    const childrenByParent = new Map<string, LocalSessionWorkspaceGroup[]>();
    const roots: LocalSessionWorkspaceGroup[] = [];

    for (const group of filteredById.values()) {
      if (
        group.is_worktree &&
        group.parent_workspace_id &&
        filteredById.has(group.parent_workspace_id)
      ) {
        const list = childrenByParent.get(group.parent_workspace_id) ?? [];
        list.push(group);
        childrenByParent.set(group.parent_workspace_id, list);
      } else {
        roots.push(group);
      }
    }

    const nodes: WorkspaceTreeNode[] = [];
    for (const root of roots) {
      const children = childrenByParent.get(root.workspace_id) ?? [];
      const activeWorktrees = children.filter((wt) => wt.sessions.length > 0);
      const emptyWorktrees =
        !q && statusFilter === "all"
          ? children.filter((wt) => wt.sessions.length === 0)
          : [];

      if (statusFilter === "running") {
        if (root.sessions.length === 0 && activeWorktrees.length === 0) {
          continue;
        }
      } else if (q) {
        const rootNameMatch =
          root.workspace_name.toLowerCase().includes(q) ||
          root.workspace_path.toLowerCase().includes(q) ||
          (root.branch ?? "").toLowerCase().includes(q);
        const childNameMatch = children.some(
          (wt) =>
            wt.workspace_name.toLowerCase().includes(q) ||
            (wt.branch ?? "").toLowerCase().includes(q),
        );
        if (
          root.sessions.length === 0 &&
          activeWorktrees.length === 0 &&
          !rootNameMatch &&
          !childNameMatch
        ) {
          continue;
        }
      }

      nodes.push({ group: root, activeWorktrees, emptyWorktrees });
    }

    return nodes;
  }, [overview?.workspaces, q, statusFilter]);

  const activitySessions = useMemo(() => {
    const sessions = new Map<string, LocalSessionSummary>();
    for (const session of [
      ...(overview?.recent ?? []),
      ...(overview?.workspaces.flatMap((group) => group.sessions) ?? []),
    ]) {
      if (
        matchesSession(session, q) &&
        (statusFilter === "all" || session.is_turn_active)
      ) {
        sessions.set(session.session_key, session);
      }
    }
    return [...sessions.values()].sort(
      (a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0),
    );
  }, [overview, q, statusFilter]);

  const allCollapsed =
    workspaceTree.length > 0 &&
    workspaceTree.every((n) =>
      Boolean(collapsedWorkspaces[n.group.workspace_id]),
    );

  const toggleAllCollapsed = () => {
    if (allCollapsed) {
      setCollapsedWorkspaces({});
      return;
    }
    const next: Record<string, boolean> = {};
    for (const n of workspaceTree) {
      next[n.group.workspace_id] = true;
      for (const wt of n.activeWorktrees) next[wt.workspace_id] = true;
    }
    setCollapsedWorkspaces(next);
  };

  const toggleWorkspace = (workspaceId: string) => {
    setCollapsedWorkspaces((prev) => ({
      ...prev,
      [workspaceId]: !prev[workspaceId],
    }));
  };

  const runningCount = overview?.running_sessions ?? 0;
  const splitTooltip =
    viewMode === "split"
      ? t("workspaceSessions.maximizeActive", "单独查看当前会话")
      : paneCount >= 2
      ? t("workspaceSessions.switchToSplit", "并排查看")
      : t("workspaceSessions.splitNewPane", "在右侧新建会话");

  return (
    <>
      <div className={styles.railHeader}>
        <div className={styles.railTitleBlock}>
          <span className={styles.railTitle}>{t("nav.sessions", "会话")}</span>
          <span className={styles.railHostMeta}>
            <span className={styles.hostDot} aria-hidden="true" />
            <span>{t("workspaceSessions.hostLocal", "本机")}</span>
          </span>
        </div>
        <div className={styles.railHeaderActions}>
          <Tooltip
            title={
              statusFilter === "running"
                ? t("workspaceSessions.showAllSessions", "显示全部会话")
                : t("workspaceSessions.filterRunningOnly", {
                    count: runningCount,
                    defaultValue: `仅显示运行中的会话 (${runningCount})`,
                  })
            }
          >
            <button
              type="button"
              className={`${styles.iconBtn} ${
                statusFilter === "running" ? styles.iconBtnActive : ""
              }`}
              data-testid="sessions-filter-running-btn"
              aria-label={
                statusFilter === "running"
                  ? t("workspaceSessions.showAllSessions", "显示全部会话")
                  : t("workspaceSessions.filterRunningOnly", {
                      count: runningCount,
                      defaultValue: `仅显示运行中的会话 (${runningCount})`,
                    })
              }
              aria-pressed={statusFilter === "running"}
              onClick={() =>
                onStatusFilterChange(
                  statusFilter === "running" ? "all" : "running",
                )
              }
            >
              <ListFilter size={14} />
            </button>
          </Tooltip>
          <Tooltip title={t("workspaceSessions.newSession", "新建会话")}>
            <button
              type="button"
              className={styles.iconBtn}
              data-testid="sessions-new-session-btn"
              aria-label={t("workspaceSessions.newSession", "新建会话")}
              onClick={() => onCreateSession(null)}
            >
              <Plus size={15} />
            </button>
          </Tooltip>
          {onOpenInitModal && (
            <Tooltip
              title={t(
                "workspaceSessions.initConfigure",
                "选择工作区 / 初始化设置",
              )}
            >
              <button
                type="button"
                className={styles.iconBtn}
                data-testid="sessions-init-btn"
                aria-label={t(
                  "workspaceSessions.initConfigure",
                  "选择工作区 / 初始化设置",
                )}
                onClick={onOpenInitModal}
              >
                <SlidersHorizontal size={14} />
              </button>
            </Tooltip>
          )}
          <Tooltip title={splitTooltip}>
            <button
              type="button"
              className={`${styles.iconBtn} ${
                viewMode === "split" ? styles.iconBtnActive : ""
              }`}
              data-testid="rail-toggle-split-btn"
              aria-label={splitTooltip}
              onClick={onToggleViewMode}
            >
              {viewMode === "split" ? (
                <Maximize2 size={13} />
              ) : (
                <Columns2 size={14} />
              )}
            </button>
          </Tooltip>
        </div>
      </div>

      <div className={styles.railSearch}>
        <Search size={13} className={styles.railSearchIcon} />
        <input
          type="search"
          className={styles.railSearchInput}
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder={t(
            "workspaceSessions.searchSessionsShortcut",
            "搜索会话和工作区 · Ctrl+K",
          )}
          aria-label={t(
            "workspaceSessions.searchSessionsPlaceholder",
            "搜索会话和工作区",
          )}
        />
        {query ? (
          <button
            type="button"
            className={styles.railSearchClear}
            aria-label={t("workspaceSessions.clearSearch", "清除搜索")}
            onClick={() => onQueryChange("")}
          >
            <X size={11} />
          </button>
        ) : (
          onOpenQuickSwitcher && (
            <Tooltip
              title={t(
                "workspaceSessions.openQuickSwitcher",
                "快捷跳转会话与工作区 (Ctrl+K)",
              )}
            >
              <button
                type="button"
                data-testid="sessions-quick-switcher-btn"
                aria-label={t(
                  "workspaceSessions.openQuickSwitcher",
                  "快捷跳转会话与工作区 (Ctrl+K)",
                )}
                onClick={onOpenQuickSwitcher}
                style={{
                  border: "1px solid var(--fn-border-primary)",
                  background: "transparent",
                  color: "var(--fn-text-tertiary)",
                  borderRadius: 4,
                  fontSize: 10,
                  lineHeight: "16px",
                  padding: "0 4px",
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                ⌘K
              </button>
            </Tooltip>
          )
        )}
      </div>

      {statusFilter === "running" && (
        <div className={styles.filterBanner}>
          <span>
            {t("workspaceSessions.statusRunning", "运行中")} ({runningCount})
          </span>
          <button
            type="button"
            className={styles.filterBannerClear}
            onClick={() => onStatusFilterChange("all")}
          >
            {t("workspaceSessions.showAll", "查看全部")}
          </button>
        </div>
      )}

      <div className={styles.railScroll}>
        {loading && !overview ? (
          <div style={{ padding: 24, textAlign: "center" }}>
            <Spin size="small" />
          </div>
        ) : overview?.initialized === false ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t(
              "workspaceSessions.notInitializedRail",
              "尚未选择要加载的工作区",
            )}
          >
            {onOpenInitModal && (
              <Button
                size="small"
                type="primary"
                icon={<SlidersHorizontal size={12} />}
                onClick={onOpenInitModal}
              >
                {t("workspaceSessions.initSelectWorkspaces", "初始化选择")}
              </Button>
            )}
          </Empty>
        ) : workspaceTree.length === 0 && activitySessions.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              q && statusFilter === "running"
                ? t("workspaceSessions.emptyCombined", "当前条件下未找到会话")
                : q
                ? t("workspaceSessions.emptySearch", "未找到匹配的工作区或会话")
                : statusFilter === "running"
                ? t("workspaceSessions.emptyRunning", "没有正在运行的会话")
                : t("workspaceSessions.empty", "暂无会话")
            }
          >
            <div
              style={{
                display: "flex",
                gap: 6,
                justifyContent: "center",
                flexWrap: "wrap",
              }}
            >
              {q && (
                <Button size="small" onClick={() => onQueryChange("")}>
                  {t("workspaceSessions.clearSearch", "清除搜索")}
                </Button>
              )}
              {statusFilter === "running" && (
                <Button
                  size="small"
                  onClick={() => onStatusFilterChange("all")}
                >
                  {t("workspaceSessions.cancelRunningFilter", "取消运行中筛选")}
                </Button>
              )}
              {!q && statusFilter !== "running" && (
                <Button
                  size="small"
                  type="primary"
                  icon={<Plus size={12} />}
                  onClick={() => onCreateSession(null)}
                >
                  {t("workspaceSessions.newSession", "新建会话")}
                </Button>
              )}
            </div>
          </Empty>
        ) : (
          <>
            <SessionRailActivitySections
              sessions={activitySessions}
              statusFilter={statusFilter}
              selectedSessionKey={selectedSessionKey}
              openSet={openSet}
              canSplit={canSplit}
              onSelectSession={onSelectSession}
            />
            <div className={styles.sectionHeader}>
              <span className={styles.sectionLabel}>
                {t("workspaceSessions.workspacesSection", "工作区")}
              </span>
              <div className={styles.sectionActions}>
                <Tooltip
                  title={
                    allCollapsed
                      ? t(
                          "workspaceSessions.expandAllWorkspaces",
                          "展开全部工作区",
                        )
                      : t(
                          "workspaceSessions.collapseAllWorkspaces",
                          "折叠全部工作区",
                        )
                  }
                >
                  <button
                    type="button"
                    className={styles.iconBtn}
                    style={{ width: 22, height: 22 }}
                    aria-label={
                      allCollapsed
                        ? t(
                            "workspaceSessions.expandAllWorkspaces",
                            "展开全部工作区",
                          )
                        : t(
                            "workspaceSessions.collapseAllWorkspaces",
                            "折叠全部工作区",
                          )
                    }
                    onClick={toggleAllCollapsed}
                  >
                    {allCollapsed ? (
                      <ChevronsUpDown size={12} />
                    ) : (
                      <ChevronsDownUp size={12} />
                    )}
                  </button>
                </Tooltip>
                <Tooltip title={t("common.refresh", "刷新")}>
                  <button
                    type="button"
                    className={styles.iconBtn}
                    style={{ width: 22, height: 22 }}
                    aria-label={t("common.refresh", "刷新")}
                    onClick={onRefresh}
                  >
                    <RefreshCw size={12} />
                  </button>
                </Tooltip>
              </div>
            </div>

            {workspaceTree.map((node) => (
              <SessionRailWorkspaceGroup
                key={node.group.workspace_id}
                node={node}
                collapsedMap={collapsedWorkspaces}
                forceExpand={Boolean(q)}
                selectedSessionKey={selectedSessionKey}
                openSet={openSet}
                canSplit={canSplit}
                onToggleCollapse={toggleWorkspace}
                onSelectSession={onSelectSession}
                onCreateSession={onCreateSession}
              />
            ))}
          </>
        )}
      </div>
    </>
  );
}
