import { Flex, Typography } from "antd";
import { useTranslation } from "react-i18next";
import type {
  LinkedTaskMessage,
  PersonalStep,
} from "../../../api/modules/organizationMessages";
import { runnerNames } from "./PersonalExecutionOptions";

export function PersonalExecutionProgress({
  item,
}: {
  item: LinkedTaskMessage;
}) {
  const { t } = useTranslation();
  const steps = item.execution_steps ?? [];
  const running = steps.filter((step) => step.status === "running");
  const latest = steps.at(-1);
  const runners = item.external_runners ?? [];
  const share = item.can_guide && runners.length > 0;
  if (!latest && !share) return null;
  function explain(error?: string) {
    const errors: Record<string, string> = {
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
    const stages: Record<string, string> = {
      decompose: t("chat.publishTask.execution.decompose", "拆解任务"),
      synthesis: t("chat.publishTask.execution.synthesis", "汇总结果"),
      "code-review": t("chat.publishTask.execution.codeReview", "代码审阅"),
      revision: t("chat.publishTask.execution.revision", "返工修订"),
      recheck: t("chat.publishTask.execution.recheck", "复审"),
    };
    const role =
      stages[step.node] ??
      (step.agent === "ai-checker"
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
    return [label, role, runner, step.model, step.effort]
      .filter(Boolean)
      .join(" · ");
  }
  return (
    <Flex
      vertical
      gap={4}
      style={{ width: "100%", fontSize: 12, overflowWrap: "anywhere" }}
    >
      {running.length > 0
        ? running.map((step) => (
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
        : latest && (
            <Typography.Text type="secondary" style={{ fontSize: "inherit" }}>
              {describe(latest)}
            </Typography.Text>
          )}
      {latest?.status === "failed" && (
        <Typography.Text type="danger">{explain(latest.error)}</Typography.Text>
      )}
      {steps.length > 1 && (
        <details>
          <summary style={{ cursor: "pointer" }}>
            {t("chat.publishTask.execution.more", "查看分工和模型")}
          </summary>
          <ol
            style={{
              listStyle: "none",
              paddingInlineStart: 0,
              margin: "6px 0",
            }}
          >
            {steps.map((step) => (
              <li key={step.node} style={{ marginBottom: 6 }}>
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
                  <div style={{ whiteSpace: "pre-wrap" }}>{step.feedback}</div>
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
      {share && (
        <Typography.Text type="secondary" style={{ fontSize: "inherit" }}>
          {t(
            "chat.publishTask.execution.shared",
            "后续引导将发送给 {{names}}。",
            { names: runners.map((id) => runnerNames[id]).join(" / ") },
          )}
        </Typography.Text>
      )}
    </Flex>
  );
}
