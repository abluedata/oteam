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
