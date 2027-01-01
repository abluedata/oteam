import { motion } from "motion/react";
import type {
  AiTeamExperience,
  AiTeamHumanRequest,
  AiTeamRequirement,
  AiTeamTaskSummary,
} from "../../../../api/modules/octopBot";
import { partitionUserPendingItems } from "../../aiTeamUtils";
import styles from "../../AiTeamWorkspace.module.less";
import { HumanAvatar } from "./DecisionRequestCard";

export type BoardStatusFilter = "pending" | "in_progress" | "approved";

export interface RecentRuleItem {
  id: string;
  kindLabel: string;
  authorId?: number | null;
  authorName: string;
  title: string;
  statement?: string;
  usedCount: number;
}

export function deriveTaskBoardData(params: {
  tasks: AiTeamTaskSummary[];
  humanRequests: AiTeamHumanRequest[];
  pendingCollaborations: AiTeamTaskSummary[];
  requirements: AiTeamRequirement[];
  experiences: AiTeamExperience[];
  boardStatusFilter: BoardStatusFilter;
  onlySopFilter?: boolean;
  myId: number;
  searchQuery: string;
}) {
  const {
    tasks,
    humanRequests,
    pendingCollaborations,
    requirements,
    experiences,
    boardStatusFilter,
    onlySopFilter = false,
    myId,
    searchQuery,
  } = params;
  const q = searchQuery.trim().toLowerCase();

  const { myPendingReqs, myCollabTasks, myOwnerWaitingTasks } =
    partitionUserPendingItems({
      tasks,
      humanRequests,
      pendingCollaborations,
      userId: myId,
    });

  const visibleTasks = tasks.filter((t) => {
    if (onlySopFilter && !t.sop_summary) return false;
    if (!q) return true;
    return (
      t.name.toLowerCase().includes(q) ||
      (t.goal || "").toLowerCase().includes(q) ||
      (t.owner_name || "").toLowerCase().includes(q) ||
      (t.creator_name || "").toLowerCase().includes(q) ||
      (t.code_source?.name || "").toLowerCase().includes(q) ||
      (t.code_source?.branch || "").toLowerCase().includes(q) ||
      (t.sop_summary?.sop_name || "").toLowerCase().includes(q)
    );
  });
  const visibleTaskIds = new Set(visibleTasks.map((t) => t.group_id));

  const filteredPendingReqs = myPendingReqs.filter((r) => {
    if (!q) return true;
    return (
      visibleTaskIds.has(r.group_id) ||
      (r.task_title || "").toLowerCase().includes(q) ||
      r.question.toLowerCase().includes(q) ||
      (r.from_user_name || "").toLowerCase().includes(q)
    );
  });
  const filteredCollabTasks = myCollabTasks.filter((t) =>
    visibleTaskIds.has(t.group_id),
  );
  const filteredOwnerWaitingTasks = myOwnerWaitingTasks.filter((t) =>
    visibleTaskIds.has(t.group_id),
  );
  const pendingCount =
    filteredPendingReqs.length +
    filteredCollabTasks.length +
    filteredOwnerWaitingTasks.length;

  const inProgressTasks = visibleTasks.filter((t) => {
    const isCollab = (t.collaborators ?? []).some((c) => c.user_id === myId);
    const approverId = t.approver_user_id ?? t.owner_user_id;
    const creatorId = t.creator_user_id ?? t.owner_user_id;
    return (
      t.pipeline_stage !== "approved" &&
      (approverId === myId || creatorId === myId || isCollab)
    );
  });
  const approvedTasks = visibleTasks.filter(
    (t) => t.pipeline_stage === "approved",
  );

  const filteredTasks =
    boardStatusFilter === "approved"
      ? approvedTasks
      : boardStatusFilter === "in_progress"
      ? inProgressTasks
      : [];

  const filterCounts: Record<BoardStatusFilter, number> = {
    pending: pendingCount,
    in_progress: inProgressTasks.length,
    approved: approvedTasks.length,
  };

  const displayTaskCount =
    boardStatusFilter === "pending" ? pendingCount : filteredTasks.length;

  const recentRules: RecentRuleItem[] = [
    ...requirements
      .filter((r) => r.status === "active")
      .map((r) => ({
        id: `req:${r.req_id}`,
        kindLabel: "团队要求",
        authorId: r.confirmed_by,
        authorName: r.confirmed_by_name || "团队成员",
        title: r.title,
        statement: r.statement,
        usedCount: r.used_task_count ?? 0,
      })),
    ...experiences
      .filter((e) => e.status === "published")
      .map((e) => ({
        id: `exp:${e.exp_id}`,
        kindLabel: "总结的经验",
        authorId: e.author_user_id,
        authorName: e.author_name || e.reviewed_by_name || "团队成员",
        title: e.title,
        statement: e.action_steps || e.applicable_when,
        usedCount: e.used_task_count ?? 0,
      })),
  ].slice(0, 3);

  return {
    myPendingReqs,
    filteredPendingReqs,
    filteredCollabTasks,
    filteredOwnerWaitingTasks,
    pendingCount,
    filteredTasks,
    filterCounts,
    displayTaskCount,
    recentRules,
  };
}

