import {
  ArrowUpRight,
  ChevronRight,
  CircleAlert,
  FileWarning,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useChatToolDock } from "../ChatToolDockContext";
import { useChatNavigate } from "../ChatRouteContext";
import {
  hasExpertThread,
  type LinkedTaskMessage,
  type PersonalStep,
} from "../../../api/modules/organizationMessages";
import { runnerNames } from "./PersonalExecutionOptions";
import {
  describePersonalStep,
  groupFailedSteps,
  stepStatusTone,
} from "./personalStepHelpers";
import { TaskGuidanceInput } from "./TaskGuidanceInput";
import styles from "./TaskMessages.module.less";

export function ExpertThreadButton({
  step,
  linkId,
  compact = false,
  onOpen,
}: {
  step: PersonalStep & { expert_name: string; session_id: string };
  linkId?: number;
  compact?: boolean;
  onOpen?: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useChatNavigate();
  const name = step.expert_name;
  const dock = useChatToolDock();
  return (
    <button
      type="button"
      className={styles.expertLink}
      aria-label={t(
        "chat.publishTask.execution.openExpert",
        "打开{{name}}的独立会话",
        { name },
      )}
      onClick={(e) => {
        e.stopPropagation();
        onOpen?.();
        if (linkId != null && dock?.openExpertTab) {
          dock.openExpertTab({
            agentId: step.agent,
            linkId,
            node: step.node,
            sessionId: step.session_id,
            name,
          });
          return;
        }
        navigate(
          `/chat/${encodeURIComponent(step.agent)}/${encodeURIComponent(
            step.session_id,
          )}`,
        );
      }}
    >
      {compact ? name : t("chat.publishTask.execution.openThread", "查看会话")}
      <ArrowUpRight size={13} aria-hidden />
    </button>
  );
}

export function PersonalExecutionProgress({
  item,
  onOpenDetail,
  onOpenResult,
  onOpenThread,
  onRefresh,
}: {
  item: LinkedTaskMessage;
  onOpenResult?: () => void;
  onOpenThread?: () => void;
  onOpenDetail?: () => void;
  onRefresh?: () => void;
}) {
  const { t } = useTranslation();
  if (item.revoked) return null;
  const steps = item.execution_steps ?? [];
  const failures = groupFailedSteps(steps, t);
  const conflicts = item.workspace_conflicts;
  const running = steps.filter((s) => s.status === "running");
  const experts = (
    item.status === "completed" || item.workspace_conflicts?.length
      ? steps
      : running
  ).filter(hasExpertThread);
  const runners = item.external_runners ?? [];
  const guide =
    item.run_id &&
    item.can_guide &&
    ["accepted", "running"].includes(item.status) &&
    onRefresh;
  const report = item.result_excerpt;
  const problem = !!conflicts?.length || !!failures.length;
  const guidance = item.status === "completed" && item.guidance;
  if (
    !problem &&
    !experts.length &&
    !running.length &&
    !report &&
    !guide &&
    !(item.can_guide && runners.length) &&
    !guidance
  )
    return null;
  return (
    <div
      className={styles.progress}
      data-tone={
        failures.length
          ? "error"
          : conflicts?.length
          ? "warning"
          : stepStatusTone(item.status)
      }
      onClick={(e) => e.stopPropagation()}
    >
      {(problem || report) && (
        <button
          type="button"
          className={styles.outcome}
          onClick={problem ? onOpenDetail : onOpenResult ?? onOpenDetail}
        >
          {problem &&
            (failures.length ? (
              <CircleAlert size={15} />
            ) : (
              <FileWarning size={15} />
            ))}
          <span className={styles.preview}>
            {failures.join(" · ")}
            {!!failures.length && !!conflicts?.length && " · "}
            {!!conflicts?.length && (
              <span>
                {t(
                  "workspaceDelegation.unmerged",
                  "保留原文件，未合并 {{files}}",
                  { files: conflicts.join(", ") },
                )}
              </span>
            )}
            {!problem && <span>{report}</span>}
          </span>
          <span>
            {problem
              ? t("chat.publishTask.execution.details", "查看明细")
              : t("chat.publishTask.resultLabel", "交付结果")}
            <ChevronRight size={13} />
          </span>
        </button>
      )}
      {!!experts.length && !report && !problem && (
        <span className={styles.preview}>
          {experts
            .map((step) => describePersonalStep(step, item.strategy, t))
            .join(" / ")}
        </span>
      )}
      {!!experts.length && (
        <div className={styles.experts}>
          {experts.slice(0, 3).map((step) => (
            <ExpertThreadButton
              key={step.node}
              step={step}
              linkId={item.link_id}
              onOpen={onOpenThread}
              compact
            />
          ))}
          {experts.length > 3 && (
            <button
              type="button"
              className={styles.expertLink}
              onClick={onOpenDetail}
            >
              +{experts.length - 3}
            </button>
          )}
        </div>
      )}
      {!experts.length && !!running.length && !problem && !report && (
        <span className={styles.preview}>
          {running
            .map((step) => describePersonalStep(step, item.strategy, t))
            .join(" / ")}
        </span>
      )}
      {guidance && (
        <small>
          {t("chat.publishTask.latestGuide", "最新引导")} · {guidance}
        </small>
      )}
      {guide && (
        <TaskGuidanceInput
          key={`${item.run_id}:${item.generation}`}
          item={item}
          onRefresh={guide}
        />
      )}
      {item.can_guide && runners.length > 0 && (
        <small>
          {t(
            "chat.publishTask.execution.shared",
            "后续引导将发送给 {{names}}。",
            { names: runners.map((id) => runnerNames[id]).join(" / ") },
          )}
        </small>
      )}
    </div>
  );
}
