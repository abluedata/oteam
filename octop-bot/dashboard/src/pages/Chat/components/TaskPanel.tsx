import { useEffect, useRef, useState } from "react";
import { Alert, Button, Segmented, Spin } from "antd";
import {
  CircleAlert,
  Copy,
  FolderClosed,
  Maximize2,
  Minimize2,
  Package,
  ShieldCheck,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { message as antMessage } from "@/utils/antdMessage";
import type { AiTeamOverview } from "../../../api/modules/octopBot";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import {
  GoalExecutionSteps,
  GoalOutcome,
} from "../../OctopBot/workspace/GoalExecutionSteps";
import { ControlledGoalDetail } from "../../OctopBot/workspace/ControlledGoalDetail";
import { resolveTaskDeliverables } from "../utils/miraTaskHelpers";
import { stepStatusTone } from "./personalStepHelpers";
import { TaskFailureDiagnosis } from "./TaskFailureDiagnosis";
import { TaskMarkdown } from "./TaskMarkdown";
import styles from "./TaskPanel.module.less";

export function TaskPanel({
  groupId,
  task,
  focusStepId,
  overview,
  loading,
  onClose,
  showResult = false,
  deliverableOnly = false,
  governanceMode = false,
  failureDiagnosis = false,
  deliveryText,
  onPrefillRetry,
  onResultChange,
}: {
  groupId: string;
  task?: LinkedTaskMessage | null;
  focusStepId?: string | null;
  overview: AiTeamOverview | null;
  loading: boolean;
  onClose: () => void;
  showResult?: boolean;
  deliverableOnly?: boolean;
  governanceMode?: boolean;
  failureDiagnosis?: boolean;
  deliveryText?: string | null;
  onPrefillRetry?: (text: string) => void;
  onResultChange?: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [result, setResult] = useState(showResult);
  const deliverables = resolveTaskDeliverables(task, deliveryText);
  const pureDeliverable = deliverableOnly || (showResult && !onResultChange);
  const showFailure = Boolean(
    !pureDeliverable &&
      !governanceMode &&
      failureDiagnosis &&
      task &&
      !task.revoked,
  );
  const showing = pureDeliverable
    ? true
    : !showFailure &&
      deliverables.hasDeliverables &&
      (onResultChange ? showResult : result);
  const failedCount = (task?.execution_steps ?? []).filter(
    (s) => s.status === "failed",
  ).length;
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    setResult(showResult);
  }, [showResult, focusStepId]);
  useEffect(() => {
    const previous = document.activeElement;
    panel.current?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
    };
  }, []);
  const progress = t("chat.publishTask.execution.progress", "执行进度");
  const deliverableTitle = t("handoffPane.deliverableTitle", "交付产物");
  const governanceTitle = t("handoffPane.taskControlAndAuth", "任务控制与授权");
  const failureTitle = t("handoffPane.failureDiagnosisTitle", "失败诊断");
  const toggle = t(
    expanded ? "chat.publishTask.restorePanel" : "chat.publishTask.expandPanel",
    expanded ? "恢复并排" : "展开详情",
  );
  const copyDelivery = async () => {
    if (!deliverables.deliveryText) return;
    try {
      await navigator.clipboard?.writeText(deliverables.deliveryText);
      antMessage.success(t("common.copied", "已复制"));
    } catch {
      antMessage.error(t("common.copyFailed", "复制失败"));
    }
  };
  return (
    <aside
      tabIndex={-1}
      ref={panel}
      className={styles.panel}
      data-expanded={expanded}
      aria-label={
        pureDeliverable
          ? deliverableTitle
          : showFailure
          ? failureTitle
          : governanceMode
          ? governanceTitle
          : t("chat.publishTask.drawerTitle", "任务详情")
      }
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.stopPropagation();
          if (expanded) setExpanded(false);
          else onClose();
        }
      }}
    >
      <header>
        {pureDeliverable ? (
          <div className={styles.titleCluster}>
            <Package size={16} aria-hidden />
            <strong>{deliverableTitle}</strong>
            {task && !task.revoked && (
              <span
                className={styles.statusBadge}
                data-tone={stepStatusTone(task.status)}
              >
                {t("remote.status." + task.status, task.status)}
              </span>
            )}
          </div>
        ) : showFailure ? (
          <div className={styles.titleCluster}>
            <CircleAlert
              size={16}
              style={{ color: "var(--fn-color-danger)" }}
              aria-hidden
            />
            <strong>{failureTitle}</strong>
            <span className={styles.statusBadge} data-tone="error">
              {failedCount > 0
                ? t("handoffPane.failedCount", {
                    count: failedCount,
                    defaultValue: `${failedCount} 项失败`,
                  })
                : t("remote.status.failed", "失败")}
            </span>
          </div>
        ) : governanceMode ? (
          <div className={styles.titleCluster}>
            <ShieldCheck size={16} aria-hidden />
            <strong>{governanceTitle}</strong>
            {task && !task.revoked && (
              <span
                className={styles.statusBadge}
                data-tone={stepStatusTone(task.status)}
              >
                {t("remote.status." + task.status, task.status)}
              </span>
            )}
          </div>
        ) : deliverables.hasDeliverables ? (
          <Segmented
            value={showing ? "result" : "progress"}
            onChange={(value) =>
              (onResultChange ?? setResult)(value === "result")
            }
            options={[
              { label: progress, value: "progress" },
              {
                label: t("chat.publishTask.resultLabel", "交付结果"),
                value: "result",
              },
            ]}
          />
        ) : (
          <strong>{progress}</strong>
        )}
        {showing && deliverables.deliveryText && (
          <Button
            size="small"
            type="text"
            className={styles.copyBtn}
            icon={<Copy size={14} />}
            onClick={() => void copyDelivery()}
          >
            {t("handoffPane.copyFullDelivery", "复制全文")}
          </Button>
        )}
        <Button
          className={styles.expand}
          title={toggle}
          aria-label={toggle}
          type="text"
          onClick={() => setExpanded(!expanded)}
          icon={expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        />
        <Button
          type="text"
          aria-label={t("common.close", "关闭")}
          title={t("common.close", "关闭")}
          icon={<X size={18} />}
          onClick={onClose}
        />
      </header>
      {showing && (
        <div className={styles.report} data-testid="task-deliverable-view">
          {!deliverables.hasDeliverables ? (
            <div className={styles.emptyDeliverable} role="status">
              <Package size={24} aria-hidden />
              <strong>
                {t("handoffPane.noDeliverablesTitle", "当前任务尚未生成交付物")}
              </strong>
              <span>
                {t(
                  "handoffPane.noDeliverablesHint",
                  "任务生成交付正文或合并工作区改动后，可在此查看完整产物。",
                )}
              </span>
            </div>
          ) : (
            <>
              {deliverables.conflicts.length > 0 && (
                <Alert
                  type="warning"
                  showIcon
                  className={styles.deliverableAlert}
                  message={t("workspaceDelegation.conflicts", "合并有冲突")}
                  description={t(
                    "workspaceDelegation.unmerged",
                    "保留原文件，未合并 {{files}}",
                    { files: deliverables.conflicts.join(", ") },
                  )}
                />
              )}
              {deliverables.mergedMounts.length > 0 && (
                <section className={styles.workspaceOutputs}>
                  <div className={styles.workspaceOutputsTitle}>
                    <FolderClosed size={14} aria-hidden />
                    <span>
                      {t("handoffPane.workspaceOutputs", "工作区产出")}
                    </span>
                  </div>
                  {deliverables.mergedMounts.map((mount) => (
                    <div
                      key={mount.workspace_id}
                      className={styles.workspaceOutputRow}
                    >
                      <strong>{mount.name}</strong>
                      <span>
                        {t("handoffPane.writeMount", {
                          count: mount.merged_count,
                          defaultValue: `可写 · 已合并 ${mount.merged_count}`,
                        })}
                      </span>
                    </div>
                  ))}
                </section>
              )}
              {deliverables.deliveryText && (
                <TaskMarkdown>{deliverables.deliveryText}</TaskMarkdown>
              )}
            </>
          )}
        </div>
      )}
      {showFailure && task ? (
        <TaskFailureDiagnosis
          groupId={groupId}
          task={task}
          focusStepId={focusStepId}
          overview={overview}
          onClose={onClose}
          onPrefillRetry={onPrefillRetry}
        />
      ) : (
        !pureDeliverable && (
          <div className={styles.body} hidden={showing}>
            {task?.archived_at && !task.revoked ? (
              <section className={styles.report}>
                <strong>{task.title}</strong>
                <p>
                  {t(
                    "mira.archivedReadOnly",
                    "已归档，请从任务队列恢复后再继续。",
                  )}
                </p>
                {task.request_text && task.request_text !== task.title && (
                  <p>{task.request_text}</p>
                )}
                <GoalExecutionSteps
                  steps={task.execution_steps ?? []}
                  strategy={task.strategy}
                  linkId={task.link_id}
                  focusStepId={focusStepId}
                  onOpenThread={onClose}
                />
                <GoalOutcome task={task} hideResult />
              </section>
            ) : overview ? (
              <ControlledGoalDetail
                inDrawer
                compactGovernance={governanceMode}
                liveTask={task}
                focusStepId={focusStepId}
                onOpenThread={onClose}
                groupId={groupId}
                overview={overview}
              />
            ) : loading ? (
              <Spin />
            ) : (
              t("controlledGoal.failed")
            )}
          </div>
        )
      )}
    </aside>
  );
}
