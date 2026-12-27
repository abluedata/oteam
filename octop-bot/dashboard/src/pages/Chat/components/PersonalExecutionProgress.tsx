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

const interruptionLabels = {
  requested: "打断请求已受理，上一次执行仍在运行。",
  stopped: "上一次执行已结束。",
  unconfirmed: "尚未确认上一次执行是否已结束，暂不重复派工。",
  not_running: "受理打断请求时，没有正在运行的步骤。",
};

export function PersonalExecutionProgress({
  item,
  onOpenDetail,
  onOpenResult,
  onOpenTask,
  onOpenThread,
  onRefresh,
}: {
  item: LinkedTaskMessage;
  onOpenResult?: () => void;
  onOpenTask?: (groupId: string) => void;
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
  const hasQuestion = Boolean(item.question_text || item.question_expired);
  const guide =
    !hasQuestion &&
    item.run_id &&
    item.can_guide &&
    ["accepted", "running"].includes(item.status) &&
    onRefresh;
  const report = item.result_excerpt;
  const problem = !!conflicts?.length || !!failures.length;
  const guidance = item.status === "completed" && item.guidance;
  if (
    !item.parent_task_id &&
    !item.interruption &&
    !hasQuestion &&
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
      {item.parent_task_id && (
        <div className={styles.experts}>
          <strong>
            {t("dispatchProposal.followUp", "续做任务")} · {item.group_id}
          </strong>
          {onOpenTask ? (
            <button
              type="button"
              className={styles.expertLink}
              onClick={() =>
                item.parent_task_id && onOpenTask(item.parent_task_id)
              }
            >
              {t("dispatchProposal.parentTask", "查看原任务")} ·{" "}
              {item.parent_task_id}
            </button>
          ) : (
            <span>
              {t("dispatchProposal.origin", "原任务")} · {item.parent_task_id}
            </span>
          )}
        </div>
      )}
      {item.interruption && (
        <div role="status">
          {t(
            `privateHandoff.interruption.${item.interruption}`,
            interruptionLabels[item.interruption],
          )}
        </div>
      )}
      {hasQuestion && (
        <div>
          {item.question_text && <div>{item.question_text}</div>}
          <small>
            {item.question_expired
              ? t(
                  "privateHandoff.questionExpired",
                  "专家提问已过期，无法再回答。",
                )
              : t(
                  "dispatchProposal.answerInChat",
                  "请在主聊中回答专家提问。回答仅用于本任务，不代表授权或审批。",
                )}
          </small>
        </div>
      )}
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
      {!hasQuestion && item.can_guide && runners.length > 0 && (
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
