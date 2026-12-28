import { useState } from "react";
import { Popover } from "antd";
import { ChevronDown, RotateCcw } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  LocalSessionEngineInfo as Engine,
  LocalSessionProvider as Provider,
} from "../../api/modules/localSessions";
import { isExternalAgentId } from "../../api/modules/externalAgents";
import { executionEngineApi } from "../../api/modules/executionEngine";
import { ModelIcon } from "../../components/ModelIcon";
import { message } from "../../utils/antdMessage";
import {
  ModelPickerPanel,
  modelPopoverProps,
} from "../../components/ModelPickerPanel";
import { canStart, modelOptions } from "./sessionAgentPreferences";
import { SessionAgentSettings } from "./SessionAgentSettings";
import styles from "./SessionAgentPicker.module.less";

interface Props {
  engines: Engine[];
  visible: Engine[];
  locked: boolean;
  inSession?: boolean;
  sessionProvider?: Provider;
  provider: Provider;
  label: string;
  model: string;
  onProvider: (provider: Provider) => void;
  onModel: (model: string) => void;
  onRefresh?: () => Promise<boolean>;
}

export function SessionAgentPicker({
  engines,
  visible,
  locked,
  inSession = false,
  sessionProvider,
  provider,
  label,
  model,
  onProvider,
  onModel,
  onRefresh,
}: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  const [status, setStatus] = useState<{ id: Provider; text: string }>();
  const engine = engines.find((e) => e.provider === provider);
  const choices = open ? modelOptions(engine) : [];
  if (open && model && !choices.includes(model)) choices.unshift(model);
  const sourceLabel = (id: Provider) =>
    t(
      id === "oteam"
        ? "workspaceSessions.workspaceSource"
        : "workspaceSessions.localAccount",
    );
  const refresh = async () => {
    setStatus(undefined);
    if (engine?.available && isExternalAgentId(provider)) {
      const result = await executionEngineApi.probe(provider);
      setStatus({
        id: provider,
        text: [result.version, result.summary].filter(Boolean).join(" · "),
      });
    }
    if (!(await onRefresh?.()))
      message.error(t("workspaceSessions.loadFailed"));
  };
  const handoff = inSession && sessionProvider && provider !== sessionProvider;
  const title = t("workspaceSessions.agentPicker");
  return (
    <>
      <Popover
        {...modelPopoverProps}
        open={open}
        onOpenChange={setOpen}
        content={
          <ModelPickerPanel
            sources={
              locked
                ? undefined
                : visible.map((item) => ({
                    id: item.provider,
                    label: item.label,
                    disabled: !canStart(item),
                    detail: canStart(item)
                      ? sourceLabel(item.provider)
                      : t(
                          item.available
                            ? "workspaceSessions.engineCannotCreate"
                            : "workspaceSessions.engineUnavailable",
                        ),
                    select: () => {
                      if (item.provider !== provider) onProvider(item.provider);
                    },
                  }))
            }
            source={provider}
            title={sourceLabel(provider) + " · " + label}
            description={
              locked
                ? t(
                    inSession
                      ? "workspaceSessions.agentBusy"
                      : "workspaceSessions.agentFixed",
                  )
                : [t("workspaceSessions.modelDefault"), engine?.default_model]
                    .filter(Boolean)
                    .join(" · ")
            }
            manage={{
              label: t("workspaceSessions.agentSettings"),
              testId: "session-agent-settings",
              open: () => {
                setOpen(false);
                setSettings(true);
              },
            }}
            models={[
              ...choices.map((id) => ({ id, name: id })),
              {
                id: "",
                name: t("workspaceSessions.modelDefault"),
                icon: <RotateCcw size={14} />,
              },
            ]}
            selected={model}
            onSelect={(id) => {
              onModel(id);
              setOpen(false);
            }}
            onRefresh={onRefresh && refresh}
            onClose={() => setOpen(false)}
          >
            {!choices.length && <span>{t("workspaceSessions.noCatalog")}</span>}
            {handoff && (
              <span data-testid="agent-handoff-hint">
                {t("workspaceSessions.agentHandoffHint")}
              </span>
            )}
            {status?.id === provider && status.text && (
              <span role="status">{status.text}</span>
            )}
          </ModelPickerPanel>
        }
      >
        <button
          type="button"
          className={styles.trigger}
          data-testid="session-agent-picker"
          aria-expanded={open}
          aria-haspopup="dialog"
          title={title}
        >
          <span
            data-testid={
              inSession || locked ? "composer-provider-identity" : undefined
            }
            className={styles.identity}
          >
            <ModelIcon model={provider} />
            <span>{label}</span>
          </span>
          {model && <ModelIcon model={model} beside={provider} size={15} />}
          <span className={styles.current}>
            {model || t("workspaceSessions.modelDefault")}
          </span>
          <ChevronDown size={13} />
        </button>
      </Popover>
      {settings && (
        <SessionAgentSettings
          engines={engines}
          onRefresh={onRefresh}
          onClose={() => setSettings(false)}
        />
      )}
    </>
  );
}
