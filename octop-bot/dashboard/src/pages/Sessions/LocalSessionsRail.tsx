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
  Folder,
  GitBranch,
  Plus,
  RefreshCw,
} from "lucide-react";
import type {
  LocalSessionProvider,
  LocalSessionSummary,
  LocalSessionWorkspaceGroup,
  LocalSessionsOverview,
} from "../../api/modules/localSessions";
import { formatRelativeAge, ProviderIcon } from "./SessionProviderBadge";

const DEFAULT_VISIBLE_RECENT = 5;
const DEFAULT_VISIBLE_PER_WORKSPACE = 5;

interface Props {
  overview: LocalSessionsOverview | null;
  loading: boolean;
  query: string;
  statusFilter: "all" | "running";
  providerFilter: "all" | LocalSessionProvider;
  selectedSessionKey: string | null;
  onQueryChange: (next: string) => void;
  onStatusFilterChange: (next: "all" | "running") => void;
  onProviderFilterChange: (next: "all" | LocalSessionProvider) => void;
  onRefresh: () => void;
  onSelectSession: (session: LocalSessionSummary) => void;
  onCreateSession: (workspaceId?: string | null) => void;
}

function matchesSession(
  item: LocalSessionSummary,
  query: string,
  providerFilter: "all" | LocalSessionProvider,
): boolean {
  if (providerFilter !== "all" && item.provider !== providerFilter) {
    return false;
  }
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
  onClick,
}: {
  session: LocalSessionSummary;
  selected: boolean;
  onClick: () => void;
}) {
  const age = formatRelativeAge(session.updated_at);
  return (
    <Button
      type={selected ? "primary" : "text"}
      ghost={selected}
      block
      data-testid={`local-session-row-${session.session_key}`}
      onClick={onClick}
      style={{
        height: "auto",
        padding: "6px 8px",
        textAlign: "left",
        justifyContent: "flex-start",
      }}
    >
      <div
        style={{
          width: "100%",
          minWidth: 0,
          display: "flex",
          alignItems: "center",
          gap: 6,
        }}
      >
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            flexShrink: 0,
            opacity: 0.8,
          }}
          title={session.provider_label}
        >
          <ProviderIcon provider={session.provider} size={13} />
        </span>
        <Typography.Text
          strong={selected}
          ellipsis
          style={{ flex: 1, minWidth: 0, fontSize: 13 }}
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
  );
}

