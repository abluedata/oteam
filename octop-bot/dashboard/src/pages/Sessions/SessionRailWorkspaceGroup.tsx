import { LocalFileMenu } from "../../components/LocalFileMenu";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "antd";
import {
  ChevronDown,
  ChevronRight,
  Columns2,
  Folder,
  GitBranch,
  Plus,
} from "lucide-react";
import type {
  LocalSessionSummary,
  LocalSessionWorkspaceGroup,
} from "../../api/modules/localSessions";
import { formatRelativeAge } from "./SessionProviderBadge";
import styles from "./SessionsRail.module.less";

const DEFAULT_VISIBLE_PER_WORKSPACE = 5;

export interface WorkspaceTreeNode {
  group: LocalSessionWorkspaceGroup;
  activeWorktrees: LocalSessionWorkspaceGroup[];
  emptyWorktrees: LocalSessionWorkspaceGroup[];
}

export function SessionRow({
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

  const btnClass = [
    styles.sessionRowBtn,
    selected
      ? styles.sessionRowSelected
      : opened
      ? styles.sessionRowOpened
      : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={styles.sessionRowWrap}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        className={btnClass}
        data-testid={`local-session-row-${session.session_key}`}
        onClick={(e) => onClick(Boolean(e.ctrlKey || e.metaKey))}
        title={session.title}
      >
        <span className={styles.sessionRowTitle}>{session.title}</span>
        {session.is_turn_active && (
          <span
            className={styles.runningDot}
            aria-label={t("workspaceSessions.statusRunning", "运行中")}
          />
        )}
        {age && <span className={styles.sessionRowAge}>{age}</span>}
      </button>
      {showSplitAction && (
        <Tooltip title={t("workspaceSessions.openInSplit", "在右侧分屏中打开")}>
          <button
            type="button"
            className={styles.iconBtn}
            style={{ width: 22, height: 22 }}
            data-testid={`split-session-btn-${session.session_key}`}
            aria-label={t("workspaceSessions.openInSplit", "在右侧分屏中打开")}
            onClick={onSplit}
          >
            <Columns2 size={12} />
          </button>
        </Tooltip>
      )}
    </div>
  );
}

interface GroupProps {
  node: WorkspaceTreeNode;
  disambiguateName?: boolean;
  collapsedMap: Record<string, boolean>;
  forceExpand?: boolean;
  selectedSessionKey: string | null;
  openSet: Set<string>;
  canSplit: boolean;
  onToggleCollapse: (workspaceId: string) => void;
  onMore: (id: string) => void;
  onSelectSession: (
    session: LocalSessionSummary,
    options?: { split?: boolean },
  ) => void;
  onCreateSession: (
    workspaceId?: string | null,
    options?: { split?: boolean },
  ) => void;
}

function parentFolderHint(rawPath: string): string {
  const parts = rawPath
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .split("/")
    .filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 2] : "";
}

