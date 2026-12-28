import { useState, type ReactNode } from "react";
import { Popover, Tooltip } from "antd";
import { ChevronDown, Gauge, Info, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { modelPopoverProps } from "../../../components/ModelPickerPanel";
import { GlobalModelPanel } from "./GlobalModelPanel";
import { ModelIcon } from "../../../components/ModelIcon";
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
  const identity = [name, model, effort].filter(Boolean).join(" · ");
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
          {...modelPopoverProps}
          open={open}
          onOpenChange={setOpen}
          content={
            <GlobalModelPanel close={() => setOpen(false)} manage={onOpen} />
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
      {...modelPopoverProps}
      open={!lockedHint && open === key}
      onOpenChange={(visible) => onOpen(visible ? key : null)}
      content={menu}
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
