import { useState } from "react";
import { useRequest } from "ahooks";
import {
  ModelPickerPanel,
  modelPopoverProps,
} from "../../../components/ModelPickerPanel";
import { Popover, Spin } from "antd";
import { ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  executionEngineApi,
  type ExternalAgentOption,
} from "../../../api/modules/executionEngine";
import {
  modelOptionLabel,
  modelOptionValue,
} from "../../../utils/modelOptions";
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
        id: modelOptionValue(p),
        name: modelOptionLabel(p),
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

function RoundModelPanel({
  round,
  name,
  close,
}: {
  round: RoundSelection;
  name: string;
  close: () => void;
}) {
  const { t } = useTranslation();
  const { data, loading, refreshAsync } = useRequest(() =>
    loadChoices(round.runner, round.expert),
  );
  const selection = round.value ?? data?.defaults;
  function select(choice?: Choice) {
    round.change(choice);
    close();
  }
  if (!data && loading) return <Spin size="small" />;
  return (
    <ModelPickerPanel
      title={t("handoffPane.roundModel") + " · " + name}
      description={t("handoffPane.roundOnly")}
      models={data?.models ?? []}
      selected={selection?.model}
      empty={!data ? t("handoffPane.loadFailed") : undefined}
      onSelect={(model) => selection && select({ ...selection, model })}
      onRefresh={async () => {
        await refreshAsync();
      }}
      onClose={close}
    >
      {!!data?.efforts.length && <span>{t("handoffPane.roundEffort")}</span>}
      {data?.efforts.map(({ id, name }) => (
        <button
          type="button"
          key={id}
          aria-pressed={selection?.effort === id}
          onClick={() => selection && select({ ...selection, effort: id })}
        >
          {name || id}
        </button>
      ))}
      {round.value && (
        <button type="button" onClick={() => select()}>
          {t("handoffPane.roundReset")}
        </button>
      )}
    </ModelPickerPanel>
  );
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
  const [open, setOpen] = useState(false);
  const label = [
    name,
    round.value?.model || model,
    round.value?.effort || effort,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className={styles.controls}>
      <Popover
        {...modelPopoverProps}
        open={open}
        onOpenChange={setOpen}
        content={
          <RoundModelPanel
            key={JSON.stringify([round.runner, round.expert])}
            name={name}
            round={round}
            close={() => setOpen(false)}
          />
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
