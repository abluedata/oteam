import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  LocalSessionWorkspaceGroup,
  LocalSessionSummary,
} from "../../api/modules/localSessions";
import { SessionRow } from "./SessionRailWorkspaceGroup";
import styles from "./SessionsRail.module.less";

interface Props {
  sessions: LocalSessionSummary[];
  statusFilter: "all" | "running";
  selectedSessionKey: string | null;
  openSet: Set<string>;
  canSplit: boolean;
  onMore: () => void;
  onSelectSession: (
    session: LocalSessionSummary,
    options?: { split?: boolean },
  ) => void;
}

export function SessionRailActivitySections({
  sessions,
  statusFilter,
  selectedSessionKey,
  openSet,
  canSplit,
  onMore,
  onSelectSession,
}: Props) {
  const { t } = useTranslation();
  const running = sessions.filter((session) => session.is_turn_active);
  const recent = sessions.filter((session) => !session.is_turn_active);
  const sections = [
    {
      id: "running",
      title: t("workspaceSessions.runningSection", "进行中"),
      sessions: running,
    },
    ...(statusFilter === "all"
      ? [
          {
            id: "recent",
            title: t("workspaceSessions.recentSection", "最近"),
            sessions: recent,
          },
        ]
      : []),
  ];

  return sections.map((section) => {
    if (section.sessions.length === 0) return null;
    const limited = section.id === "recent";
    const visible = limited ? section.sessions.slice(0, 3) : section.sessions;
    const remaining = section.sessions.length - 3;
    return (
      <section
        key={section.id}
        className={styles.projectGroup}
        aria-label={section.title}
        data-testid={`sessions-${section.id}-section`}
      >
        <div className={styles.sectionHeader}>
          <span className={styles.sectionLabel}>{section.title}</span>
        </div>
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
        {section.id === "recent" && remaining > 0 && (
          <button type="button" className={styles.moreToggle} onClick={onMore}>
            {t("workspaceSessions.moreCount", {
              count: remaining,
              defaultValue: `+ 还有 ${remaining} 个`,
            })}
            <ChevronRight size={12} aria-hidden />
          </button>
        )}
      </section>
    );
  });
}

export function SessionRailDetail({
  workspace,
  sessions,
  onBack,
  selectedSessionKey,
  openSet,
  canSplit,
  onSelectSession,
}: Omit<Props, "statusFilter" | "onMore"> & {
  workspace?: LocalSessionWorkspaceGroup;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <button
        type="button"
        autoFocus
        className={styles.detailBack}
        onClick={onBack}
      >
        <ChevronLeft size={15} aria-label={t("common.back", "返回")} />
        <span className={styles.wsName}>
          {workspace
            ? (workspace.is_worktree && workspace.branch) ||
              workspace.workspace_name
            : t("workspaceSessions.recentSection", "最近")}
        </span>
        <span className={styles.wsCount}>
          {t("workspaceSessions.sessionTotal", {
            count: sessions.length,
            defaultValue: "{{count}} 个会话",
          })}
        </span>
      </button>
      <div className={styles.railScroll} data-testid="session-detail-list">
        {sessions.map((session) => (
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
    </>
  );
}
