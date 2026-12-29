import { useEffect, useState } from "react";
import { Alert, Button, Popconfirm } from "antd";
import {
  ChevronRight,
  CircleAlert,
  Copy,
  FolderClosed,
  MessageSquareText,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { message as antMessage } from "@/utils/antdMessage";
import type { AiTeamOverview } from "../../../api/modules/octopBot";
import {
  controlledGoalsApi,
  type ControlledGoal,
} from "../../../api/modules/octopBot/controlledGoals";
import {
  hasExpertThread,
  type LinkedTaskMessage,
  type PersonalStep,
} from "../../../api/modules/organizationMessages";
import { apiErrorMessage } from "../../../utils/apiError";
import { GoalInbox } from "../../OctopBot/workspace/GoalInbox";
import { GoalRepoGrantsPanel } from "../../OctopBot/workspace/GoalRepoGrantsPanel";
import { useChatNavigate } from "../ChatRouteContext";
import { useChatToolDock } from "../ChatToolDockContext";
import { runnerNames } from "./PersonalExecutionOptions";
import { ExpertThreadButton } from "./PersonalExecutionProgress";
import { TaskMarkdown } from "./TaskMarkdown";
import {
  describePersonalStep,
  explainPersonalStepError,
  stepStatusTone,
} from "./personalStepHelpers";
import styles from "./TaskFailureDiagnosis.module.less";

function recoveryHintKey(code: string | undefined): {
  key: string;
  fallback: string;
} {
  switch (code) {
    case "external_quota_limited":
    case "model_unavailable":
      return {
        key: "handoffPane.failureHintQuota",
        fallback: "建议切换可用模型或等待额度恢复后重新派发。",
      };
    case "external_tool_blocked":
    case "workspace_readonly":
    case "workspace_forbidden":
      return {
        key: "handoffPane.failureHintPermission",
        fallback:
          "本次操作超出了任务授权范围，可在原对话调整工作区权限后重派。",
      };
    case "external_auth_required":
    case "external_forbidden":
      return {
        key: "handoffPane.failureHintAuth",
        fallback: "请先在执行引擎设置中重新完成登录或授权，再重新派发。",
      };
    default:
      return {
        key: "handoffPane.failureHintDefault",
        fallback:
          "可先在最右侧打开专家会话查看执行现场，或带原要求回填输入框微调后重派。",
      };
  }
}

function stepRunnerLabel(
  step: PersonalStep | undefined,
  t: ReturnType<typeof useTranslation>["t"],
) {
  if (!step?.runner) return "";
  return step.runner === "direct"
    ? t("chat.publishTask.execution.direct", "直连模型")
    : runnerNames[step.runner] || step.runner;
}

export function TaskFailureDiagnosis({
  groupId,
  task,
  focusStepId,
  overview,
  onClose,
  onPrefillRetry,
}: {
  groupId: string;
  task: LinkedTaskMessage;
  focusStepId?: string | null;
  overview: AiTeamOverview | null;
  onClose: () => void;
  onPrefillRetry?: (text: string) => void;
}) {
  const { t } = useTranslation();
  const dock = useChatToolDock();
  const navigate = useChatNavigate();
  const [goal, setGoal] = useState<ControlledGoal>();
  const [revoking, setRevoking] = useState(false);
  const [revoked, setRevoked] = useState(Boolean(task.revoked));
  const [revokeError, setRevokeError] = useState<unknown>();

  useEffect(() => {
    setRevoked(Boolean(task.revoked));
    let active = true;
    void controlledGoalsApi
      .read(groupId)
      .then((res) => {
        if (active) {
          setGoal(res);
          if (res.revoked) setRevoked(true);
        }
      })
      .catch(() => {
        /* Live task snapshot already holds diagnosis context. */
      });
    return () => {
      active = false;
    };
  }, [groupId, task.revoked]);

  const steps = task.execution_steps ?? [];
  const failedSteps = steps.filter((s) => s.status === "failed");
  const primaryStep =
    failedSteps.find((s) => s.node === focusStepId) ??
    failedSteps[0] ??
    steps.find((s) => s.node === focusStepId) ??
    steps[0];
  const primaryCode = primaryStep?.error || task.failure_reason;
  const primaryReason =
    primaryCode === "review_unresolved"
      ? t("remote.reviewFailed", "独立复核未通过，已阻止交付")
      : explainPersonalStepError(primaryCode, t);
  const primaryRunner = stepRunnerLabel(primaryStep, t);
  const hint = recoveryHintKey(primaryCode);
  const workspaceName =
    task.workspace_name ||
    task.workspace_mounts?.[0]?.name ||
    goal?.plan?.workspace_grant?.name;
  const hasConflicts = Boolean(task.workspace_conflicts?.length);
  const originalRequest = (
    task.request_text ||
    goal?.plan?.intent?.goal ||
    task.title ||
    ""
  ).trim();
  const threadStep =
    (primaryStep && hasExpertThread(primaryStep) ? primaryStep : undefined) ??
    failedSteps.find(hasExpertThread) ??
    steps.find(hasExpertThread);
  const completedCount = steps.filter((s) => s.status === "completed").length;

  const openExpertSession = () => {
    if (!threadStep) return;
    onClose();
    if (dock?.openExpertTab) {
      dock.openExpertTab({
        agentId: threadStep.agent,
        linkId: task.link_id,
        node: threadStep.node,
        sessionId: threadStep.session_id,
        name: threadStep.expert_name,
      });
      return;
    }
    navigate(
      `/chat/${encodeURIComponent(threadStep.agent)}/${encodeURIComponent(
        threadStep.session_id,
      )}`,
    );
  };

  const prefillRetry = () => {
    if (!originalRequest || !onPrefillRetry) return;
    onPrefillRetry(originalRequest);
    onClose();
    antMessage.success(
      t(
        "handoffPane.prefillRetryToast",
        "已将原任务要求回填到输入框，可调整或换模型后发送",
      ),
    );
  };

  const copySummary = async () => {
    const lines = [
      `任务：${task.title}`,
      `原因：${primaryReason}${primaryCode ? ` (${primaryCode})` : ""}`,
      primaryStep
        ? `环节：${describePersonalStep(primaryStep, task.strategy, t)}`
        : "",
      primaryRunner || primaryStep?.model
        ? `配置：${[primaryRunner, primaryStep?.model, primaryStep?.effort]
            .filter(Boolean)
            .join(" / ")}`
        : "",
    ].filter(Boolean);
    try {
      await navigator.clipboard?.writeText(lines.join("\n"));
      antMessage.success(t("common.copied", "已复制"));
    } catch {
      antMessage.error(t("common.copyFailed", "复制失败"));
    }
  };

  const handleRevoke = async () => {
    setRevoking(true);
    setRevokeError(undefined);
    try {
      await controlledGoalsApi.revoke(groupId);
      setRevoked(true);
      antMessage.success(t("controlledGoal.revoked", "任务授权已撤销"));
    } catch (reason) {
      setRevokeError(reason);
    } finally {
      setRevoking(false);
    }
  };

  const plan = goal?.plan;
  const isOwner = Boolean(
    goal && overview && goal.owner_id === overview.current_user.id,
  );
  const canDecide = Boolean(
    goal &&
      overview &&
      plan &&
      (goal.owner_id === overview.current_user.id ||
        plan.decider === overview.current_user.id),
  );

  return (
    <div className={styles.root} data-testid="task-failure-diagnosis">
      <div className={styles.scroll}>
        <section className={styles.heroCard} role="alert">
          <div className={styles.heroHead}>
            <span className={styles.heroTitle}>
              <CircleAlert size={16} aria-hidden />
              <strong>{primaryReason}</strong>
            </span>
            {primaryCode && (
              <code className={styles.codeTag}>{primaryCode}</code>
            )}
          </div>
          {primaryStep && (
            <div className={styles.heroMeta}>
              <span>
                {t("handoffPane.failedStepLabel", "失败环节")}：
                <strong>
                  {describePersonalStep(primaryStep, task.strategy, t)}
                </strong>
              </span>
              {(primaryRunner || primaryStep.model || primaryStep.effort) && (
                <span className={styles.chips}>
                  {primaryRunner && <span>{primaryRunner}</span>}
                  {primaryStep.model && <code>{primaryStep.model}</code>}
                  {primaryStep.effort && <span>{primaryStep.effort}</span>}
                </span>
              )}
            </div>
          )}
          <div
            className={styles.safetyStrip}
            data-tone={hasConflicts ? "warning" : "safe"}
          >
            <ShieldCheck size={14} aria-hidden />
            <span>
              {hasConflicts
                ? t(
                    "workspaceDelegation.unmerged",
                    "保留原文件，未合并 {{files}}",
                    { files: task.workspace_conflicts?.join(", ") },
                  )
                : workspaceName
                ? t("handoffPane.failureWorkspaceSafe", {
                    name: workspaceName,
                    defaultValue: `工作区安全：专家仅在任务副本「${workspaceName}」中运行，原工作区文件未被改动。`,
                  })
                : t(
                    "handoffPane.failureTextOnlySafe",
                    "纯文本任务：本次执行未修改任何本地文件或代码仓。",
                  )}
            </span>
          </div>
        </section>

        <section className={styles.actionBox}>
          <div className={styles.sectionTitle}>
            {t("handoffPane.failureNextSteps", "下一步处理")}
          </div>
          <div className={styles.actionRow}>
            {threadStep && (
              <Button
                type="primary"
                size="small"
                icon={<MessageSquareText size={14} />}
                onClick={openExpertSession}
              >
                {t("handoffPane.openExpertInRight", "在最右侧打开专家会话排查")}
              </Button>
            )}
            {originalRequest && onPrefillRetry && !revoked && (
              <Button
                size="small"
                icon={<RefreshCw size={13} />}
                onClick={prefillRetry}
              >
                {t("handoffPane.prefillRetry", "带原要求重新派发")}
              </Button>
            )}
            <Button
              size="small"
              icon={<Copy size={13} />}
              onClick={() => void copySummary()}
            >
              {t("handoffPane.copyFailureSummary", "复制故障摘要")}
            </Button>
          </div>
          <p className={styles.hint}>{t(hint.key, hint.fallback)}</p>
        </section>

        {steps.length > 0 && (
          <section className={styles.stepsBox}>
            <div className={styles.sectionHead}>
              <span className={styles.sectionTitle}>
                {t("handoffPane.executionStepsDetail", "执行步骤明细")}
              </span>
              <small>
                {completedCount} / {steps.length}{" "}
                {t("remote.status.completed", "已完成")} · {failedSteps.length}{" "}
                {t("remote.status.failed", "失败")}
              </small>
            </div>
            <div className={styles.stepList}>
              {steps.map((step) => {
                const runner = stepRunnerLabel(step, t);
                const isFailed = step.status === "failed";
                return (
                  <div
                    key={step.node}
                    className={styles.stepCard}
                    data-tone={stepStatusTone(step.status)}
                    data-focused={step.node === focusStepId || undefined}
                  >
                    <div className={styles.stepMain}>
                      <div className={styles.stepHead}>
                        <span
                          className={styles.stepBadge}
                          data-tone={stepStatusTone(step.status)}
                        >
                          {t("remote.status." + step.status, step.status)}
                        </span>
                        <strong>
                          {describePersonalStep(step, task.strategy, t)}
                        </strong>
                      </div>
                      {(runner || step.model || step.effort) && (
                        <div className={styles.chips}>
                          {runner && <span>{runner}</span>}
                          {step.model && <code>{step.model}</code>}
                          {step.effort && <span>{step.effort}</span>}
                        </div>
                      )}
                      {isFailed && (
                        <div className={styles.stepError}>
                          {explainPersonalStepError(step.error, t)}
                        </div>
                      )}
                      {step.feedback && (
                        <div className={styles.stepFeedback}>
                          <TaskMarkdown>{step.feedback}</TaskMarkdown>
                        </div>
                      )}
                    </div>
                    {hasExpertThread(step) && (
                      <div className={styles.stepAction}>
                        <ExpertThreadButton
                          step={step}
                          linkId={task.link_id}
                          onOpen={onClose}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {originalRequest && (
          <details className={styles.fold}>
            <summary>
              <ChevronRight size={14} aria-hidden />
              <span>
                {t("handoffPane.originalRequestFold", "原任务要求与挂载工作区")}
              </span>
              <small>{originalRequest.slice(0, 36)}</small>
            </summary>
            <div className={styles.foldBody}>
              {workspaceName && (
                <div className={styles.mountTag}>
                  <FolderClosed size={12} aria-hidden />
                  <span>{workspaceName}</span>
                </div>
              )}
              <TaskMarkdown>{originalRequest}</TaskMarkdown>
            </div>
          </details>
        )}

        {plan && plan.intent.source_ids.length > 0 && (
          <GoalRepoGrantsPanel
            groupId={groupId}
            isOwner={isOwner}
            canDecide={canDecide}
            goalRevoked={revoked}
          />
        )}

        {goal && overview && (
          <details className={styles.fold}>
            <summary>
              <ChevronRight size={14} aria-hidden />
              <span>
                {t("chat.publishTask.execution.records", "更多信息与记录")}
              </span>
              {plan && (
                <small>
                  {t("controlledGoal." + plan.visibility)} ·{" "}
                  {t("chat.publishTask.execution.budget", "上限 {{n}}", {
                    n: plan.intent.action_budget,
                  })}
                </small>
              )}
            </summary>
            <div className={styles.foldBody}>
              <GoalInbox
                groupId={groupId}
                workspaceId={goal.workspace_id}
                userId={overview.current_user.id}
                ownerId={goal.owner_id}
                onControl={() => {}}
                embedded
              />
            </div>
          </details>
        )}

        {revokeError ? (
          <Alert
            type="error"
            showIcon
            message={apiErrorMessage(
              revokeError,
              t("controlledGoal.failed"),
              t,
            )}
          />
        ) : null}
      </div>

      <footer className={styles.footer}>
        <span className={styles.footerStatus}>
          {revoked
            ? t("controlledGoal.revoked", "任务授权已撤销")
            : t("handoffPane.failureStoppedNote", "任务已停止，无进行中进程")}
        </span>
        {!revoked && isOwner && (
          <Popconfirm
            title={t("controlledGoal.confirmRevoke")}
            description={t("controlledGoal.revokeHint")}
            okButtonProps={{ danger: true }}
            okText={t("controlledGoal.confirm")}
            cancelText={t("controlledGoal.cancel")}
            onConfirm={() => void handleRevoke()}
          >
            <Button type="text" size="small" danger loading={revoking}>
              {t("controlledGoal.revoke")}
            </Button>
          </Popconfirm>
        )}
      </footer>
    </div>
  );
}
