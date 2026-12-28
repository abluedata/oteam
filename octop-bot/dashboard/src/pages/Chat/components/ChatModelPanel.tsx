import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Brain, ChevronRight, Route, Star } from "lucide-react";
import { useTranslation } from "react-i18next";
import { preferencesApi } from "../../../api/modules/preferences";
import type { ResolvedModel } from "../../../api/types";
import { ModelPickerPanel } from "../../../components/ModelPickerPanel";
import { message } from "../../../utils/antdMessage";
import {
  modelOptionLabel,
  modelOptionValue,
} from "../../../utils/modelOptions";
import styles from "../index.module.less";
import type { ComposerOptions } from "./chatInputTypes";

interface Props {
  models: ResolvedModel[];
  selected?: string | null;
  onModelChange: ComposerOptions["onModelChange"];
  modelPreference?: ComposerOptions["modelPreference"];
  refresh: ComposerOptions["onRefreshModels"];
  openReasoning?: (id: string) => void;
  reasoningSummary: (model: ResolvedModel, active: boolean) => string | null;
  remote: boolean;
  compact: boolean;
  close: () => void;
}

export function ChatModelPanel({
  models,
  selected,
  onModelChange,
  modelPreference,
  refresh,
  openReasoning,
  reasoningSummary,
  remote,
  compact,
  close,
}: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [provider, setProvider] = useState("");
  const [localPreference, setLocalPreference] = useState<string | null>(null);
  const preferredModelRef = modelPreference
    ? modelPreference.value
    : localPreference;
  const setPreferredModelRef = modelPreference?.onChange ?? setLocalPreference;
  const [preferredBusy, setPreferredBusy] = useState(false);

  useEffect(() => {
    if (modelPreference) return;
    let cancelled = false;
    preferencesApi
      .get()
      .then((prefs) => {
        if (!cancelled) setLocalPreference(prefs.preferred_model ?? null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [modelPreference]);

  const togglePreferredModel = async (value: string, label: string) => {
    const next = preferredModelRef === value ? null : value;
    setPreferredBusy(true);
    try {
      const prefs = await preferencesApi.patch({ preferred_model: next });
      setPreferredModelRef(prefs.preferred_model ?? null);
      message.success(
        next
          ? t("models.preferredModelSet", { model: label })
          : t("models.preferredModelCleared"),
      );
    } catch {
      message.error(t("models.preferredModelFailed"));
    } finally {
      setPreferredBusy(false);
    }
  };

  const providers = [...new Set(models.map((m) => m.provider_name))];
  const source = providers.includes(provider) ? provider : "";
  const all = t("chat.allModelProviders");
  const preferredModel = models.find(
    (m) => modelOptionValue(m) === preferredModelRef,
  );
  const autoHint = preferredModel
    ? t("chat.modelAutoPreferredHint", {
        model: modelOptionLabel(preferredModel),
      })
    : t("chat.modelAutoHint", "Use agent default");
  const autoLabel = t("chat.modelAuto", "Auto");

  const choices = models
    .filter((m) => !source || m.provider_name === source)
    .map((model) => {
      const id = modelOptionValue(model);
      const name = modelOptionLabel(model);
      const preferred = preferredModelRef === id;
      const summary = reasoningSummary(model, id === selected);
      return {
        id,
        name: source ? model.name || model.model : name,
        actions: (
          <>
            <button
              type="button"
              className={styles.modelMenuPrefer}
              aria-label={t(
                preferred ? "models.clearPreferred" : "models.setAsPreferred",
              )}
              aria-pressed={preferred}
              disabled={preferredBusy}
              onClick={() => void togglePreferredModel(id, name)}
            >
              <Star size={14} fill={preferred ? "currentColor" : "none"} />
            </button>
            {model.reasoning_config && openReasoning && (
              <button
                type="button"
                className={styles.modelMenuReasoning}
                onClick={() => openReasoning(id)}
                aria-label={name + " " + t("chat.reasoningMode", "思考模式")}
              >
                <Brain size={14} />
                {summary && <span>{summary}</span>}
                {model.reasoning_config.adapter !== "status_only" && (
                  <ChevronRight size={14} />
                )}
              </button>
            )}
          </>
        ),
      };
    });
  return (
    <ModelPickerPanel
      heading={t("models.provider")}
      compact={compact}
      sources={
        providers.length > 1
          ? ["", ...providers].map((id) => ({
              id,
              label: id || all,
              select: () => setProvider(id),
            }))
          : undefined
      }
      source={source}
      title={source || (providers.length === 1 ? providers[0] : all)}
      description={autoLabel + " · " + autoHint}
      manage={{
        label: remote
          ? t("chat.remoteExpert.manageOnPeer")
          : t("chat.modelPickerManage"),
        open: () => {
          if (remote) {
            message.info(t("chat.remoteExpert.manageToast"));
            return;
          }
          close();
          navigate("/admin/models");
        },
      }}
      models={[
        { id: "", name: autoLabel, icon: <Route size={14} />, hint: autoHint },
        ...choices,
      ]}
      selected={selected || ""}
      onSelect={(id) => {
        onModelChange?.(id && id !== selected ? id : null);
        close();
      }}
      onClose={close}
      onRefresh={refresh}
    />
  );
}
