import type { ReactNode } from "react";
import { Popover, Tooltip } from "antd";
import { ChevronDown, Gauge, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ModelIcon } from "../../../components/ModelIcon";
import styles from "./ChatModelControls.module.less";

export type WorkspaceModelAction = {
  name: string;
  model?: string;
  effort?: string;
  title?: string;
  onOpen?: () => void;
};

export function WorkspaceModelButton({
  name,
  model,
  effort,
  title,
  onOpen,
}: WorkspaceModelAction) {
  const { t } = useTranslation();
  return (
    <div className={styles.controls}>
      <Tooltip
        title={
          title ||
          (onOpen
            ? `${t("models.externalAgents.title", "外部智能体")} · ${name}`
            : t("chat.boundRunnerHint", { name }))
        }
      >
        <button
          type="button"
          className={styles.workspace}
          onClick={onOpen}
          disabled={!onOpen}
        >
          <ModelIcon model={name} />
          <span>{name}</span>
          {model && (
            <>
              <ModelIcon model={model} beside={name} />
              <span className={styles.modelName}>{model}</span>
            </>
          )}
          {effort && (
            <>
              <Gauge size={14} />
              <span>{effort}</span>
            </>
          )}
        </button>
      </Tooltip>
    </div>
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
