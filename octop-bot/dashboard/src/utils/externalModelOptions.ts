import type { TFunction } from "i18next";

/** Pi's display name can differ from its full provider/model identifier. */
export function filterExternalModel(
  input: string,
  option?: { value: string; label: string },
) {
  const keyword = input.trim().toLowerCase();
  return (
    !!option &&
    [option.label, option.value].some((text) =>
      text.toLowerCase().includes(keyword),
    )
  );
}

export function thoughtLevelDisplayName(
  t: TFunction,
  id: string,
  fallback: string,
) {
  switch (id) {
    case "off":
      return t("models.externalAgents.thoughtLevelOff", "关闭");
    case "minimal":
      return t("models.externalAgents.thoughtLevelMinimal", "最低");
    case "low":
      return t("models.externalAgents.thoughtLevelLow", "低（更快）");
    case "medium":
      return t("models.externalAgents.thoughtLevelMedium", "中（均衡）");
    case "high":
      return t("models.externalAgents.thoughtLevelHigh", "高（深度思考）");
    case "xhigh":
      return t("models.externalAgents.thoughtLevelXHigh", "极高");
    case "max":
      return t("models.externalAgents.thoughtLevelMax", "最大");
    default:
      return fallback;
  }
}