export interface TaskBoardFilterBarProps {
  boardStatusFilter: BoardStatusFilter;
  filterCounts: Record<BoardStatusFilter, number>;
  showArchived?: boolean;
  onlySopFilter?: boolean;
  displayTaskCount: number;
  onToggleShowArchived?: (next: boolean) => void;
  onToggleOnlySop?: (next: boolean) => void;
  onChangeFilter: (next: BoardStatusFilter) => void;
}

const FILTER_TABS: ReadonlyArray<readonly [BoardStatusFilter, string]> = [
  ["pending", "待处理"],
  ["in_progress", "进行中"],
  ["approved", "已完成"],
];

export function TaskBoardFilterBar({
  boardStatusFilter,
  filterCounts,
  showArchived = false,
  onlySopFilter = false,
  displayTaskCount,
  onToggleShowArchived,
  onToggleOnlySop,
  onChangeFilter,
}: TaskBoardFilterBarProps) {
  return (
    <div className={styles.boardFilterRowInline}>
      <div className={styles.boardFilterLeft}>
        <span className={styles.boardSectionTitle}>所有团队任务</span>
        <div className={styles.boardSegmentedTrack}>
          {FILTER_TABS.map(([key, label]) => {
            const active = boardStatusFilter === key;
            const count = filterCounts[key];
            return (
              <button
                key={key}
                type="button"
                aria-label={label}
                className={`${styles.boardSegBtn} ${
                  active ? styles.boardSegBtnActive : ""
                }`}
                onClick={() => onChangeFilter(key)}
              >
                {active && (
                  <motion.span
                    layoutId="board-filter-pill"
                    className={styles.boardSegActiveBg}
                    transition={{
                      type: "spring",
                      stiffness: 520,
                      damping: 38,
                    }}
                  />
                )}
                <span className={styles.filterLabelText}>{label}</span>
                {count > 0 && (
                  <span
                    aria-hidden="true"
                    className={`${styles.filterCountBadge} ${
                      active ? styles.filterCountBadgeActive : ""
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
      <div className={styles.boardFilterRight}>
        {onToggleOnlySop && (
          <button
            type="button"
            className={`${styles.boardFilterPill} ${
              onlySopFilter ? styles.boardFilterPillActive : ""
            }`}
            onClick={() => onToggleOnlySop(!onlySopFilter)}
          >
            只看套用 SOP
          </button>
        )}
        {onToggleShowArchived && (
          <button
            type="button"
            className={`${styles.boardFilterPill} ${
              showArchived ? styles.boardFilterPillActive : ""
            }`}
            onClick={() => onToggleShowArchived(!showArchived)}
          >
            {showArchived ? "隐藏已归档" : "显示已归档"}
          </button>
        )}
        <span className={styles.boardSectionSub}>
          共 {displayTaskCount} 个团队任务
        </span>
      </div>
    </div>
  );
}

export function TaskBoardRecentRulesSection({
  recentRules,
  onJumpToRules,
}: {
  recentRules: RecentRuleItem[];
  onJumpToRules?: () => void;
}) {
  return (
    <section>
      <div className={styles.boardSectionHead}>
        <span className={styles.boardSectionTitle}>最近新增的团队要求</span>
        <span className={styles.boardSectionSub}>
          AI 会遵循已生效的团队要求，并参考相关经验
        </span>
      </div>
      {recentRules.length === 0 ? (
        <div
          className={styles.boardCardStatic}
          style={{
            padding: "14px 18px",
            color: "var(--text-secondary)",
            fontSize: 13,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <span>暂无生效中的团队要求或总结的经验。</span>
          {onJumpToRules && (
            <button
              type="button"
              className={styles.linkInlineBtn}
              onClick={onJumpToRules}
            >
              查看团队要求 ›
            </button>
          )}
        </div>
      ) : (
        <div className={styles.boardGridSection}>
          {recentRules.map((item) => (
            <div
              key={item.id}
              className={styles.expCard}
              style={{ cursor: onJumpToRules ? "pointer" : "default" }}
              onClick={onJumpToRules}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 7,
                  }}
                >
                  <HumanAvatar userId={item.authorId} name={item.authorName} />
                  <strong style={{ fontSize: 12.5 }}>
                    {item.authorName} · {item.kindLabel}
                  </strong>
                </div>
                <span className={`${styles.statusPill} ${styles.pillGreen}`}>
                  生效中
                </span>
              </div>
              <div style={{ fontSize: 13.5, fontWeight: 700 }}>
                {item.title}
              </div>
              <div
                style={{
                  fontSize: 12.5,
                  color: "var(--text-secondary)",
                  lineHeight: 1.55,
                  flex: 1,
                }}
              >
                {item.statement}
              </div>
              <div className={styles.expCardFoot}>
                <span>已有 {item.usedCount} 个任务自动按此执行</span>
                {onJumpToRules && (
                  <span className={styles.boardCardEnter}>查看 ›</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
