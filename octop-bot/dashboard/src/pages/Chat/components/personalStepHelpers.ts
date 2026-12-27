import type { TFunction } from "i18next";
import type {
  LinkedTaskMessage,
  PersonalStep,
} from "../../../api/modules/organizationMessages";
import { personalExecutionStage } from "../../../utils/personalExecutionStage";

const errors: Record<string, string> = {
  workspace_engine_changed: "全局执行引擎已更改，请重新派活。",
  workspace_revoked: "工作区授权已失效，任务副本未合并。",
  workspace_readonly: "该工作区为只读参考挂载，已拦截写入。",
  workspace_write_failed: "文件修改未成功，任务副本未合并。",
  workspace_forbidden: "无法访问该工作区或文件，请检查路径和授权。",
  external_auth_required: "外接账号需要重新登录。",
  external_unavailable: "未找到可用的外接智能体或本地适配器。",
  external_mode_unavailable: "智能体未提供受限执行模式。",
  external_approval_unverified:
    "无法核对执行器的审批请求，已停止本次调用。无需重新授权工作区。",
  external_tool_blocked: "已拦截任务授权范围外的工具调用。",
  external_quota_limited: "外接账号额度不足或已限流。",
  external_network_error: "外接服务连接失败，请检查网络。",
  external_protocol_error: "与外接智能体的会话中断或响应异常。",
  external_timeout: "等待外接智能体响应超时。",
  external_forbidden: "外接智能体授权已失效。",
  external_isolation_unavailable: "当前系统无法确认外接进程退出。",
  model_failed: "模型调用失败，请检查服务连接和模型配置后重新发布。",
  model_unavailable: "没有可用模型，请检查模型配置。",
  image_unavailable: "图片无法读取或内容已变化，请在原对话重新上传。",
  image_not_supported:
    "这位专家当前使用的模型不支持图片。请换用支持图片的模型。",
  expert_not_running: "专家未运行，请启动该专家后重新派发。",
  expert_unavailable: "参与分工的专家已不可用，请检查专家状态后重新派活。",
  invalid_decomposition: "分工无效，请明确交付要求后重试。",
  review_unresolved: "复审仍有问题，未交付。请查看审阅意见。",
  invalid_review: "未获得有效的审阅结论，未交付。",
  result_too_long: "汇总结果超出指定字数，未交付。",
  context_budget: "材料或返回内容过长，请缩短任务。",
  incomplete_output: "未收到完整的文本结果。",
};

// Only known evidence codes may become user-facing messages.
export function isKnownPersonalStepError(
  error: string | undefined,
): error is string {
  return (
    !!error &&
    (error === "external_region_unsupported" || Object.hasOwn(errors, error))
  );
}

export function explainPersonalStepError(
  error: string | undefined,
  t: TFunction,
) {
  if (error === "external_region_unsupported")
    return t("stream_errors.external_region_unsupported");
  return isKnownPersonalStepError(error)
    ? t("chat.publishTask.execution." + error, errors[error])
    : t("chat.publishTask.execution.failed", "该步骤未完成，请查看任务详情。");
}

export function describePersonalStep(
  step: PersonalStep,
  strategy: LinkedTaskMessage["strategy"],
  t: TFunction,
) {
  const stage = personalExecutionStage(step.node, t);
  const index = /^draft-(\d+)$/.exec(step.node);
  const label =
    index && strategy === "partition"
      ? t("chat.publishTask.execution.subtask", "子任务 {{n}}", {
          n: Number(index[1]) + 1,
        })
      : stage;
  const role =
    stage && !step.role
      ? ""
      : step.role === "checker" || step.agent === "ai-checker"
      ? t("chat.publishTask.execution.check", "独立核查")
      : step.agent === "ai-planner"
      ? t("chat.publishTask.execution.plan", "规划")
      : t("chat.publishTask.execution.execute", "执行");
  return [label, step.expert_name, role].filter(Boolean).join(" · ");
}

export function groupFailedSteps(steps: PersonalStep[], t: TFunction) {
  const groups = new Map<string, Set<string>>();
  for (const step of steps) {
    if (step.status !== "failed") continue;
    const reason = explainPersonalStepError(step.error, t);
    const names = groups.get(reason) ?? new Set<string>();
    if (step.expert_name) names.add(step.expert_name);
    groups.set(reason, names);
  }
  return Array.from(groups, ([reason, names]) =>
    [reason, [...names].join("、")].filter(Boolean).join(" · "),
  );
}

export function inferTopologyTag(item: LinkedTaskMessage, t: TFunction) {
  const steps = item.execution_steps ?? [];
  if (!item.personal_chat) {
    return item.run_id &&
      item.status === "waiting" &&
      item.pending?.some((p) => p.can_act)
      ? t("chat.publishTask.waitingForYou", "待你审批")
      : t("chat.publishTask.execution.approval", "人工审批");
  }
  if (steps.some((s) => ["revision", "recheck"].includes(s.node)))
    return t("chat.publishTask.execution.rework", "审阅返工");
  if (
    item.strategy === "single" ||
    (steps.length === 1 &&
      steps[0]?.node !== "decompose" &&
      !steps[0]?.after?.length)
  )
    return t("chat.publishTask.execution.single", "独立执行");
  if (steps.some((s) => s.after?.length))
    return t("chat.publishTask.execution.staged", "接力依赖");
  const n = steps.filter((s) => /^draft-\d+$/.test(s.node)).length;
  return n > 1
    ? t("chat.publishTask.execution.parallel", "{{n}} 路并行", { n })
    : t("chat.publishTask.execution.team", "任务分工");
}

export function stepStatusTone(status: string) {
  switch (status) {
    case "accepted":
    case "running":
      return "running";
    case "failed":
    case "stop_unconfirmed":
      return "error";
    case "completed":
      return "success";
    case "waiting":
    case "waiting_approval":
      return "warning";
    default:
      return "neutral";
  }
}
