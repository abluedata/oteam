import { Typography } from "antd";
import { personalExecutionStage } from "../../../utils/personalExecutionStage";
import styles from "./TaskMessages.module.less";
import { ArrowUpRight, ChevronRight, FileWarning } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useChatNavigate } from "../ChatRouteContext";
import {
  hasExpertThread,
  type LinkedTaskMessage,
  type PersonalStep,
} from "../../../api/modules/organizationMessages";
import { runnerNames } from "./PersonalExecutionOptions";

function ExpertWork({
  step,
  compact,
}: {
  step: PersonalStep & { expert_name: string; session_id: string };
  compact: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useChatNavigate();
  const tid = step.session_id;
  const name = step.expert_name;
  const engine =
    step.runner && step.runner !== "direct" ? runnerNames[step.runner] : "";
  const label = engine ? `${name} · ${engine}` : name;
  const color =
    step.status === "completed"
      ? "success"
      : step.status === "failed"
      ? "error"
      : step.status === "running"
      ? "processing"
      : "default";
  return (
    <button
      type="button"
      className={compact ? styles.expertLink : styles.expert}
      title={step.assignment}
      aria-label={t(
        "chat.publishTask.execution.openExpert",
        "打开{{name}}的独立会话",
        { name },
      )}
      onClick={() =>
        navigate(
          `/chat/${encodeURIComponent(step.agent)}/${encodeURIComponent(tid)}`,
        )
      }
    >
      {compact ? (
        <>
          {label}
          <ArrowUpRight size={13} />
        </>
      ) : (
        <>
          <span className={styles.expertName}>
            <span>{label}</span>
            <ArrowUpRight size={14} />
            <span className={styles.state} data-state={color}>
              <i />
              {t(`remote.status.${step.status}`, step.status)}
            </span>
          </span>
          {step.assignment && (
            <span className={styles.assignment}>{step.assignment}</span>
          )}
        </>
      )}
    </button>
  );
}

export function PersonalExecutionProgress({
  item,
  report,
}: {
  item: LinkedTaskMessage;
  report?: string | null;
}) {
  const { t } = useTranslation();
  const steps = item.execution_steps ?? [];
  const running = steps.filter((step) => step.status === "running");
  const experts = steps.filter(hasExpertThread);
  const compact = item.status === "completed" && experts.length > 0;
  const visible = running.filter((step) => !hasExpertThread(step));
  const latest = steps.at(-1);
  const runners = item.external_runners ?? [];
  const share = item.can_guide && runners.length > 0;
  if (!latest && !share && !item.workspace_name) return null;
  function explain(error?: string) {
    const errors: Record<string, string> = {
      workspace_revoked: t(
        "chat.publishTask.execution.workspace_revoked",
        "工作区授权已失效，任务副本未合并。",
      ),
      workspace_write_failed: t(
        "chat.publishTask.execution.workspace_write_failed",
        "文件修改未成功，任务副本未合并。",
      ),
      workspace_forbidden: t(
        "chat.publishTask.execution.workspace_forbidden",
        "无法访问该工作区或文件，请检查路径和授权。",
      ),
      external_auth_required: t(
        "chat.publishTask.execution.external_auth_required",
        "外接账号需要重新登录。",
      ),
      external_unavailable: t(
        "chat.publishTask.execution.external_unavailable",
        "未找到可用的外接智能体或本地适配器。",
      ),
      external_mode_unavailable: t(
        "chat.publishTask.execution.external_mode_unavailable",
        "智能体未提供受限执行模式。",
      ),
      external_tool_blocked: t(
        "chat.publishTask.execution.external_tool_blocked",
        "已拦截工具调用，当前任务仅允许生成文本。",
      ),
      external_quota_limited: t(
        "chat.publishTask.execution.external_quota_limited",
        "外接账号额度不足或已限流。",
      ),
      external_network_error: t(
        "chat.publishTask.execution.external_network_error",
        "外接服务连接失败，请检查网络。",
      ),
      external_region_unsupported: t(
        "stream_errors.external_region_unsupported",
      ),
      external_protocol_error: t(
        "chat.publishTask.execution.external_protocol_error",
        "与外接智能体的会话中断或响应异常。",
      ),
      external_timeout: t(
        "chat.publishTask.execution.external_timeout",
        "等待外接智能体响应超时。",
      ),
      external_forbidden: t(
        "chat.publishTask.execution.external_forbidden",
        "外接智能体授权已失效。",
      ),
      external_isolation_unavailable: t(
        "chat.publishTask.execution.external_isolation_unavailable",
        "当前系统无法确认外接进程退出。",
      ),
      model_unavailable: t(
        "chat.publishTask.execution.model_unavailable",
        "没有可用模型，请检查模型配置。",
      ),
      expert_unavailable: t(
        "chat.publishTask.execution.expert_unavailable",
        "参与分工的专家已不可用，请检查专家状态后重新派活。",
      ),
      invalid_decomposition: t(
        "chat.publishTask.execution.invalid_decomposition",
        "分工无效，请明确交付要求后重试。",
      ),
      review_unresolved: t(
        "chat.publishTask.execution.review_unresolved",
        "复审仍有问题，未交付。请查看审阅意见。",
      ),
      invalid_review: t(
        "chat.publishTask.execution.invalid_review",
        "未获得有效的审阅结论，未交付。",
      ),
      result_too_long: t(
        "chat.publishTask.execution.result_too_long",
        "汇总结果超出指定字数，未交付。",
      ),
      context_budget: t(
        "chat.publishTask.execution.context_budget",
        "材料或返回内容过长，请缩短任务。",
      ),
      incomplete_output: t(
        "chat.publishTask.execution.incomplete_output",
        "未收到完整的文本结果。",
      ),
    };
    return error && Object.hasOwn(errors, error)
      ? errors[error]
      : t(
          "chat.publishTask.execution.failed",
          "该步骤未完成，请查看任务详情。",
        );
  }
  function describe(step: PersonalStep) {
    const role =
      personalExecutionStage(step.node, t) ??
      (step.role === "checker" || step.agent === "ai-checker"
        ? t("chat.publishTask.execution.check", "独立核查")
        : step.agent === "ai-planner"
        ? t("chat.publishTask.execution.plan", "规划")
        : t("chat.publishTask.execution.execute", "执行"));
    const index = /^draft-(\d+)$/.exec(step.node);
    const label =
      index && item.strategy === "partition"
        ? t("chat.publishTask.execution.subtask", "子任务 {{n}}", {
            n: Number(index[1]) + 1,
          })
        : "";
    const runner =
      step.runner === "direct"
        ? t("chat.publishTask.execution.direct", "直连模型")
        : step.runner && runnerNames[step.runner];
    return [label, step.expert_name, role, runner, step.model, step.effort]
      .filter(Boolean)
      .join(" · ");
  }
  return (
    <div className={styles.progress} data-compact={compact}>
      {!!item.workspace_conflicts?.length && (
        <div className={styles.conflict}>
          <FileWarning size={15} aria-hidden />
          <span>
            {t("workspaceDelegation.unmerged", "保留原文件，未合并 {{files}}", {
              files: item.workspace_conflicts.join(", "),
            })}
          </span>
        </div>
      )}
      {!!experts.length && (
        <div className={compact ? styles.expertsCompact : styles.experts}>
          {experts.map((step) => (
            <ExpertWork key={step.node} step={step} compact={compact} />
          ))}
        </div>
      )}
      {visible.length > 0
        ? visible.map((step) => (
            <div key={step.node}>
              <Typography.Text type="secondary" style={{ fontSize: "inherit" }}>
                {describe(step)} · {t("remote.status.running", "正在执行")}
              </Typography.Text>
              {step.assignment && (
                <div>
                  <Typography.Text
                    type="secondary"
                    style={{ fontSize: "inherit" }}
                  >
                    {step.assignment}
                  </Typography.Text>
                </div>
              )}
            </div>
          ))
        : !compact &&
          latest &&
          !hasExpertThread(latest) && (
            <Typography.Text type="secondary" style={{ fontSize: "inherit" }}>
              {describe(latest)}
            </Typography.Text>
          )}
      {steps
        .filter((s) => s.status === "failed")
        .map((step) => (
          <Typography.Text key={step.node} type="danger">
            {step.expert_name && `${step.expert_name} · `}
            {explain(step.error)}
          </Typography.Text>
        ))}
      {(steps.length > 1 || report) && (
        <div className={styles.tools}>
          {steps.length > 1 && (
            <details>
              <summary>
                <ChevronRight size={14} aria-hidden />
                {t("chat.publishTask.execution.more", "查看分工和模型")}
              </summary>
              <ol>
                {steps.map((step) => (
                  <li key={step.node}>
                    <div>
                      {describe(step)} ·{" "}
                      {t(`remote.status.${step.status}`, step.status)}
                    </div>
                    {!!step.after?.length && (
                      <div>
                        {t(
                          "chat.publishTask.execution.after",
                          "依赖子任务 {{ids}}",
                          { ids: step.after.join(", ") },
                        )}
                      </div>
                    )}
                    {step.feedback && (
                      <div style={{ whiteSpace: "pre-wrap" }}>
                        {step.feedback}
                      </div>
                    )}
                    {step.assignment && (
                      <Typography.Text
                        type="secondary"
                        style={{ fontSize: "inherit" }}
                      >
                        {step.assignment}
                      </Typography.Text>
                    )}
                  </li>
                ))}
              </ol>
            </details>
          )}
          {report && (
            <details aria-label={t("chat.publishTask.resultLabel", "交付结果")}>
              <summary>
                <ChevronRight size={14} aria-hidden />
                {t("chat.publishTask.execution.showReport")}
              </summary>
              <div className={styles.report}>{report}</div>
            </details>
          )}
        </div>
      )}
      {share && (
        <Typography.Text type="secondary" style={{ fontSize: "inherit" }}>
          {t(
            "chat.publishTask.execution.shared",
            "后续引导将发送给 {{names}}。",
            { names: runners.map((id) => runnerNames[id]).join(" / ") },
          )}
        </Typography.Text>
      )}
    </div>
  );
}
