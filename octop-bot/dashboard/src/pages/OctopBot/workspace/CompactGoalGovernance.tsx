import { FolderClosed, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AiTeamOverview } from "../../../api/modules/octopBot/aiTeamTypes";
import type { ControlledGoal } from "../../../api/modules/octopBot/controlledGoals";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { runnerNames } from "../../Chat/components/PersonalExecutionOptions";
import { GoalExecutionSteps } from "./GoalExecutionSteps";
import { GoalInbox } from "./GoalInbox";
import { GoalRepoGrantsPanel } from "./GoalRepoGrantsPanel";
import styles from "./CompactGoalGovernance.module.less";

export function CompactGoalGovernance({
  groupId,
  goal,
  overview,
  liveTask,
  focusStepId,
  mode,
  visibility,
  workspace,
  revoked,
  onControl,
  onOpenThread,
}: {
  groupId: string;
  goal: ControlledGoal;
  overview: AiTeamOverview;
  liveTask?: LinkedTaskMessage | null;
  focusStepId?: string | null;
  mode: string;
  visibility: string;
  workspace?: string;
  revoked: boolean;
  onControl: () => void;
  onOpenThread?: () => void;
}) {
  const { t } = useTranslation();
  const plan = goal.plan;
  const live = revoked ? null : liveTask;
  const steps = live?.execution_steps ?? [];
  const failedSteps = steps.filter((step) => step.status === "failed");
  const expertNames = Array.from(
    new Set(
      [
        ...(steps.map((step) => step.expert_name).filter(Boolean) as string[]),
        ...(live?.selected_experts ?? []),
        ...(plan.experts?.map((expert) => expert.name) ?? []),
      ].filter(Boolean),
    ),
  );
  const firstStep = steps[0];
  const runnerLabel =
    firstStep?.runner === "direct"
      ? t("chat.publishTask.execution.direct", "直连模型")
      : firstStep?.runner
      ? runnerNames[firstStep.runner] || firstStep.runner
      : "";
  const modelLabel = [runnerLabel, firstStep?.model, firstStep?.effort]
    .filter(Boolean)
    .join(" · ");
  const title = live?.title || goal.name || plan.intent.goal;
  const isOwner = goal.owner_id === overview.current_user.id;
  const canDecide = isOwner || plan.decider === overview.current_user.id;

  return (
    <div className={styles.root}>
      <section
        className={styles.summaryCard}
        data-testid="compact-governance-summary"
      >
        <strong className={styles.title} title={title}>
          {title}
        </strong>
        <dl className={styles.facts}>
          <div>
            <dt>{t("handoffPane.contributor", "执行专家")}</dt>
            <dd>{expertNames.join(" / ") || t("handoffPane.chief", "小o")}</dd>
          </div>
          <div>
            <dt>{t("controlledGoal.mode")}</dt>
            <dd>{mode}</dd>
          </div>
          {modelLabel && (
            <div>
              <dt>{t("handoffPane.modelConfigLabel", "模型配置")}</dt>
              <dd>
                <code>{modelLabel}</code>
              </dd>
            </div>
          )}
          {workspace && !revoked && (
            <div>
              <dt>{t("controlledGoal.project", "工作区")}</dt>
              <dd>{workspace}</dd>
            </div>
          )}
          <div>
            <dt>{t("controlledGoal.visibility")}</dt>
            <dd>
              {visibility} ·{" "}
              {t("chat.publishTask.execution.budget", "上限 {{n}}", {
                n: plan.intent.action_budget,
              })}
            </dd>
          </div>
        </dl>
      </section>

      {plan.intent.source_ids.length > 0 ? (
        <GoalRepoGrantsPanel
          groupId={groupId}
          isOwner={isOwner}
          canDecide={canDecide}
          goalRevoked={revoked}
        />
      ) : workspace && !revoked ? (
        <section className={styles.scopeCard} data-tone="workspace">
          <FolderClosed size={15} aria-hidden />
          <div>
            <strong>
              {t("workspaceDelegation.copy", { name: workspace })}
            </strong>
            <p>
              {t(
                "chat.publishTask.execution.breakdownHint",
                "专家在独立副本中操作文件。小o负责合并，遇到冲突会保留原文件并告诉你。",
              )}
            </p>
          </div>
        </section>
      ) : (
        <section className={styles.scopeCard} data-tone="safe">
          <ShieldCheck size={15} aria-hidden />
          <div>
            <strong>
              {t(
                "handoffPane.textOnlyScopeTitle",
                "权限范围：纯文本模式（零目录写入）",
              )}
            </strong>
            <p>
              {t(
                "handoffPane.textOnlyScopeDesc",
                "未绑定本地工作区或代码仓，不会读写本地文件。",
              )}
            </p>
          </div>
        </section>
      )}

      {failedSteps.length > 0 && (
        <section className={styles.sectionCard}>
          <div className={styles.sectionTitle}>
            {t("privateHandoff.failedStep", "查看失败步骤")} (
            {failedSteps.length})
          </div>
          <GoalExecutionSteps
            steps={failedSteps}
            linkId={live?.link_id}
            strategy={live?.strategy ?? plan.strategy}
            focusStepId={focusStepId}
            onOpenThread={onOpenThread}
          />
        </section>
      )}

      <section className={styles.sectionCard}>
        <GoalInbox
          key={String(revoked)}
          groupId={groupId}
          workspaceId={goal.workspace_id}
          userId={overview.current_user.id}
          ownerId={goal.owner_id}
          onControl={onControl}
          embedded
        />
      </section>
    </div>
  );
}
