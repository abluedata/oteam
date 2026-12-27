import { Alert, Button } from "antd";
import { useTranslation } from "react-i18next";
import type { AgentFormResources } from "../../../hooks/useAgentFormResources";
import { DEFAULT_BACKEND } from "./agentBackendForm";

export function useCreationModels(
  {
    models,
    modelsLoading,
    externalDefault,
    modelLookupFailed,
    retryModels,
  }: AgentFormResources,
  backend: string,
) {
  const { t } = useTranslation();
  const externalOnly = Boolean(!models.length && externalDefault);
  const unavailable = !models.length && !externalDefault;
  const incompatible = externalOnly && backend !== DEFAULT_BACKEND;
  const label = externalDefault
    ? t("experts.activeExternalDefault", { name: externalDefault })
    : t("experts.defaultModelAuto");
  const message = modelsLoading
    ? ""
    : incompatible
    ? t("experts.localExternalOnly")
    : modelLookupFailed
    ? t("experts.modelLookupFailed")
    : unavailable
    ? t("experts.noModelsWarning")
    : externalOnly
    ? t("experts.externalStart", { name: externalDefault })
    : "";
  return {
    label,
    message,
    blocked: modelsLoading || unavailable || incompatible,
    retry: modelLookupFailed ? retryModels : undefined,
    configure: unavailable && !modelLookupFailed,
  };
}

export function ModelStatus({
  access,
}: {
  access: ReturnType<typeof useCreationModels>;
}) {
  const { t } = useTranslation();
  if (!access.message) return null;
  return (
    <Alert
      showIcon
      type={access.blocked || access.retry ? "warning" : "info"}
      message={access.message}
      action={
        access.retry ? (
          <Button size="small" onClick={access.retry}>
            {t("common.retry")}
          </Button>
        ) : access.configure ? (
          <a href="/admin/models" style={{ whiteSpace: "nowrap" }}>
            {t("experts.goToAdmin")}
          </a>
        ) : undefined
      }
      style={{ marginBottom: 16 }}
    />
  );
}
