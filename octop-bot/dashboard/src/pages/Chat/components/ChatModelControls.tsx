import { useState, type ReactNode } from "react";
import { Popover, Spin, Tooltip } from "antd";
import { Check, ChevronDown, Gauge, Info, Settings2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  executionEngineApi,
  type ExecutionEnginePayload,
} from "../../../api/modules/executionEngine";
import { ModelIcon } from "../../../components/ModelIcon";
import { message as antMessage } from "@/utils/antdMessage";
import { EXECUTION_ENGINE_CHANGED_EVENT } from "../utils/executionEngineEvents";
import { RoundModelPicker, type RoundSelection } from "./RoundModelPicker";
import styles from "./ChatModelControls.module.less";

export type WorkspaceModelAction = {
  name: string;
  model?: string;
  effort?: string;
  title?: string;
  onOpen?: () => void;
  inlineSwitch?: boolean;
  round?: RoundSelection;
};

export function WorkspaceModelButton({
  name,
  model,
  effort,
  title,
  onOpen,
  inlineSwitch = false,
}: WorkspaceModelAction) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [engineState, setEngineState] = useState<ExecutionEnginePayload | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const identity = [name, model, effort].filter(Boolean).join(" · ");

  const loadEngine = async () => {
    setLoading(true);
    try {
      setEngineState(await executionEngineApi.get());
    } catch {
      setEngineState(null);
      antMessage.error(t("handoffPane.loadFailed"));
    } finally {
      setLoading(false);
    }
  };

  const applyEngine = async (payload: {
    kind: "model" | "external_agent";
    runner?: string;
    model?: string;
    thought_level?: string;
  }) => {
    if (saving) return;
    setSaving(true);
    try {
      const updated = await executionEngineApi.set(payload);
      setEngineState(updated);
      window.dispatchEvent(new Event(EXECUTION_ENGINE_CHANGED_EVENT));
      setOpen(false);
    } catch {
      antMessage.error(t("common.saveFailed", "保存失败"));
    } finally {
      setSaving(false);
    }
  };

  const currentRunner = engineState?.external_agents?.find(
    (a) => a.runner === engineState.engine.runner,
  );
  const modelChoices =
    currentRunner?.model_options ??
    (currentRunner?.available_models ?? []).map((id) => ({ id, name: id }));
  const effortChoices = currentRunner?.thought_level_options ?? [];

  const trigger = (
    <button
      type="button"
      className={styles.workspace}
      title={onOpen && !inlineSwitch ? undefined : identity}
      onClick={inlineSwitch ? undefined : onOpen}
      aria-expanded={onOpen && !inlineSwitch ? undefined : open}
    >
      <ModelIcon model={name} />
      <span className={styles.engine}>{name}</span>
      {model && (
        <>
          <ModelIcon model={model} beside={name} />
          <span className={styles.modelName}>{model}</span>
        </>
      )}
      {effort && (
        <>
          <Gauge size={14} />
          <span className={styles.effort}>{effort}</span>
        </>
      )}
      {inlineSwitch ? (
        <ChevronDown size={13} aria-hidden />
      ) : (
        !onOpen && <Info size={13} aria-hidden />
      )}
    </button>
  );

  if (inlineSwitch) {
    return (
      <div className={styles.controls}>
        <Popover
          trigger="click"
          placement="topLeft"
          open={open}
          onOpenChange={(visible) => {
            setOpen(visible);
            if (visible) void loadEngine();
          }}
          destroyOnHidden
          content={
            <div
              style={{
                width: 260,
                maxHeight: 340,
                overflowY: "auto",
                display: "flex",
                flexDirection: "column",
                gap: 6,
                fontSize: 12.5,
              }}
            >
              <small>{t("handoffPane.globalScope")}</small>
              {loading ? (
                <div style={{ padding: 14, textAlign: "center" }}>
                  <Spin size="small" />
                </div>
              ) : (
                <>
                  {engineState?.regular_model_available && (
                    <button
                      type="button"
                      disabled={
                        saving ||
                        engineState.engine.kind === "model" ||
                        !engineState.can_manage
                      }
                      onClick={() => void applyEngine({ kind: "model" })}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        padding: "6px 8px",
                        borderRadius: 7,
                        border: "1px solid var(--fn-border-primary)",
                        background: "var(--fn-bg-elevated)",
                        cursor: "pointer",
                        textAlign: "left",
                      }}
                    >
                      <span>{t("handoffPane.nativeEngine")}</span>
                      {engineState.engine.kind === "model" && (
                        <Check size={13} />
                      )}
                    </button>
                  )}
                  {(engineState?.external_agents ?? [])
                    .filter((a) => a.ready || a.binary_found)
                    .map((agent) => {
                      const active =
                        engineState?.engine.kind === "external_agent" &&
                        engineState.engine.runner === agent.runner;
                      return (
                        <button
                          key={agent.runner}
                          type="button"
                          disabled={
                            saving || active || !engineState?.can_manage
                          }
                          onClick={() =>
                            void applyEngine({
                              kind: "external_agent",
                              runner: agent.runner,
                              model: agent.default_model || undefined,
                              thought_level:
                                agent.default_thought_level || undefined,
                            })
                          }
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            padding: "6px 8px",
                            borderRadius: 7,
                            border: active
                              ? "1px solid var(--fn-color-brand)"
                              : "1px solid var(--fn-border-primary)",
                            background: "var(--fn-bg-elevated)",
                            cursor: "pointer",
                            textAlign: "left",
                          }}
                        >
                          <span>{agent.label}</span>
                          {active && <Check size={13} />}
                        </button>
                      );
                    })}
                  {modelChoices.length > 0 && currentRunner && (
                    <div
                      style={{
                        borderTop: "1px solid var(--fn-border-primary)",
                        paddingTop: 6,
                        display: "flex",
                        flexDirection: "column",
                        gap: 4,
                      }}
                    >
                      <small style={{ color: "var(--fn-text-tertiary)" }}>
                        {currentRunner.label} {t("chat.selectModel")}
                      </small>
                      {modelChoices.map((opt) => {
                        const active = engineState?.engine.model === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={
                              saving || active || !engineState?.can_manage
                            }
                            onClick={() =>
                              void applyEngine({
                                kind: "external_agent",
                                runner: currentRunner.runner,
                                model: opt.id,
                                thought_level:
                                  engineState?.engine.thought_level,
                              })
                            }
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              padding: "4px 8px",
                              borderRadius: 6,
                              border: 0,
                              background: active
                                ? "var(--fn-bg-hover)"
                                : "transparent",
                              cursor: "pointer",
                              textAlign: "left",
                            }}
                          >
                            <span>{opt.name}</span>
                            {active && <Check size={13} />}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {effortChoices.length > 0 && currentRunner && (
                    <div
                      style={{
                        borderTop: "1px solid var(--fn-border-primary)",
                        paddingTop: 6,
                        display: "flex",
                        gap: 4,
                        flexWrap: "wrap",
                      }}
                    >
                      {effortChoices.map((opt) => {
                        const active =
                          engineState?.engine.thought_level === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={
                              saving || active || !engineState?.can_manage
                            }
                            onClick={() =>
                              void applyEngine({
                                kind: "external_agent",
                                runner: currentRunner.runner,
                                model: engineState?.engine.model,
                                thought_level: opt.id,
                              })
                            }
                            style={{
                              padding: "3px 8px",
                              borderRadius: 999,
                              border: active
                                ? "1px solid var(--fn-color-brand)"
                                : "1px solid var(--fn-border-primary)",
                              background: "var(--fn-bg-elevated)",
                              cursor: "pointer",
                              fontSize: 11.5,
                            }}
                          >
                            {opt.name}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {onOpen && (
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        onOpen();
                      }}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        padding: "6px 8px",
                        borderTop: "1px solid var(--fn-border-primary)",
                        borderLeft: 0,
                        borderRight: 0,
                        borderBottom: 0,
                        background: "transparent",
                        color: "var(--fn-text-secondary)",
                        cursor: "pointer",
                      }}
                    >
                      <Settings2 size={13} />
                      <span>{t("handoffPane.globalManage")}</span>
                    </button>
                  )}
                </>
              )}
            </div>
          }
        >
          {trigger}
        </Popover>
      </div>
    );
  }

  return (
    <div className={styles.controls}>
      {onOpen ? (
        <Tooltip
          title={
            (title || t("models.externalAgents.title", "外部智能体")) +
            " · " +
            identity
          }
        >
          {trigger}
        </Tooltip>
      ) : (
        <Popover
          trigger="click"
          placement="topLeft"
          open={open}
          onOpenChange={setOpen}
          destroyOnHidden
          content={
            <div className={styles.details}>
              <strong>{name}</strong>
              {model && (
                <span>
                  {t("chat.selectModel", "Model")} · {model}
                </span>
              )}
              {effort && (
                <span>
                  {t("chat.reasoningEffort", "思考强度")} · {effort}
                </span>
              )}
              <span>
                {title ||
                  t("chat.boundRunnerHint", {
                    name,
                    defaultValue:
                      "这位专家已绑定 {{name}}，切换全局智能体不会改变这项绑定。",
                  })}
              </span>
            </div>
          }
        >
          {trigger}
        </Popover>
      )}
    </div>
  );
}