export function SessionRailWorkspaceGroup({
  node,
  disambiguateName = false,
  collapsedMap,
  forceExpand = false,
  selectedSessionKey,
  openSet,
  canSplit,
  onToggleCollapse,
  onMore,
  onSelectSession,
  onCreateSession,
}: GroupProps) {
  const { t } = useTranslation();
  const [emptyWtOpen, setEmptyWtOpen] = useState(false);

  const { group, activeWorktrees, emptyWorktrees } = node;
  const parentHint = disambiguateName
    ? parentFolderHint(group.workspace_path)
    : "";
  const displayWorkspaceName = parentHint
    ? `${group.workspace_name} · ${parentHint}`
    : group.workspace_name;
  const collapsed = !forceExpand && Boolean(collapsedMap[group.workspace_id]);
  const totalProjectSessions =
    group.sessions.length +
    activeWorktrees.reduce((sum, wt) => sum + wt.sessions.length, 0);
  const headerCount = collapsed ? totalProjectSessions : group.sessions.length;

  const renderSessions = (
    target: LocalSessionWorkspaceGroup,
    showEmptyNotice: boolean,
  ) => {
    const visible = target.sessions.slice(0, DEFAULT_VISIBLE_PER_WORKSPACE);
    const remaining = target.sessions.length - DEFAULT_VISIBLE_PER_WORKSPACE;

    if (target.sessions.length === 0) {
      if (!showEmptyNotice) return null;
      return (
        <div className={styles.wsEmpty}>
          {t("workspaceSessions.noSessionsInWs", "暂无会话")}
        </div>
      );
    }
    return (
      <>
        <div className={styles.sessionList}>
          {visible.map((session) => (
            <SessionRow
              key={session.session_key}
              session={session}
              selected={selectedSessionKey === session.session_key}
              opened={openSet.has(session.session_key)}
              canSplit={canSplit}
              onClick={(split) => onSelectSession(session, { split })}
              onSplit={() => onSelectSession(session, { split: true })}
            />
          ))}
        </div>
        {remaining > 0 && (
          <button
            type="button"
            className={styles.moreToggle}
            onClick={() => onMore(target.workspace_id)}
          >
            {t("workspaceSessions.moreCount", {
              count: remaining,
              defaultValue: `+ 还有 ${remaining} 个`,
            })}
            <ChevronRight size={12} aria-hidden />
          </button>
        )}
      </>
    );
  };

  return (
    <div
      className={styles.projectGroup}
      data-testid={`workspace-group-${group.workspace_id}`}
    >
      <div className={styles.wsRow}>
        <LocalFileMenu path={group.workspace_path} folder>
          <button
            type="button"
            className={styles.wsToggle}
            aria-expanded={!collapsed}
            title={group.workspace_path || displayWorkspaceName}
            onClick={() => onToggleCollapse(group.workspace_id)}
          >
            {group.is_worktree ? (
              <GitBranch size={13} className={styles.wsIcon} />
            ) : (
              <Folder size={13} className={styles.wsIcon} />
            )}
            <span className={styles.wsName}>{displayWorkspaceName}</span>
            {headerCount > 0 && (
              <span className={styles.wsCount}>{headerCount}</span>
            )}
          </button>
        </LocalFileMenu>
        <Tooltip
          title={t("workspaceSessions.newSessionInWorkspace", {
            name: group.workspace_name,
            defaultValue: `在 ${group.workspace_name} 新建会话`,
          })}
        >
          <button
            type="button"
            className={styles.iconBtn}
            style={{ width: 22, height: 22 }}
            data-testid={`new-session-ws-${group.workspace_id}`}
            aria-label={t("workspaceSessions.newSessionInWorkspace", {
              name: group.workspace_name,
              defaultValue: `在 ${group.workspace_name} 新建会话`,
            })}
            onClick={() => onCreateSession(group.workspace_id)}
          >
            <Plus size={12} />
          </button>
        </Tooltip>
      </div>

      {!collapsed && (
        <>
          {renderSessions(group, activeWorktrees.length === 0)}

          {activeWorktrees.map((wt) => {
            const wtCollapsed =
              !forceExpand && Boolean(collapsedMap[wt.workspace_id]);
            const wtName = wt.branch || wt.workspace_name;
            return (
              <div key={wt.workspace_id} className={styles.worktreeBlock}>
                <div className={styles.worktreeRow}>
                  <LocalFileMenu path={wt.workspace_path} folder>
                    <button
                      type="button"
                      className={styles.worktreeToggle}
                      aria-expanded={!wtCollapsed}
                      onClick={() => onToggleCollapse(wt.workspace_id)}
                    >
                      <GitBranch size={12} className={styles.wsIcon} />
                      <span className={styles.wsName}>{wtName}</span>
                      <span className={styles.wsCount}>
                        {wt.sessions.length}
                      </span>
                    </button>
                  </LocalFileMenu>
                  <Tooltip
                    title={t("workspaceSessions.newSessionInWorkspace", {
                      name: wtName,
                      defaultValue: `在 ${wtName} 新建会话`,
                    })}
                  >
                    <button
                      type="button"
                      className={styles.iconBtn}
                      style={{ width: 20, height: 20 }}
                      data-testid={`new-session-ws-${wt.workspace_id}`}
                      aria-label={t("workspaceSessions.newSessionInWorkspace", {
                        name: wtName,
                        defaultValue: `在 ${wtName} 新建会话`,
                      })}
                      onClick={() => onCreateSession(wt.workspace_id)}
                    >
                      <Plus size={11} />
                    </button>
                  </Tooltip>
                </div>
                {!wtCollapsed && renderSessions(wt, false)}
              </div>
            );
          })}

          {emptyWorktrees.length > 0 && (
            <div className={styles.worktreeBlock}>
              <button
                type="button"
                className={styles.emptyWorktreesToggle}
                aria-expanded={emptyWtOpen}
                onClick={() => setEmptyWtOpen((v) => !v)}
              >
                {emptyWtOpen ? (
                  <ChevronDown size={11} />
                ) : (
                  <ChevronRight size={11} />
                )}
                <span>
                  {t("workspaceSessions.emptyWorktreesCount", {
                    count: emptyWorktrees.length,
                    defaultValue: `${emptyWorktrees.length} 个 worktree 没有对话`,
                  })}
                </span>
              </button>
              {emptyWtOpen &&
                emptyWorktrees.map((wt) => {
                  const wtName = wt.branch || wt.workspace_name;
                  return (
                    <div key={wt.workspace_id} className={styles.worktreeRow}>
                      <LocalFileMenu path={wt.workspace_path} folder>
                        <span className={styles.worktreeToggle}>
                          <GitBranch size={11} className={styles.wsIcon} />
                          <span className={styles.wsName}>{wtName}</span>
                        </span>
                      </LocalFileMenu>
                      <Tooltip
                        title={t("workspaceSessions.newSessionInWorkspace", {
                          name: wtName,
                          defaultValue: `在 ${wtName} 新建会话`,
                        })}
                      >
                        <button
                          type="button"
                          className={styles.iconBtn}
                          style={{ width: 20, height: 20 }}
                          data-testid={`new-session-ws-${wt.workspace_id}`}
                          aria-label={t(
                            "workspaceSessions.newSessionInWorkspace",
                            {
                              name: wtName,
                              defaultValue: `在 ${wtName} 新建会话`,
                            },
                          )}
                          onClick={() => onCreateSession(wt.workspace_id)}
                        >
                          <Plus size={11} />
                        </button>
                      </Tooltip>
                    </div>
                  );
                })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
