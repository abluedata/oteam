import { useState } from "react";
import { motion } from "motion/react";
import {
  aiTeamApi,
  aiTeamSopApi,
  type AiTeamExperience,
  type AiTeamRequirement,
  type SopTemplate,
} from "../../../api/modules/octopBot";
import type { ToastFn } from "../TeamAndRoleModals";
import { SopTemplatesSection } from "./sopCanvas/SopTemplatesSection";
import { HumanAvatar } from "./TaskBoardView";
import styles from "../AiTeamWorkspace.module.less";

export type ExpStatusFilter = "all" | "rule" | "experience" | "sop";

export interface ExperienceLibraryViewProps {
  currentUserId?: number;
  activeTeamId?: string | null;
  requirements: AiTeamRequirement[];
  experiences: AiTeamExperience[];
  sopTemplates?: SopTemplate[];
  statusFilter: ExpStatusFilter;
  searchQuery?: string;
  onChangeFilter: (next: ExpStatusFilter) => void;
  onEditRequirement: (req: AiTeamRequirement) => void;
  onEditExperience: (exp: AiTeamExperience) => void;
  onDisableExperience?: (exp: AiTeamExperience) => Promise<void>;
  onOpenSopStudio?: (sopId: string | null) => void;
  onLaunchWithSop?: (sop: SopTemplate) => void;
  onReload: () => Promise<unknown>;
  toast: ToastFn;
}

export function ExperienceLibraryView({
  currentUserId,
  activeTeamId,
  requirements,
  experiences,
  sopTemplates = [],
  statusFilter,
  searchQuery = "",
  onChangeFilter,
  onEditRequirement,
  onEditExperience,
  onDisableExperience,
  onOpenSopStudio,
  onLaunchWithSop,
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
  const activeCount =
    requirements.filter((r) => r.status === "active").length +
    experiences.filter((e) => e.status === "published").length;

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
    <section className={`${styles.boardWrap} ${styles.viewEnter}`}>
      <div className={styles.boardScroll}>
        <section>
          <div className={styles.boardFilterRowInline}>
            <div className={styles.boardFilterLeft}>
              <div className={styles.boardSegmentedTrack}>
                {(
                  [
                    ["all", "全部", totalCount],
                    ["rule", "团队要求", requirements.length],
                    ["experience", "总结的经验", experiences.length],
                    ["sop", "SOP 画布模板", sopTemplates.length],
                  ] as const
                ).map(([key, label, count]) => {
                  const active = statusFilter === key;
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
                          layoutId="exp-filter-pill"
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
              <span className={styles.boardSectionSub}>
                {activeCount > 0
                  ? `生效中 ${activeCount} 条 · 发起新任务时 AI 自动按此执行`
                  : "发起新任务时 AI 会自动按生效中的要求与经验执行"}
              </span>
            </div>
          </div>

          {statusFilter === "sop" && onOpenSopStudio && onLaunchWithSop ? (
            <SopTemplatesSection
              templates={sopTemplates.filter(
                (s) =>
                  !q ||
                  s.name.toLowerCase().includes(q) ||
                  s.description.toLowerCase().includes(q),
              )}
              onCreateNew={() => onOpenSopStudio(null)}
              onOpenStudio={(id) => onOpenSopStudio(id)}
              onLaunchWithSop={onLaunchWithSop}
              onToggleEnabled={async (sop) => {
                try {
                  await aiTeamSopApi.setEnabled(
                    sop.sop_id,
                    !sop.enabled,
                    activeTeamId,
                  );
                  toast(
                    sop.enabled
                      ? `已停用 SOP「${sop.name}」`
                      : `已启用 SOP「${sop.name}」`,
                    "info",
                  );
                  await onReload();
                } catch (err) {
                  toast(
                    err instanceof Error ? err.message : "操作失败",
                    "error",
                  );
                }
              }}
            />
          ) : (
            <div className={styles.boardGridSection}>
              {visibleReqs.length === 0 && visibleExps.length === 0 ? (
                <div
                  className={styles.emptyBox}
                  style={{ gridColumn: "1 / -1" }}
                >
                  当前筛选下暂无团队要求或经验。你可以在「对话」聊出结论后点「流转到团队
                  → 记为团队要求」，或点击右上角「新增要求」。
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

                        <div className={styles.expCardFoot}>
                          <span>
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
                        style={
                          enabled || isCandidate ? undefined : { opacity: 0.62 }
                        }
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

                        <div className={styles.expCardFoot}>
                          <span>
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
          )}
        </section>
      </div>
    </section>
  );
}
