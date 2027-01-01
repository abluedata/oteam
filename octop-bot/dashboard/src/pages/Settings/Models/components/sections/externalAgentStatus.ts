import type { TFunction } from "i18next";
import type { ExternalAgentStatus } from "../../../../../api/modules/executionEngine";
import { parseApiError } from "../../../../../utils/apiError";

export function failedProbe(
  error: unknown,
  runner: string,
): ExternalAgentStatus | undefined {
  const probe = parseApiError(error)?.details?.probe as
    | ExternalAgentStatus
    | undefined;
  if (
    probe?.runner === runner &&
    typeof probe.summary === "string" &&
    Array.isArray(probe.available_models) &&
    Array.isArray(probe.login_steps)
  )
    return probe;
}

function isAgentHealthy(status: ExternalAgentStatus["status"]): boolean {
  return status === "ready" || status === "installed";
}

export function statusTagMeta(
  agent: ExternalAgentStatus,
  isActive: boolean,
  policyAllowed: boolean,
  t: TFunction,
): { color: string; label: string } {
  if (!policyAllowed) {
    return {
      color: "default",
      label: t("models.externalAgents.statusPolicyBlocked", "管理员未开启"),
    };
  }
  if (isActive) {
    if (isAgentHealthy(agent.status)) {
      return {
        color: "success",
        label: t("models.externalAgents.statusActive", "当前使用中"),
      };
    }
    return {
      color: "warning",
      label: t(
        "models.externalAgents.statusActiveUnavailable",
        "使用中 · 暂不可用",
      ),
    };
  }
  switch (agent.status) {
    case "ready":
      return {
        color: "green",
        label: t("models.externalAgents.statusReady", "已就绪"),
      };
    case "installed":
      return {
        color: "blue",
        label: t("models.externalAgents.statusInstalled", "已安装，待验证"),
      };
    case "auth_required":
      return {
        color: "orange",
        label: t("models.externalAgents.statusAuthRequired", "未登录"),
      };
    case "quota_limited":
      return {
        color: "gold",
        label: t("models.externalAgents.statusQuotaLimited", "额度受限"),
      };
    case "network_error":
      return {
        color: "orange",
        label: t("models.externalAgents.statusNetworkError", "网络异常"),
      };
    case "adapter_timeout":
      return {
        color: "orange",
        label: t(
          "models.externalAgents.statusAdapterTimeout",
          "适配器启动超时",
        ),
      };
    case "account_timeout":
      return {
        color: "orange",
        label: t("models.externalAgents.statusAccountTimeout", "账号验证超时"),
      };
    case "protocol_error":
      return {
        color: "red",
        label: t("models.externalAgents.statusProtocolError", "启动失败"),
      };
    case "node_missing":
      return {
        color: "orange",
        label: t("models.externalAgents.statusNodeMissing", "缺少必需组件"),
      };
    case "binary_missing":
    default:
      return {
        color: "default",
        label: t("models.externalAgents.statusMissing", "未安装"),
      };
  }
}
