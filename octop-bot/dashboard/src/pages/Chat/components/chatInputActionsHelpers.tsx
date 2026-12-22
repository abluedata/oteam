import { Tooltip } from "antd";
import { Wand2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { CompletionToggle } from "../../../components/PromptCompletion";
import cx from "classnames";
import styles from "../index.module.less";

const PICKER_PANEL_TARGET_HEIGHT = 400;
const PICKER_PANEL_VIEWPORT_GUTTER = 16;

export function capPickerPanelHeight(menuHeight: number): number {
  const available = window.innerHeight - PICKER_PANEL_VIEWPORT_GUTTER;
  return Math.max(menuHeight, Math.min(PICKER_PANEL_TARGET_HEIGHT, available));
}

export function PlusMenuCount({
  count,
  className,
}: {
  count: number;
  className?: string;
}) {
  if (count <= 0) return null;
  return (
    <span className={cx(styles.mobileOverflowItemCount, className)}>
      <span className={styles.mobileOverflowItemCountText}>{count}</span>
    </span>
  );
}

export function WritingTools({
  disabled,
  polishing,
  polish,
  close,
}: {
  disabled: boolean;
  polishing: boolean;
  polish: () => void;
  close?: () => void;
}) {
  const { t } = useTranslation();
  const label = t("chat.polish.tooltip");
  const icon = (
    <Wand2 size={16} className={polishing ? styles.spinIcon : undefined} />
  );
  const className = close ? styles.mobileOverflowItem : styles.secondaryBtn;
  const button = (
    <button
      type="button"
      className={className}
      aria-label={label}
      disabled={disabled}
      onClick={() => {
        polish();
        close?.();
      }}
    >
      {close ? (
        <span className={styles.mobileOverflowItemMain}>
          {icon}
          <span>{label}</span>
        </span>
      ) : (
        icon
      )}
    </button>
  );
  return (
    <>
      <CompletionToggle className={className} onClose={close} />
      {close ? (
        button
      ) : (
        <Tooltip title={label} mouseEnterDelay={0.4}>
          {button}
        </Tooltip>
      )}
    </>
  );
}