export function LocalSessionsRail({
  overview,
  loading,
  query,
  statusFilter,
  providerFilter,
  selectedSessionKey,
  onQueryChange,
  onStatusFilterChange,
  onProviderFilterChange,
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

  const q = query.trim().toLowerCase();

  const filteredRecent = useMemo(
    () =>
      (overview?.recent ?? []).filter((item) =>
        matchesSession(item, q, providerFilter),
      ),
    [overview?.recent, providerFilter, q],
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
        const sessions = group.sessions.filter((item) => {
          if (providerFilter !== "all" && item.provider !== providerFilter) {
            return false;
          }
          return wsHit || matchesSession(item, q, providerFilter);
        });
        return { ...group, sessions };
      })
      .filter((group) => {
        if (q || statusFilter === "running" || providerFilter !== "all") {
          return (
            group.sessions.length > 0 ||
            (!statusFilter.startsWith("run") &&
              providerFilter === "all" &&
              Boolean(q) &&
              (group.workspace_name.toLowerCase().includes(q) ||
                group.workspace_path.toLowerCase().includes(q)))
          );
        }
        return true;
      });
  }, [overview?.workspaces, providerFilter, q, statusFilter]);

  const providerTabs = useMemo(() => {
    const available = new Set<LocalSessionProvider>();
    for (const s of overview?.recent ?? []) available.add(s.provider);
    for (const g of overview?.workspaces ?? []) {
      for (const s of g.sessions) available.add(s.provider);
    }
    const ordered: { value: "all" | LocalSessionProvider; label: string }[] = [
      { value: "all", label: t("common.all", "全部") },
    ];
    const labels: Record<LocalSessionProvider, string> = {
      antigravity: "Antigravity",
      codex: "Codex",
      claude_code: "Claude",
      oteam: "Oteam",
    };
    (["antigravity", "codex", "claude_code", "oteam"] as const).forEach(
      (key) => {
        if (available.has(key)) {
          ordered.push({ value: key, label: labels[key] });
        }
      },
    );
    return ordered;
  }, [overview, t]);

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
          gap: 8,
        }}
      >
        <Space size={6}>
          <Typography.Title level={5} style={{ margin: 0 }}>
            {t("nav.sessions", "会话")}
          </Typography.Title>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t("workspaceSessions.hostLocal", "本机")}
          </Typography.Text>
        </Space>
        <Space size={2}>
          <Tooltip title={t("workspaceSessions.newSession", "新建会话")}>
            <Button
              size="small"
              type="primary"
              icon={<Plus size={14} />}
              data-testid="sessions-new-session-btn"
              onClick={() => onCreateSession(null)}
            >
              {t("workspaceSessions.newSession", "新建会话")}
            </Button>
          </Tooltip>
          <Button
            size="small"
            type="text"
            icon={<RefreshCw size={14} />}
            loading={loading}
            onClick={onRefresh}
            aria-label={t("common.refresh", "刷新")}
          />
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

      {providerTabs.length > 2 && (
        <Space size={4} wrap>
          {providerTabs.map((tab) => (
            <Button
              key={tab.value}
              size="small"
              type={providerFilter === tab.value ? "primary" : "text"}
              ghost={providerFilter === tab.value}
              style={{ fontSize: 12, paddingInline: 8, height: 24 }}
              onClick={() => onProviderFilterChange(tab.value)}
            >
              {tab.label}
            </Button>
          ))}
        </Space>
      )}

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
                : providerFilter !== "all"
                ? t("workspaceSessions.emptyFiltered", "当前筛选下没有会话")
                : statusFilter === "running"
                ? t("workspaceSessions.emptyRunning", "没有正在运行的会话")
                : t("workspaceSessions.empty", "暂无本地会话")
            }
          >
            {q ? (
              <Button size="small" onClick={() => onQueryChange("")}>
                {t("workspaceSessions.clearSearch", "清除搜索")}
              </Button>
            ) : providerFilter !== "all" ? (
              <Button
                size="small"
                onClick={() => onProviderFilterChange("all")}
              >
                {t("workspaceSessions.clearFilter", "清除筛选")}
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
              <div style={{ marginBottom: 14 }}>
                <Typography.Text
                  type="secondary"
                  style={{
                    fontSize: 12,
                    display: "block",
                    padding: "4px 6px",
                    fontWeight: 600,
                  }}
                >
                  {t("workspaceSessions.recentSection", "最近")}
                </Typography.Text>
                <Space direction="vertical" size={2} style={{ width: "100%" }}>
                  {visibleRecent.map((session) => (
                    <SessionRow
                      key={`recent-${session.session_key}`}
                      session={session}
                      selected={selectedSessionKey === session.session_key}
                      onClick={() => onSelectSession(session)}
                    />
                  ))}
                </Space>
                {filteredRecent.length > DEFAULT_VISIBLE_RECENT && (
                  <Button
                    type="link"
                    size="small"
                    style={{ paddingInline: 8, fontSize: 12 }}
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
                    fontSize: 12,
                    display: "block",
                    padding: "4px 6px",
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
                    <div key={group.workspace_id} style={{ marginBottom: 10 }}>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 4,
                          padding: "4px 4px",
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
                            gap: 5,
                            minWidth: 0,
                            flex: 1,
                            cursor: "pointer",
                            color: "inherit",
                            textAlign: "left",
                          }}
                        >
                          {collapsed ? (
                            <ChevronRight size={13} />
                          ) : (
                            <ChevronDown size={13} />
                          )}
                          {group.is_worktree ? (
                            <GitBranch size={13} />
                          ) : (
                            <Folder size={13} />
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
                            icon={<Plus size={13} />}
                            data-testid={`new-session-ws-${group.workspace_id}`}
                            aria-label={t(
                              "workspaceSessions.newSessionInWorkspace",
                              {
                                name: group.workspace_name,
                                defaultValue: `在 ${group.workspace_name} 新建会话`,
                              },
                            )}
                            onClick={() => onCreateSession(group.workspace_id)}
                          />
                        </Tooltip>
                      </div>

                      {!collapsed &&
                        (group.sessions.length === 0 ? (
                          <Typography.Text
                            type="secondary"
                            style={{
                              fontSize: 12,
                              display: "block",
                              padding: "4px 24px",
                            }}
                          >
                            {t("workspaceSessions.noSessionsInWs", "无会话")}
                          </Typography.Text>
                        ) : (
                          <>
                            <Space
                              direction="vertical"
                              size={2}
                              style={{ width: "100%", paddingInlineStart: 8 }}
                            >
                              {visibleSessions.map((session) => (
                                <SessionRow
                                  key={session.session_key}
                                  session={session}
                                  selected={
                                    selectedSessionKey === session.session_key
                                  }
                                  onClick={() => onSelectSession(session)}
                                />
                              ))}
                            </Space>
                            {remaining > 0 && (
                              <Button
                                type="link"
                                size="small"
                                style={{ paddingInline: 16, fontSize: 12 }}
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
