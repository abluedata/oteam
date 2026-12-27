import { useState } from "react";
import { Popover, Spin } from "antd";
import { Check, ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  executionEngineApi,
  type ExternalAgentOption,
} from "../../../api/modules/executionEngine";
import { providerApi } from "../../../api/modules/provider";
import styles from "./ChatModelControls.module.less";

type Choice = { model: string; effort: string };
export type RoundSelection = {
  runner: string;
  expert: string;
  value?: Choice;
  change: (next?: Choice) => void;
};
type Catalog = {
  models: ExternalAgentOption[];
  efforts: ExternalAgentOption[];
  defaults: Choice;
};

async function loadChoices(runner: string, expert: string): Promise<Catalog> {
  if (runner === "direct") {
    const providers = await providerApi.listResolvedModels(expert);
    return {
      models: providers.map((p) => ({
        id: p.provider_name + "/" + p.model,
        name: p.name || p.model,
      })),
      efforts: [],
      defaults: { model: "", effort: "" },
    };
  }
  const { engine, external_agents } = await executionEngineApi.get();
  const agent = external_agents.find((a) => a.runner === runner);
  const active = engine.kind === "external_agent" && engine.runner === runner;
  const models = agent?.model_options?.length
    ? agent.model_options
    : (agent?.available_models ?? []).map((id) => ({ id, name: id }));
  const efforts = agent?.thought_level_options ?? [];
  return {
    models: models.filter((m) => !m.id.toLowerCase().includes("orchestrator")),
    efforts,
    defaults: {
      model:
        active && models.some((m) => m.id === engine.model) ? engine.model : "",
      effort:
        active && efforts.some((o) => o.id === engine.thought_level)
          ? engine.thought_level || ""
          : "",
    },
  };
}

export function RoundModelPicker({
  name,
  model,
  effort,
  round,
}: {
  name: string;
  model?: string;
  effort?: string;
  round: RoundSelection;
}) {
  const { t } = useTranslation();
  const [catalog, setCatalog] = useState<Catalog | null>();
  const [open, setOpen] = useState(false);
  const selection = round.value ?? catalog?.defaults;
  function select(choice?: Choice) {
    round.change(choice);
    setOpen(false);
  }
  const label = [
    name,
    round.value?.model || model,
    round.value?.effort || effort,
  ]
    .filter(Boolean)
    .join(" · ");
  function options(kind: keyof Choice, items: ExternalAgentOption[]) {
    if (!items.length || !selection) return null;
    return (
      <>
        <strong>
          {t(
            kind === "model"
              ? "handoffPane.roundModel"
              : "handoffPane.roundEffort",
          )}
        </strong>
        {items.map(({ id, name }) => (
          <button
            key={id}
            type="button"
            title={id}
            aria-pressed={selection[kind] === id}
            onClick={() => select({ ...selection, [kind]: id })}
          >
            <span>{round.runner === "direct" ? id : name || id}</span>
            {selection[kind] === id && <Check size={14} />}
          </button>
        ))}
      </>
    );
  }
  return (
    <div className={styles.controls}>
      <Popover
        placement="topLeft"
        trigger="click"
        open={open}
        destroyOnHidden
        onOpenChange={(visible) => {
          setOpen(visible);
          if (visible) {
            setCatalog(undefined);
            void loadChoices(round.runner, round.expert).then(setCatalog, () =>
              setCatalog(null),
            );
          }
        }}
        content={
          <div className={styles.roundPicker}>
            <span>{t("handoffPane.roundOnly")}</span>
            {catalog === undefined ? (
              <Spin size="small" />
            ) : catalog === null ? (
              <span role="alert">{t("handoffPane.loadFailed")}</span>
            ) : !catalog.models.length && !catalog.efforts.length ? (
              <span>{t("handoffPane.noChoice")}</span>
            ) : (
              <>
                {options("model", catalog.models)}
                {options("effort", catalog.efforts)}
              </>
            )}
            {round.value && (
              <button type="button" onClick={() => select()}>
                {t("handoffPane.roundReset")}
              </button>
            )}
          </div>
        }
      >
        <button
          type="button"
          className={styles.workspace}
          aria-expanded={open}
          title={t("handoffPane.roundOnly")}
        >
          <span className={styles.modelName}>
            {t(
              round.value
                ? "handoffPane.nextSetting"
                : "handoffPane.lastSetting",
            )}{" "}
            · {label}
          </span>
          <ChevronDown size={13} aria-hidden />
        </button>
      </Popover>
    </div>
  );
}
