import { useState } from "react";
import { useRequest } from "ahooks";
import { Spin } from "antd";
import { useTranslation } from "react-i18next";
import { RotateCcw } from "lucide-react";
import {
  executionEngineApi,
  type SetExecutionEnginePayload,
} from "../../../api/modules/executionEngine";
import { ModelPickerPanel } from "../../../components/ModelPickerPanel";
import { message } from "../../../utils/antdMessage";
import { apiErrorMessage } from "../../../utils/apiError";
import { EXECUTION_ENGINE_CHANGED_EVENT } from "../utils/executionEngineEvents";

export function GlobalModelPanel({
  close,
  manage,
}: {
  close: () => void;
  manage?: () => void;
}) {
  const { t } = useTranslation();
  const { data, loading, refreshAsync } = useRequest(executionEngineApi.get);
  const [preview, setPreview] = useState<string>();
  const [saving, setSaving] = useState(false);
  if (!data && loading) return <Spin size="small" />;

  const engine = data?.engine;
  const active = engine?.kind === "external_agent" ? engine.runner : "oteam";
  const agents = (data?.external_agents ?? []).filter(
    (a) => a.ready || a.binary_found || a.runner === active,
  );
  const sources = agents.map((a) => ({
    id: a.runner,
    label: a.label,
    detail: t("workspaceSessions.localAccount"),
    disabled: saving,
    select: () => setPreview(a.runner),
  }));
  if (data?.regular_model_available) {
    sources.push({
      id: "oteam",
      label: "Oteam",
      detail: t("workspaceSessions.workspaceSource"),
      disabled: saving,
      select: () => setPreview("oteam"),
    });
  }
  // Browsing an engine never changes the default for other conversations.
  const source =
    sources.find((s) => s.id === preview) ??
    sources.find((s) => s.id === active) ??
    sources[0];
  const agent = agents.find((a) => a.runner === source?.id);
  const current = source?.id === active;
  const disabled =
    saving ||
    loading ||
    !data?.can_manage ||
    Boolean(
      agent &&
        (!data.policy_allowed || (data.multi_user_server && !data.is_admin)),
    );
  const models = agent?.model_options?.length
    ? agent.model_options
    : (agent?.available_models ?? []).map((id) => ({ id, name: id }));
  const choices = agent
    ? models.length
      ? models
      : [
          {
            id: agent.default_model || "",
            name: agent.default_model || t("workspaceSessions.modelDefault"),
            icon: <RotateCcw size={14} />,
          },
        ]
    : source
    ? [{ id: "oteam", name: t("handoffPane.nativeEngine") }]
    : [];
  const selected = current
    ? agent
      ? engine?.model || agent.default_model || ""
      : "oteam"
    : undefined;

  async function apply(payload: SetExecutionEnginePayload) {
    if (disabled) return;
    setSaving(true);
    try {
      await executionEngineApi.set(payload);
      window.dispatchEvent(new Event(EXECUTION_ENGINE_CHANGED_EVENT));
      close();
    } catch (error) {
      message.error(
        apiErrorMessage(error, t("common.saveFailed", "保存失败"), t),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModelPickerPanel
      sources={sources}
      source={source?.id}
      title={
        source ? source.detail + " · " + source.label : t("chat.selectModel")
      }
      description={t("handoffPane.globalScope")}
      manage={
        manage && {
          label: t("handoffPane.globalManage"),
          open: () => {
            close();
            manage();
          },
        }
      }
      models={choices}
      selected={selected}
      disabled={disabled}
      empty={!data ? t("handoffPane.loadFailed") : undefined}
      onSelect={(id) => {
        if (id === selected) return;
        void apply(
          agent
            ? {
                kind: "external_agent",
                runner: agent.runner,
                model: id || undefined,
                thought_level: current
                  ? engine?.thought_level
                  : agent.default_thought_level || undefined,
              }
            : { kind: "model" },
        );
      }}
      onRefresh={async () => {
        if (agent && data?.can_manage) {
          const result = await executionEngineApi.probe(agent.runner);
          if (!result.ready && result.summary) message.warning(result.summary);
        }
        await refreshAsync();
      }}
      onClose={close}
    >
      {current &&
        agent?.thought_level_options?.map((opt) => (
          <button
            type="button"
            key={opt.id}
            disabled={disabled || engine?.thought_level === opt.id}
            aria-pressed={engine?.thought_level === opt.id}
            onClick={() =>
              void apply({
                kind: "external_agent",
                runner: agent.runner,
                model: engine?.model,
                thought_level: opt.id,
              })
            }
          >
            {opt.name || opt.id}
          </button>
        ))}
    </ModelPickerPanel>
  );
}