export function FixedComposerModel({
  action,
  handoff,
  lockedHint,
}: {
  action?: WorkspaceModelAction;
  handoff: boolean;
  lockedHint?: string;
}) {
  const { t } = useTranslation();
  if (handoff && action?.round)
    return <RoundModelPicker {...action} round={action.round} />;
  const hint = handoff ? t("handoffPane.scope") : lockedHint;
  return (
    <WorkspaceModelButton
      name={action?.name || t("chat.selectModel", "Model")}
      model={action?.model}
      effort={action?.effort}
      inlineSwitch={!handoff && !lockedHint && Boolean(action?.inlineSwitch)}
      title={
        action?.title ||
        hint ||
        (!action
          ? t(
              "models.noModelsAvailable",
              "暂无可用模型，请先授权至少一个提供商并配置模型。",
            )
          : undefined)
      }
      onOpen={handoff || lockedHint ? undefined : action?.onOpen}
    />
  );
}

type Picker = "model" | "effort";

interface Props {
  icon: ReactNode;
  label: string;
  title: string;
  effort?: string | null;
  lockedHint?: string;
  menu: ReactNode;
  open: Picker | null;
  onOpen: (picker: Picker | null) => void;
  onClear?: () => void;
}

export default function ChatModelControls({
  icon,
  label,
  title,
  effort,
  lockedHint,
  menu,
  open,
  onOpen,
  onClear,
}: Props) {
  const { t } = useTranslation();
  const picker = (
    key: Picker,
    name: string,
    value: string,
    mark: ReactNode,
  ) => (
    <Popover
      trigger="click"
      placement="topLeft"
      arrow={false}
      open={!lockedHint && open === key}
      onOpenChange={(visible) => onOpen(visible ? key : null)}
      content={menu}
      destroyOnHidden
    >
      <button
        type="button"
        className={styles.trigger}
        disabled={!!lockedHint}
        title={lockedHint || (key === "model" ? title : name)}
        aria-label={name}
        aria-expanded={open === key}
      >
        {mark}
        <span>{value}</span>
        {!lockedHint && <ChevronDown size={13} />}
      </button>
    </Popover>
  );

  return (
    <div className={styles.controls}>
      <div className={styles.model}>
        {picker("model", t("chat.selectModel", "Model"), label, icon)}
        {onClear && !lockedHint && (
          <button
            type="button"
            className={styles.clear}
            onClick={onClear}
            aria-label={t("chat.modelAuto", "Auto")}
          >
            <X size={12} />
          </button>
        )}
      </div>
      {effort &&
        picker(
          "effort",
          t("chat.reasoningEffort", "思考强度"),
          effort,
          <Gauge size={14} />,
        )}
    </div>
  );
}
