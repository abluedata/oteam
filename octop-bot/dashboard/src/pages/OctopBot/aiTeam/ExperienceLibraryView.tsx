import { useState } from "react";
import { Button, Popconfirm, Space, Tag } from "antd";
import { motion } from "motion/react";
import {
  aiTeamApi,
  type AiTeamExperience,
} from "../../../api/modules/octopBot";
import type { ToastFn } from "../TeamAndRoleModals";
import styles from "../AiTeamWorkspace.module.less";

export type ExpStatusFilter = "all" | "candidate" | "published" | "disabled";

export interface ExperienceLibraryViewProps {
  experiences: AiTeamExperience[];
  statusFilter: ExpStatusFilter;
  onChangeFilter: (next: ExpStatusFilter) => void;
  onEditExperience: (exp: AiTeamExperience) => void;
  onDisableExperience?: (exp: AiTeamExperience) => Promise<void>;
  onReload: () => Promise<unknown>;
  toast: ToastFn;
}

export function ExperienceLibraryView({
  experiences,
  statusFilter,
  onChangeFilter,
  onEditExperience,
  onDisableExperience,
  onReload,
  toast,
}: ExperienceLibraryViewProps) {
  const [disablingId, setDisablingId] = useState<string | null>(null);

  return (
    <section className={`${styles.widePane} ${styles.viewEnter}`}>
      <div className={styles.colHeader}>
        <div className={styles.colTitleGroup}>
          <div className={styles.colTitle}>团队经验 · 8 字段治理库</div>
          <div className={styles.colSub}>
            任务验收与经验发布彻底解耦；未审核候选绝不进入新任务自动匹配
          </div>
        </div>
        <div className={styles.boardFilterPills}>
          {(
            [
              ["all", "全部"],
              ["candidate", "待审核"],
              ["published", "已发布生效"],
              ["disabled", "已停用"],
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
      </div>
      <div className={styles.expGrid}>
        {experiences
          .filter((e) => statusFilter === "all" || e.status === statusFilter)
          .map((exp) => (
            <div key={exp.exp_id} className={styles.expCard}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <strong style={{ fontSize: 14 }}>
                  #{exp.exp_id} v{exp.version}
                </strong>
                <Tag
                  color={
                    exp.status === "published"
                      ? "green"
                      : exp.status === "disabled"
                      ? "default"
                      : "orange"
                  }
                >
                  {exp.status === "published"
                    ? "已发布生效"
                    : exp.status === "disabled"
                    ? "已停用"
                    : "待审核"}
                </Tag>
              </div>
              <div style={{ fontSize: 14, fontWeight: 600 }}>{exp.title}</div>
              <div style={{ fontSize: 12.5 }}>
                <strong>适用条件：</strong>
                {exp.applicable_when}
              </div>
              <div style={{ fontSize: 12.5 }}>
                <strong>不适用条件：</strong>
                {exp.not_applicable_when}
              </div>
              <div style={{ fontSize: 12.5 }}>
                <strong>执行步骤：</strong>
                {exp.action_steps}
              </div>
              {exp.source_revision_note && (
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  {exp.source_revision_note}
                </div>
              )}
              <Space size={8} style={{ marginTop: 4 }}>
                <Button
                  size="small"
                  type="primary"
                  onClick={() => onEditExperience(exp)}
                >
                  {exp.status === "published"
                    ? "编辑 / 升级版本"
                    : exp.status === "disabled"
                    ? "重新启用"
                    : "审核并发布"}
                </Button>
                {exp.status === "published" && (
                  <Popconfirm
                    title="确认停用这条团队经验？"
                    description="停用后不再自动应用到后续新任务，可在提示条中一键撤销。"
                    okText="确认停用"
                    cancelText="取消"
                    okButtonProps={{ danger: true }}
                    onConfirm={() => {
                      setDisablingId(exp.exp_id);
                      const run = onDisableExperience
                        ? onDisableExperience(exp)
                        : aiTeamApi
                            .disableExperience(exp.exp_id)
                            .then(() => {
                              toast(`已停用经验 #${exp.exp_id}`, "info");
                              return onReload();
                            });
                      void Promise.resolve(run).finally(() =>
                        setDisablingId(null),
                      );
                    }}
                  >
                    <Button
                      size="small"
                      danger
                      loading={disablingId === exp.exp_id}
                    >
                      停用
                    </Button>
                  </Popconfirm>
                )}
              </Space>
            </div>
          ))}
      </div>
    </section>
  );
}
