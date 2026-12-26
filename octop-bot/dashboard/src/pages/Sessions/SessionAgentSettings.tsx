import { useState } from "react";
import { Button, Modal, Select, Switch } from "antd";
import { ChevronUp, ChevronDown, RefreshCw, Check } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { LocalSessionEngineInfo as Engine } from "../../api/modules/localSessions";
import { ModelIcon } from "../../components/ModelIcon";
import { message } from "../../utils/antdMessage";
import {
  canStart,
  emptyPreferences,
  modelOptions,
  sessionAgents,
  useSessionAgentPreferences,
} from "./sessionAgentPreferences";
import styles from "./SessionAgentSettings.module.less";

export function AgentModelLabel({ model }: { model: string }) {
  return (
    <span className={styles.label}>
      <ModelIcon model={model} />
      <span>{model}</span>
    </span>
  );
}

export function SessionAgentSettings({
  engines,
  onClose,
  onRefresh,
}: {
  engines: Engine[];
  onClose: () => void;
  onRefresh?: () => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const { prefs, save } = useSessionAgentPreferences(engines);
  const [draft, setDraft] = useState(prefs);
  const [loading, setLoading] = useState(false);
  const { ordered, preferred } = sessionAgents(engines, draft);
  const move = (i: number, d: number) => {
    const order = ordered.map((e) => e.provider);
    [order[i], order[i + d]] = [order[i + d], order[i]];
    setDraft({
      ...draft,
      primary: draft.primary ?? preferred?.provider,
      order,
    });
  };
  const submit = () => {
    try {
      save(draft);
      onClose();
    } catch {
      message.error(t("workspaceSessions.agentSaveFailed"));
    }
  };
  const refresh = async () => {
    if (!onRefresh) return;
    setLoading(true);
    try {
      if (!(await onRefresh()))
        message.error(t("workspaceSessions.loadFailed"));
    } finally {
      setLoading(false);
    }
  };
  return (
    <Modal
      open
      centered
      width={800}
      title={t("workspaceSessions.agentSettings")}
      onCancel={onClose}
      footer={
        <div className={styles.footer}>
          <Button type="text" onClick={() => setDraft(emptyPreferences)}>
            {t("workspaceSessions.resetAgents")}
          </Button>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button
            type="primary"
            data-testid="save-agent-settings"
            onClick={submit}
          >
            {t("common.save")}
          </Button>
        </div>
      }
    >
      <div className={styles.intro}>
        <span>{t("workspaceSessions.agentScope")}</span>
        {onRefresh && (
          <Button
            size="small"
            icon={<RefreshCw size={13} />}
            loading={loading}
            onClick={refresh}
          >
            {t("workspaceSessions.recheckAgents")}
          </Button>
        )}
      </div>
      <div className={styles.table}>
        <div className={styles.legend}>
          <span>{t("workspaceSessions.createEngineLabel")}</span>
          <span>{t("workspaceSessions.agentDefaultModel")}</span>
          <span>{t("workspaceSessions.effortLabel")}</span>
          <span>{t("workspaceSessions.showAgent")}</span>
          <span>{t("workspaceSessions.agentOrder")}</span>
        </div>
        {ordered.map((e, i) => {
          const id = e.provider;
          const primary = id === preferred?.provider;
          const choices = modelOptions(e);
          const model = draft.models[id];
          const effort = draft.efforts[id];
          const visible = primary || !draft.hidden.includes(id);
          return (
            <div className={styles.row} key={id}>
              <div className={styles.name}>
                <span className={styles.label}>
                  <ModelIcon model={id} size={20} />
                  {e.label}
                </span>
                {canStart(e) ? (
                  <button
                    type="button"
                    data-testid={"default-" + id}
                    aria-pressed={primary}
                    onClick={() =>
                      setDraft({
                        ...draft,
                        primary: id,
                        hidden: draft.hidden.filter((p) => p !== id),
                      })
                    }
                  >
                    {primary && <Check size={12} />}
                    {t(
                      primary
                        ? "workspaceSessions.defaultAgent"
                        : "workspaceSessions.setDefaultAgent",
                    )}
                  </button>
                ) : (
                  <small>
                    {t(
                      e.available
                        ? "workspaceSessions.engineCannotCreate"
                        : "workspaceSessions.engineUnavailable",
                    )}
                  </small>
                )}
              </div>
              <div data-testid={"agent-model-" + id}>
                <Select
                  size="small"
                  showSearch
                  allowClear
                  disabled={!canStart(e) || !choices.length}
                  aria-label={
                    e.label + " " + t("workspaceSessions.agentDefaultModel")
                  }
                  placeholder={
                    e.default_model || t("workspaceSessions.modelDefault")
                  }
                  value={model && choices.includes(model) ? model : undefined}
                  options={choices.map((value) => ({ value, label: value }))}
                  optionRender={({ value }) => (
                    <AgentModelLabel model={String(value)} />
                  )}
                  onChange={(value) =>
                    setDraft({
                      ...draft,
                      models: { ...draft.models, [id]: value },
                      efforts:
                        id === "pi"
                          ? { ...draft.efforts, pi: undefined }
                          : draft.efforts,
                    })
                  }
                />
              </div>
              <div data-testid={"agent-effort-" + id}>
                {e.efforts.length > 0 ? (
                  <Select
                    size="small"
                    allowClear
                    disabled={!canStart(e)}
                    aria-label={
                      e.label + " " + t("workspaceSessions.effortLabel")
                    }
                    placeholder={t("workspaceSessions.effortDefault")}
                    value={
                      effort && e.efforts.includes(effort) ? effort : undefined
                    }
                    options={e.efforts.map((value) => ({
                      value,
                      label: value,
                    }))}
                    onChange={(value) =>
                      setDraft({
                        ...draft,
                        efforts: { ...draft.efforts, [id]: value },
                      })
                    }
                  />
                ) : (
                  <small>{t("workspaceSessions.byModel")}</small>
                )}
              </div>
              <Switch
                size="small"
                data-testid={"visible-" + id}
                aria-label={e.label + " " + t("workspaceSessions.showAgent")}
                checked={visible}
                disabled={primary}
                onChange={(show) =>
                  setDraft({
                    ...draft,
                    hidden: show
                      ? draft.hidden.filter((p) => p !== id)
                      : [...draft.hidden, id],
                  })
                }
              />
              <div className={styles.sort}>
                <Button
                  size="small"
                  type="text"
                  icon={<ChevronUp size={15} />}
                  disabled={!i}
                  aria-label={t("workspaceSessions.moveUp") + " " + e.label}
                  onClick={() => move(i, -1)}
                />
                <Button
                  size="small"
                  type="text"
                  icon={<ChevronDown size={15} />}
                  disabled={i === ordered.length - 1}
                  aria-label={t("workspaceSessions.moveDown") + " " + e.label}
                  onClick={() => move(i, 1)}
                />
              </div>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}
