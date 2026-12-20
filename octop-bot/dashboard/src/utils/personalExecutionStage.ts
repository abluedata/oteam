import type { TFunction } from "i18next";

export function personalExecutionStage(node: string, t: TFunction) {
  switch (node) {
    case "decompose":
      return t("chat.publishTask.execution.decompose", "拆解任务");
    case "synthesis":
      return t("chat.publishTask.execution.synthesis", "汇总结果");
    case "code-review":
      return t("chat.publishTask.execution.codeReview", "代码审阅");
    case "revision":
      return t("chat.publishTask.execution.revision", "返工修订");
    case "recheck":
      return t("chat.publishTask.execution.recheck", "复审");
  }
}
