import { useState } from "react";
import { Plus } from "lucide-react";
import { motion } from "motion/react";
import {
  aiTeamApi,
  type AiTeamExperience,
  type AiTeamRequirement,
} from "../../../api/modules/octopBot";
import type { ToastFn } from "../TeamAndRoleModals";
import { HumanAvatar } from "./TaskBoardView";
import styles from "../AiTeamWorkspace.module.less";

export type ExpStatusFilter = "all" | "rule" | "experience";

export interface ExperienceLibraryViewProps {
  currentUserId?: number;
  requirements: AiTeamRequirement[];
  experiences: AiTeamExperience[];
  statusFilter: ExpStatusFilter;
  searchQuery?: string;
  onChangeFilter: (next: ExpStatusFilter) => void;
  onCreateRule: () => void;
  onEditRequirement: (req: AiTeamRequirement) => void;
  onEditExperience: (exp: AiTeamExperience) => void;
  onDisableExperience?: (exp: AiTeamExperience) => Promise<void>;
  onReload: () => Promise<unknown>;
  toast: ToastFn;
}

export function ExperienceLibraryView({
  currentUserId,
  requirements,
  experiences,
  statusFilter,
  searchQuery = "",
  onChangeFilter,
  onCreateRule,
  onEditRequirement,
  onEditExperience,
  onDisableExperience,
  onReload,
  toast,
}: ExperienceLibraryViewProps) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const q = searchQuery.trim().toLowerCase();

  const visibleReqs = requirements.filter((r) => {
    if (statusFilter === "experience") return false;
    if (!q) return true;
    return (
      r.title.toLowerCase().includes(q) ||
      r.statement.toLowerCase().includes(q) ||
      (r.confirmed_by_name || "").toLowerCase().includes(q)
    );
  });

  const visibleExps = experiences.filter((e) => {
    if (statusFilter === "rule") return false;
    if (!q) return true;
    return (
      e.title.toLowerCase().includes(q) ||
      (e.action_steps || "").toLowerCase().includes(q) ||
      (e.applicable_when || "").toLowerCase().includes(q) ||
      (e.author_name || e.reviewed_by_name || "").toLowerCase().includes(q)
    );
  });

  const totalCount = requirements.length + experiences.length;

  const toggleReqEnabled = async (req: AiTeamRequirement) => {
    const isActive = req.status === "active";
    setBusyKey(`req:${req.req_id}`);
    try {
      await aiTeamApi.updateRequirement(
        req.req_id,
        isActive ? { revoke: true } : { enable: true },
      );
      toast(
        isActive
          ? `已停用要求「${req.title}」`
          : `已重新启用要求「${req.title}」`,
        "info",
      );
      await onReload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "操作失败", "error");
    } finally {
      setBusyKey(null);
    }
  };

  const toggleExpEnabled = async (exp: AiTeamExperience) => {
    const isActive = exp.status === "published";
    setBusyKey(`exp:${exp.exp_id}`);
    try {
      if (isActive) {
        if (onDisableExperience) {
          await onDisableExperience(exp);
        } else {
          await aiTeamApi.disableExperience(exp.exp_id);
          toast(`已停用经验「${exp.title}」`, "info");
          await onReload();
        }
      } else {
        await aiTeamApi.publishExperience(exp.exp_id, {});
        toast(`已启用经验「${exp.title}」`, "success");
        await onReload();
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "操作失败", "error");
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <section className={`${styles.widePane} ${styles.viewEnter}`}>
      <div className={styles.colHeader}>
        <div className={styles.colTitleGroup}>
          <div className={styles.colTitle}>
            团队要求 · 大家定下的要求和总结的经验
          </div>
          <div className={styles.colSub}>
            成员定下的要求和总结的经验统一放在这里，发起新任务时 AI
            会自动按此执行
          </div>
        </div>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          <div className={styles.boardFilterPills}>
            {(
              [
                ["all", `全部 (${totalCount})`],
                ["rule", "团队要求"],
                ["experience", "总结的经验"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`${styles.boardFilterPill} ${
                  statusFilter === key ? styles.boardFilterPillActive : ""
                }`}
                onClick={() => onChangeFilter(key)}
              >
                {statusFilter === key && (
                  <motion.span
                    layoutId="exp-filter-pill"
                    className={styles.filterActiveBg}
                    transition={{ type: "spring", stiffness: 520, damping: 38 }}
                  />
                )}
                <span className={styles.filterLabelText}>{label}</span>
              </button>
            ))}
          </div>
          <button
            type="button"
            data-tour-target="create-rule-btn"
            className={`${styles.btnPrimary} ${styles.btnSm}`}
            onClick={onCreateRule}
          >
            <Plus size={13} />
            <span>新增要求</span>
          </button>
        </div>
      </div>

      <div className={styles.expGrid}>
        {visibleReqs.length === 0 && visibleExps.length === 0 ? (
          <div className={styles.emptyBox} style={{ gridColumn: "1 / -1" }}>
            当前筛选下暂无团队要求或经验。你可以在「我的
            AI」聊出结论后点「记为团队要求」，或点击右上角「新增要求」。
          </div>
        ) : (
          <>
            {visibleReqs.map((req) => {
              const enabled = req.status === "active";
              const authorName = req.confirmed_by_name || "团队成员";
              const canEdit =
                !currentUserId ||
                !req.confirmed_by ||
                req.confirmed_by === currentUserId;
              return (
                <div
                  key={`req:${req.req_id}`}
                  className={styles.expCard}
                  style={enabled ? undefined : { opacity: 0.62 }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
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
                      <HumanAvatar
                        userId={req.confirmed_by}
                        name={authorName}
                      />
                      <strong style={{ fontSize: 12.5 }}>
                        {authorName} · 团队要求
                      </strong>
                    </div>
                    <span
                      className={`${styles.statusPill} ${
                        enabled ? styles.pillGreen : ""
                      }`}
                      style={
                        enabled
                          ? undefined
                          : {
                              background: "var(--bg-surface-2)",
                              color: "var(--text-muted)",
                            }
                      }
                    >
                      {enabled
                        ? `生效中 · 第 ${req.version || 1} 版`
                        : "已停用"}
                    </span>
                  </div>

                  <div style={{ fontSize: 14, fontWeight: 700 }}>
                    {req.title}
                  </div>
                  <div
                    style={{
                      fontSize: 13,
                      color: "var(--text-secondary)",
                      lineHeight: 1.55,
                      flex: 1,
                    }}
                  >
                    {req.statement}
                  </div>

                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingTop: 8,
                      borderTop: "1px solid var(--border-subtle)",
                      gap: 8,
                    }}
                  >
                    <span
                      style={{
                        fontSize: 12,
                        color: "var(--accent-purple)",
                        fontWeight: 600,
                      }}
                    >
                      已有 {req.used_task_count ?? 0} 个任务自动按此执行
                    </span>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      {canEdit ? (
                        <button
                          type="button"
                          className={styles.iconChipBtn}
                          onClick={() => onEditRequirement(req)}
                        >
                          修改要求
                        </button>
                      ) : (
                        <span
                          style={{
                            fontSize: 11.5,
                            color: "var(--text-muted)",
                          }}
                        >
                          由 {authorName} 维护
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={busyKey === `req:${req.req_id}`}
                        className={styles.iconChipBtn}
                        onClick={() => void toggleReqEnabled(req)}
                      >
                        {enabled ? "停用" : "启用"}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}

            {visibleExps.map((exp) => {
              const enabled = exp.status === "published";
              const isCandidate = exp.status === "candidate";
              const authorName =
                exp.author_name || exp.reviewed_by_name || "团队成员";
              const statement = exp.action_steps || exp.applicable_when;
              return (
                <div
                  key={`exp:${exp.exp_id}`}
                  className={styles.expCard}
                  style={enabled || isCandidate ? undefined : { opacity: 0.62 }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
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
                      <HumanAvatar
                        userId={exp.author_user_id}
                        name={authorName}
                      />
                      <strong style={{ fontSize: 12.5 }}>
                        {authorName} · 总结的经验
                      </strong>
                    </div>
                    <span
                      className={`${styles.statusPill} ${
                        enabled
                          ? styles.pillGreen
                          : isCandidate
                          ? styles.pillAmber
                          : ""
                      }`}
                      style={
                        enabled || isCandidate
                          ? undefined
                          : {
                              background: "var(--bg-surface-2)",
                              color: "var(--text-muted)",
                            }
                      }
                    >
                      {enabled
                        ? `生效中 · 第 ${exp.version || 1} 版`
                        : isCandidate
                        ? "待确认生效"
                        : "已停用"}
                    </span>
                  </div>

                  <div style={{ fontSize: 14, fontWeight: 700 }}>
                    {exp.title}
                  </div>
                  <div
                    style={{
                      fontSize: 13,
                      color: "var(--text-secondary)",
                      lineHeight: 1.55,
                      flex: 1,
                    }}
                  >
                    {statement}
                  </div>

                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingTop: 8,
                      borderTop: "1px solid var(--border-subtle)",
                      gap: 8,
                    }}
                  >
                    <span
                      style={{
                        fontSize: 12,
                        color: "var(--accent-purple)",
                        fontWeight: 600,
                      }}
                    >
                      已有 {exp.used_task_count ?? 0} 个任务自动按此执行
                    </span>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <button
                        type="button"
                        className={styles.iconChipBtn}
                        onClick={() => onEditExperience(exp)}
                      >
                        {isCandidate ? "确认启用" : "修改经验"}
                      </button>
                      <button
                        type="button"
                        disabled={busyKey === `exp:${exp.exp_id}`}
                        className={styles.iconChipBtn}
                        onClick={() => void toggleExpEnabled(exp)}
                      >
                        {enabled ? "停用" : "启用"}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>
    </section>
  );
}
