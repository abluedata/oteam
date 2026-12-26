import { TaskMarkdown } from "../../Chat/components/TaskMarkdown";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, CircleAlert, FileWarning, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  hasExpertThread,
  type LinkedTaskMessage,
  type PersonalStep,
} from "../../../api/modules/organizationMessages";
import { ExpertThreadButton } from "../../Chat/components/PersonalExecutionProgress";
import { runnerNames } from "../../Chat/components/PersonalExecutionOptions";
import {
  describePersonalStep,
  explainPersonalStepError,
  groupFailedSteps,
  stepStatusTone,
} from "../../Chat/components/personalStepHelpers";
import styles from "./ControlledGoal.module.less";

export function GoalOutcome({
  task,
  hideResult,
}: {
  task: LinkedTaskMessage;
  hideResult?: boolean;
}) {
  const { t } = useTranslation();
  const failures = groupFailedSteps(task.execution_steps ?? [], t);
  return (
    <>
      {!!failures.length && (
        <div className={styles.outcome} data-tone="error">
          <CircleAlert size={15} aria-hidden />
          <span>{failures.join("\n")}</span>
        </div>
      )}
      {!!task.workspace_conflicts?.length && (
        <div className={styles.outcome} data-tone="warning">
          <FileWarning size={15} aria-hidden />
          <span>
            {t("workspaceDelegation.unmerged", "保留原文件，未合并 {{files}}", {
              files: task.workspace_conflicts.join(", "),
            })}
          </span>
        </div>
      )}
      {!hideResult && task.result_excerpt && (
        <section className={styles.result}>
          <strong>{t("chat.publishTask.resultLabel", "交付结果")}</strong>
          <TaskMarkdown>{task.result_excerpt}</TaskMarkdown>
        </section>
      )}
      {task.guidance && (
        <p className={styles.guidance}>
          {t("chat.publishTask.latestGuide", "最新引导")} · {task.guidance}
        </p>
      )}
    </>
  );
}

function Assignment({ text, focused }: { text: string; focused: boolean }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(focused);
  const [clipped, setClipped] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused) setExpanded(true);
  }, [focused]);
  useEffect(() => {
    const el = ref.current;
    if (!el || expanded) return;
    const check = () => setClipped(el.scrollHeight > el.clientHeight);
    check();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, expanded]);
  return (
    <div className={styles.assignment}>
      <div ref={ref} className={expanded ? undefined : styles.clamped}>
        <TaskMarkdown>{text}</TaskMarkdown>
      </div>
      {(expanded || clipped) && (
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded
            ? t("chat.publishTask.execution.collapse", "收起")
            : t("chat.publishTask.execution.expand", "展开分工")}
          <ChevronDown size={12} />
        </button>
      )}
    </div>
  );
}

export function GoalExecutionSteps({
  steps,
  linkId,
  strategy,
  focusStepId,
  onOpenThread,
}: {
  steps: PersonalStep[];
  linkId?: number;
  strategy: LinkedTaskMessage["strategy"];
  focusStepId?: string | null;
  onOpenThread?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <ol className={styles.timeline}>
      {steps.map((step, index) => {
        const focused = step.node === focusStepId;
        const tone = stepStatusTone(step.status);
        const runner =
          step.runner === "direct"
            ? t("chat.publishTask.execution.direct", "直连模型")
            : step.runner && runnerNames[step.runner];
        return (
          <li key={step.node} data-focused={focused}>
            <span className={styles.marker} data-tone={tone}>
              {tone === "success" ? (
                <Check size={12} />
              ) : tone === "error" ? (
                <X size={12} />
              ) : (
                index + 1
              )}
            </span>
            <div className={styles.stepHead}>
              <strong>{describePersonalStep(step, strategy, t)}</strong>
              <span data-tone={tone}>
                {t("remote.status." + step.status, step.status)}
              </span>
              {hasExpertThread(step) && (
                <ExpertThreadButton
                  step={step}
                  linkId={linkId}
                  onOpen={onOpenThread}
                />
              )}
            </div>
            {(runner || step.model || step.effort) && (
              <div className={styles.chips}>
                {runner && <span>{runner}</span>}
                {step.model && <code>{step.model}</code>}
                {step.effort && <span>{step.effort}</span>}
              </div>
            )}
            {step.status === "failed" && (
              <div data-tone="error">
                {explainPersonalStepError(step.error, t)}
              </div>
            )}
            {!!step.after?.length && (
              <div>
                {t("chat.publishTask.execution.after", "依赖子任务 {{ids}}", {
                  ids: step.after.join(", "),
                })}
              </div>
            )}
            {step.feedback && <TaskMarkdown>{step.feedback}</TaskMarkdown>}
            {step.assignment && (
              <Assignment text={step.assignment} focused={focused} />
            )}
          </li>
        );
      })}
    </ol>
  );
}
