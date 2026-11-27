import { motion } from "motion/react";
import type { AiTeamTaskSummary } from "../../../api/modules/octopBot";
import { DEFAULT_ROLES, fmtYuan, taskStatusMeta } from "../aiTeamUtils";
import styles from "../AiTeamWorkspace.module.less";

export type BoardStatusFilter =
  | "all"
  | "running"
  | "need_info"
  | "awaiting_human"
  | "approved"
  | "halted";

export interface TaskBoardViewProps {
  tasks: AiTeamTaskSummary[];
  activeGroup: AiTeamTaskSummary | null;
  boardStatusFilter: BoardStatusFilter;
  showArchived?: boolean;
  onToggleShowArchived?: (next: boolean) => void;
  onChangeFilter: (next: BoardStatusFilter) => void;
  onSelectTask: (groupId: string) => void;
}

export function TaskBoardView({
  tasks,
  activeGroup,
  boardStatusFilter,
  showArchived = false,
  onToggleShowArchived,
  onChangeFilter,
  onSelectTask,
}: TaskBoardViewProps) {
  let running = 0;
  let awaiting = 0;
  let attention = 0;
  let usedSum = 0;
  let limitSum = 0;
  for (const t of tasks) {
    const st = taskStatusMeta(t.pipeline_stage);
    if (st.label === "进行中") running += 1;
    else if (st.label === "待测试") awaiting += 1;
    else if (st.label === "待补充" || st.label === "已熔断") attention += 1;
    usedSum += t.budget_used_cents || 0;
    limitSum += t.budget_limit_cents || 2500;
  }

  const filteredBoardTasks =
    boardStatusFilter === "all"
      ? tasks
      : tasks.filter((t) => {
          const label = taskStatusMeta(t.pipeline_stage).label;
          if (boardStatusFilter === "running") return label === "进行中";
          if (boardStatusFilter === "need_info") return label === "待补充";
          if (boardStatusFilter === "awaiting_human") return label === "待测试";
          if (boardStatusFilter === "approved") return label === "已完成";
          if (boardStatusFilter === "halted") return label === "已熔断";
          return true;
        });

  return (
    <section className={`${styles.boardWrap} ${styles.viewEnter}`}>
      <div className={styles.boardKpiStrip}>
        <div className={styles.boardKpiCard}>
          <span className={styles.boardKpiLabel}>进行中任务</span>
          <span
            className={styles.boardKpiVal}
            style={{ color: "var(--fn-color-info, #3b82f6)" }}
          >
            {running}
          </span>
        </div>
        <div className={styles.boardKpiCard}>
          <span className={styles.boardKpiLabel}>待测试确认</span>
          <span
            className={styles.boardKpiVal}
            style={{ color: "var(--accent-blue)" }}
          >
            {awaiting}
          </span>
        </div>
        <div className={styles.boardKpiCard}>
          <span className={styles.boardKpiLabel}>待补充 / 已熔断</span>
          <span
            className={styles.boardKpiVal}
            style={{ color: "var(--accent-amber)" }}
          >
            {attention}
          </span>
        </div>
        <div className={styles.boardKpiCard}>
          <span className={styles.boardKpiLabel}>团队任务总预算</span>
          <span className={styles.boardKpiVal}>
            {fmtYuan(usedSum)}{" "}
            <span
              style={{
                fontSize: 12,
                fontWeight: 500,
                color: "var(--text-muted)",
              }}
            >
              / {fmtYuan(limitSum)}
            </span>
          </span>
        </div>
      </div>

      <div className={styles.boardFilterRow}>
        <div className={styles.boardFilterPills}>
          <span
            style={{
              fontSize: 13.5,
              fontWeight: 700,
              color: "var(--text-primary)",
              marginRight: 6,
            }}
          >
            组织任务巡检看板
          </span>
          {(
            [
              ["all", "全部状态"],
              ["running", "进行中"],
              ["need_info", "待补充"],
              ["awaiting_human", "待测试"],
              ["approved", "已完成"],
              ["halted", "已熔断"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`${styles.boardFilterPill} ${
                boardStatusFilter === key ? styles.boardFilterPillActive : ""
              }`}
              onClick={() => onChangeFilter(key)}
            >
              {boardStatusFilter === key && (
                <motion.span
                  layoutId="board-filter-pill"
                  className={styles.filterActiveBg}
                  transition={{ type: "spring", stiffness: 520, damping: 38 }}
                />
              )}
              <span className={styles.filterLabelText}>{label}</span>
            </button>
          ))}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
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
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
            显示 {filteredBoardTasks.length} / {tasks.length} 个团队交付任务
          </span>
        </div>
      </div>

      <div className={styles.boardGrid}>
        {filteredBoardTasks.length === 0 ? (
          <div className={styles.emptyBox} style={{ gridColumn: "1 / -1" }}>
            {tasks.length === 0
              ? "当前团队还没有交付任务。点击右上「新建任务」发起协作。"
              : "当前筛选状态下暂无匹配任务。"}
          </div>
        ) : (
          filteredBoardTasks.map((task) => {
            const st = taskStatusMeta(task.pipeline_stage);
            const pillCls =
              st.tone === "amber"
                ? styles.pillAmber
                : st.tone === "green"
                ? styles.pillGreen
                : st.tone === "red"
                ? styles.pillRed
                : styles.pillBlue;
            const accentColor =
              st.tone === "amber"
                ? "var(--accent-amber)"
                : st.tone === "green"
                ? "var(--accent-green)"
                : st.tone === "red"
                ? "var(--accent-red)"
                : "var(--accent-blue)";
            const roleNames =
              task.pipeline_roles && task.pipeline_roles.length > 0
                ? task.pipeline_roles.map((r) => r.name).join(" → ")
                : DEFAULT_ROLES.map((r) => r.name).join(" → ");
            const selected = activeGroup?.group_id === task.group_id;
            return (
              <button
                key={task.group_id}
                type="button"
                className={`${styles.boardCard} ${
                  selected ? styles.boardCardSelected : ""
                }`}
                onClick={() => onSelectTask(task.group_id)}
              >
                <div
                  className={styles.boardCardAccent}
                  style={{ background: accentColor }}
                />
                <div className={styles.boardCardBody}>
                  <div className={styles.boardCardHead}>
                    <span className={styles.boardCardTitle}>{task.name}</span>
                    <div style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                      {task.archived_at && (
                        <span className={styles.boardMetaChip}>已归档</span>
                      )}
                      <span className={`${styles.statusPill} ${pillCls}`}>
                        {st.label}
                      </span>
                    </div>
                  </div>
                  <div className={styles.boardCardPipeline}>
                    协作管线：{roleNames}
                  </div>
                  <div className={styles.boardCardMeta}>
                    <span className={styles.boardMetaChip}>
                      版本 v{task.current_version || 0}
                    </span>
                    <span className={styles.boardMetaChip}>
                      负责人：{task.owner_name}
                    </span>
                    <span className={styles.boardMetaChip}>
                      预算 {fmtYuan(task.budget_used_cents)} /{" "}
                      {fmtYuan(task.budget_limit_cents)}
                    </span>
                  </div>
                </div>
                <div className={styles.boardCardFoot}>
                  <span>
                    修订 {task.revision_count}/{task.max_revisions} 轮
                  </span>
                  <span className={styles.boardCardEnter}>进入协作 ›</span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </section>
  );
}
