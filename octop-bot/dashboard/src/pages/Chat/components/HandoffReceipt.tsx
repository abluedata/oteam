import { useContext, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { taskParticipants } from "../utils/miraTaskHelpers";
import { HandoffReceipts } from "./HandoffSelection";
import {
  describePersonalStep,
  explainPersonalStepError,
  isKnownPersonalStepError,
} from "./personalStepHelpers";
import styles from "./HandoffReceipt.module.less";

export function HandoffReceipt({
  messageId,
  children,
}: {
  messageId: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const receipts = useContext(HandoffReceipts);
  const task = receipts?.byMessage.get(messageId);
  if (!receipts || !task) return children;

  const request = task.request_text?.trim() || task.title.trim();
  const quote = request && (
    <div className={styles.source} title={request}>
      {request}
    </div>
  );
  if (task.status === "completed") {
    const participants = taskParticipants(task).map((p) => p.name);
    const authors = participants.length
      ? participants
      : task.selected_experts ?? [];
    const number = receipts.roundNumbers?.get(task.group_id) ?? 1;
    const credit = [
      authors.join(" · ") || t("handoffPane.contributor", "执行专家"),
      t("handoffPane.roundNumber", {
        count: number,
        defaultValue: `第 ${number} 轮`,
      }),
      receipts.expert
        ? task.selected_expert_ids?.length === 1 &&
          task.selected_expert_ids[0] === receipts.expert
          ? t("handoffPane.selfHandled", "自行处理")
          : t("handoffPane.namedHandoff", "点名转交")
        : authors.length > 1
        ? t("handoffPane.synthesized", "小o汇总")
        : t("handoffPane.delivered", "小o转交"),
    ].join(" · ");
    return (
      <>
        <div className={styles.credit}>{credit}</div>
        {quote}
        {children}
      </>
    );
  }

  const steps = task.execution_steps ?? [];
  const failures = steps.filter((step) => step.status === "failed");
  const focus = failures.length === 1 ? failures[0] : undefined;
  const explained = failures.filter((step) =>
    isKnownPersonalStepError(step.error),
  );
  // Preserve the report when it may contain partial work or an unrecognized reason.
  const keepReport = !explained.length || explained.length !== steps.length;
  const blocked = explained.some(
    (step) =>
      step.error === "external_tool_blocked" ||
      step.error === "workspace_readonly",
  );
  return (
    <>
      {quote}
      {explained.map((step) => (
        <div key={step.node} className={styles.reason}>
          {steps.length > 1 && (
            <strong>{describePersonalStep(step, task.strategy, t)} · </strong>
          )}
          {step.error === "external_tool_blocked"
            ? t(
                "privateHandoff.blocked",
                "专家调用的工具超出了本次授权范围，任务未完成。",
              )
            : explainPersonalStepError(step.error, t)}
        </div>
      ))}
      {blocked && (
        <div className={styles.reason}>
          {task.workspace_name || task.workspace_mounts?.length
            ? t(
                "privateHandoff.scopeHint",
                "告诉我允许的操作，我可以重新安排。",
              )
            : t(
                "privateHandoff.materialHint",
                "请补充可分享的材料，我可以让专家只根据这些材料分析。",
              )}
        </div>
      )}
      {keepReport && children}
      <button
        type="button"
        className={styles.progress}
        onClick={() => receipts.openDetail(task.group_id, focus?.node)}
      >
        {focus
          ? t("privateHandoff.failedStep", "查看失败步骤")
          : t("chat.workspace.handoffProgress", "查看进度")}
        <ArrowRight size={14} aria-hidden />
      </button>
    </>
  );
}
