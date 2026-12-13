import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Badge,
  Button,
  Empty,
  Input,
  Segmented,
  Space,
  Spin,
  Tooltip,
  Typography,
} from "antd";
import {
  ChevronDown,
  ChevronRight,
  Columns2,
  Folder,
  GitBranch,
  Plus,
  RefreshCw,
} from "lucide-react";
import type {
  LocalSessionSummary,
  LocalSessionWorkspaceGroup,
  LocalSessionsOverview,
} from "../../api/modules/localSessions";
import { formatRelativeAge } from "./SessionProviderBadge";

const DEFAULT_VISIBLE_RECENT = 5;
const DEFAULT_VISIBLE_PER_WORKSPACE = 5;

interface Props {
  overview: LocalSessionsOverview | null;
  loading: boolean;
  query: string;
  statusFilter: "all" | "running";
  selectedSessionKey: string | null;
  openSessionKeys: string[];
  canSplit: boolean;
  onQueryChange: (next: string) => void;
  onStatusFilterChange: (next: "all" | "running") => void;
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
    item.provider_label.toLowerCase().includes(query) ||
    item.preview.toLowerCase().includes(query) ||
    item.model.toLowerCase().includes(query)
  );
}

function SessionRow({
  session,
  selected,
  opened,
  canSplit,
  onClick,
  onSplit,
}: {
  session: LocalSessionSummary;
  selected: boolean;
  opened: boolean;
  canSplit: boolean;
  onClick: (split: boolean) => void;
  onSplit: () => void;
}) {
  const { t } = useTranslation();
  const [hovered, setHovered] = useState(false);
  const age = formatRelativeAge(session.updated_at);
  const showSplitAction = canSplit && hovered && !opened;

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 2,
        width: "100%",
        minWidth: 0,
      }}
    >
      <Button
        type={selected ? "primary" : "text"}
        ghost={selected}
        block
        data-testid={`local-session-row-${session.session_key}`}
        onClick={(e) => onClick(Boolean(e.ctrlKey || e.metaKey))}
        style={{
          flex: 1,
          minWidth: 0,
          height: "auto",
          padding: "5px 7px",
          textAlign: "left",
          justifyContent: "flex-start",
          background:
            !selected && opened
              ? "var(--fn-bg-hover, rgba(127,127,127,0.08))"
              : undefined,
        }}
      >
        <div
          style={{
            width: "100%",
            minWidth: 0,
            display: "flex",
            alignItems: "center",
            gap: 5,
          }}
        >
          <Typography.Text
            strong={selected}
            ellipsis
            style={{ flex: 1, minWidth: 0, fontSize: 12.5 }}
          >
            {session.title}
          </Typography.Text>
          {session.is_turn_active && <Badge status="processing" />}
          {age && (
            <Typography.Text
              type="secondary"
              style={{ fontSize: 11, flexShrink: 0 }}
            >
              {age}
            </Typography.Text>
          )}
        </div>
      </Button>
      {showSplitAction && (
        <Tooltip title={t("workspaceSessions.openInSplit", "在右侧分屏中打开")}>
          <Button
            size="small"
            type="text"
            icon={<Columns2 size={12} />}
            data-testid={`split-session-btn-${session.session_key}`}
            aria-label={t("workspaceSessions.openInSplit", "在右侧分屏中打开")}
            style={{ flexShrink: 0, width: 22, height: 22, padding: 0 }}
            onClick={onSplit}
          />
        </Tooltip>
      )}
    </div>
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
  onQueryChange,
  onStatusFilterChange,
  onRefresh,
  onSelectSession,
  onCreateSession,
}: Props) {
  const { t } = useTranslation();
  const [recentExpanded, setRecentExpanded] = useState(false);
  const [expandedWorkspaces, setExpandedWorkspaces] = useState<
    Record<string, boolean>
  >({});
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<
    Record<string, boolean>
  >({});

  const openSet = useMemo(() => new Set(openSessionKeys), [openSessionKeys]);
  const q = query.trim().toLowerCase();

  const filteredRecent = useMemo(
    () => (overview?.recent ?? []).filter((item) => matchesSession(item, q)),
    [overview?.recent, q],
  );

  const filteredGroups = useMemo<LocalSessionWorkspaceGroup[]>(() => {
    const groups = overview?.workspaces ?? [];
    return groups
      .map((group) => {
        const wsHit =
          !q ||
          group.workspace_name.toLowerCase().includes(q) ||
          group.workspace_path.toLowerCase().includes(q) ||
          (group.branch ?? "").toLowerCase().includes(q);
        const sessions = group.sessions.filter(
          (item) => wsHit || matchesSession(item, q),
        );
        return { ...group, sessions };
      })
      .filter((group) => {
        if (q || statusFilter === "running") {
          return (
            group.sessions.length > 0 ||
            (statusFilter !== "running" &&
              Boolean(q) &&
              (group.workspace_name.toLowerCase().includes(q) ||
                group.workspace_path.toLowerCase().includes(q)))
          );
        }
        return true;
      });
  }, [overview?.workspaces, q, statusFilter]);

  const visibleRecent = recentExpanded
    ? filteredRecent
    : filteredRecent.slice(0, DEFAULT_VISIBLE_RECENT);

  return (
    <>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
          paddingInline: 2,
        }}
      >
        <div style={{ minWidth: 0 }}>
          <Typography.Text strong style={{ fontSize: 15, display: "block" }}>
            {t("nav.sessions", "会话")}
          </Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 11 }}>
            ● {t("workspaceSessions.hostLocal", "本机")}
          </Typography.Text>
        </div>
        <Space size={2}>
          <Tooltip title={t("workspaceSessions.newSession", "新建会话")}>
            <Button
              size="small"
              type="text"
              icon={<Plus size={14} />}
              data-testid="sessions-new-session-btn"
              aria-label={t("workspaceSessions.newSession", "新建会话")}
              onClick={() => onCreateSession(null)}
            />
          </Tooltip>
          <Tooltip title={t("common.refresh", "刷新")}>
            <Button
              size="small"
              type="text"
              icon={<RefreshCw size={13} />}
              loading={loading}
              onClick={onRefresh}
              aria-label={t("common.refresh", "刷新")}
            />
          </Tooltip>
        </Space>
      </div>

      <Input.Search
        size="small"
        allowClear
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        placeholder={t(
          "workspaceSessions.searchSessionsPlaceholder",
          "搜索会话和工作区",
        )}
      />

      <Segmented
        block
        size="small"
        value={statusFilter}
        onChange={(val) => onStatusFilterChange(val as "all" | "running")}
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
        {loading && !overview ? (
          <div style={{ padding: 24, textAlign: "center" }}>
            <Spin size="small" />
          </div>
        ) : filteredRecent.length === 0 && filteredGroups.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              q
                ? t("workspaceSessions.emptySearch", "未找到匹配的工作区或会话")
                : statusFilter === "running"
                ? t("workspaceSessions.emptyRunning", "没有正在运行的会话")
                : t("workspaceSessions.empty", "暂无本地会话")
            }
          >
            {q ? (
              <Button size="small" onClick={() => onQueryChange("")}>
                {t("workspaceSessions.clearSearch", "清除搜索")}
              </Button>
            ) : statusFilter === "running" ? (
              <Button size="small" onClick={() => onStatusFilterChange("all")}>
                {t("workspaceSessions.showAll", "查看全部")}
              </Button>
            ) : (
              <Button
                size="small"
                type="primary"
                icon={<Plus size={12} />}
                onClick={() => onCreateSession(null)}
              >
                {t("workspaceSessions.newSession", "新建会话")}
              </Button>
            )}
          </Empty>
        ) : (
          <>
            {filteredRecent.length > 0 && (
              <div style={{ marginBottom: 12 }}>
                <Typography.Text
                  type="secondary"
                  style={{
                    fontSize: 11.5,
                    display: "block",
                    padding: "2px 6px 4px",
                    fontWeight: 600,
                  }}
                >
                  {t("workspaceSessions.recentSection", "最近")}
                </Typography.Text>
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 1,
                  }}
                >
                  {visibleRecent.map((session) => (
                    <SessionRow
                      key={`recent-${session.session_key}`}
                      session={session}
                      selected={selectedSessionKey === session.session_key}
                      opened={openSet.has(session.session_key)}
                      canSplit={canSplit}
                      onClick={(split) => onSelectSession(session, { split })}
                      onSplit={() => onSelectSession(session, { split: true })}
                    />
                  ))}
                </div>
                {filteredRecent.length > DEFAULT_VISIBLE_RECENT && (
                  <Button
                    type="link"
                    size="small"
                    style={{ paddingInline: 8, fontSize: 11.5 }}
                    onClick={() => setRecentExpanded((v) => !v)}
                  >
                    {recentExpanded
                      ? t("workspaceSessions.collapseList", "收起")
                      : t("workspaceSessions.moreCount", {
                          count: filteredRecent.length - DEFAULT_VISIBLE_RECENT,
                          defaultValue: `+ 还有 ${
                            filteredRecent.length - DEFAULT_VISIBLE_RECENT
                          } 个`,
                        })}
                  </Button>
                )}
              </div>
            )}

            {filteredGroups.length > 0 && (
              <div>
                <Typography.Text
                  type="secondary"
                  style={{
                    fontSize: 11.5,
                    display: "block",
                    padding: "2px 6px 4px",
                    fontWeight: 600,
                  }}
                >
                  {t("workspaceSessions.workspacesSection", "工作区")}
                </Typography.Text>
                {filteredGroups.map((group) => {
                  const collapsed = Boolean(
                    collapsedWorkspaces[group.workspace_id],
                  );
                  const expanded = Boolean(
                    expandedWorkspaces[group.workspace_id],
                  );
                  const visibleSessions = expanded
                    ? group.sessions
                    : group.sessions.slice(0, DEFAULT_VISIBLE_PER_WORKSPACE);
                  const remaining =
                    group.sessions.length - DEFAULT_VISIBLE_PER_WORKSPACE;
                  return (
                    <div key={group.workspace_id} style={{ marginBottom: 8 }}>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 4,
                          padding: "3px 4px",
                        }}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setCollapsedWorkspaces((prev) => ({
                              ...prev,
                              [group.workspace_id]: !prev[group.workspace_id],
                            }))
                          }
                          style={{
                            border: "none",
                            background: "transparent",
                            padding: 0,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            minWidth: 0,
                            flex: 1,
                            cursor: "pointer",
                            color: "inherit",
                            textAlign: "left",
                          }}
                        >
                          {collapsed ? (
                            <ChevronRight size={12} />
                          ) : (
                            <ChevronDown size={12} />
                          )}
                          {group.is_worktree ? (
                            <GitBranch size={12} />
                          ) : (
                            <Folder size={12} />
                          )}
                          <Typography.Text
                            strong
                            ellipsis
                            style={{ fontSize: 12 }}
                          >
                            {group.workspace_name}
                          </Typography.Text>
                          {group.sessions.length > 0 && (
                            <Typography.Text
                              type="secondary"
                              style={{ fontSize: 11, flexShrink: 0 }}
                            >
                              {group.sessions.length}
                            </Typography.Text>
                          )}
                        </button>
                        <Tooltip
                          title={t("workspaceSessions.newSessionInWorkspace", {
                            name: group.workspace_name,
                            defaultValue: `在 ${group.workspace_name} 新建会话`,
                          })}
                        >
                          <Button
                            size="small"
                            type="text"
                            icon={<Plus size={12} />}
                            data-testid={`new-session-ws-${group.workspace_id}`}
                            aria-label={t(
                              "workspaceSessions.newSessionInWorkspace",
                              {
                                name: group.workspace_name,
                                defaultValue: `在 ${group.workspace_name} 新建会话`,
                              },
                            )}
                            style={{ width: 22, height: 22, padding: 0 }}
                            onClick={() => onCreateSession(group.workspace_id)}
                          />
                        </Tooltip>
                      </div>

                      {!collapsed &&
                        (group.sessions.length === 0 ? (
                          <Typography.Text
                            type="secondary"
                            style={{
                              fontSize: 11.5,
                              display: "block",
                              padding: "3px 20px",
                            }}
                          >
                            {t("workspaceSessions.noSessionsInWs", "无会话")}
                          </Typography.Text>
                        ) : (
                          <>
                            <div
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                gap: 1,
                                paddingInlineStart: 6,
                              }}
                            >
                              {visibleSessions.map((session) => (
                                <SessionRow
                                  key={session.session_key}
                                  session={session}
                                  selected={
                                    selectedSessionKey === session.session_key
                                  }
                                  opened={openSet.has(session.session_key)}
                                  canSplit={canSplit}
                                  onClick={(split) =>
                                    onSelectSession(session, { split })
                                  }
                                  onSplit={() =>
                                    onSelectSession(session, { split: true })
                                  }
                                />
                              ))}
                            </div>
                            {remaining > 0 && (
                              <Button
                                type="link"
                                size="small"
                                style={{ paddingInline: 14, fontSize: 11.5 }}
                                onClick={() =>
                                  setExpandedWorkspaces((prev) => ({
                                    ...prev,
                                    [group.workspace_id]:
                                      !prev[group.workspace_id],
                                  }))
                                }
                              >
                                {expanded
                                  ? t("workspaceSessions.collapseList", "收起")
                                  : t("workspaceSessions.moreCount", {
                                      count: remaining,
                                      defaultValue: `+ 还有 ${remaining} 个`,
                                    })}
                              </Button>
                            )}
                          </>
                        ))}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
