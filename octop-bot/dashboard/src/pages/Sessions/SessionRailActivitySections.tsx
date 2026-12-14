import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { LocalSessionSummary } from "../../api/modules/localSessions";
import { SessionRow } from "./SessionRailWorkspaceGroup";
import styles from "./SessionsRail.module.less";

interface Props {
  sessions: LocalSessionSummary[];
  statusFilter: "all" | "running";
  selectedSessionKey: string | null;
  openSet: Set<string>;
  canSplit: boolean;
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
  onSelectSession,
}: Props) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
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
    const limited = section.id === "recent" && !expanded;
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
          <button
            type="button"
            className={styles.moreToggle}
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded
              ? t("workspaceSessions.collapseList", "收起")
              : t("workspaceSessions.moreCount", {
                  count: remaining,
                  defaultValue: `+ 还有 ${remaining} 个`,
                })}
          </button>
        )}
      </section>
    );
  });
}
