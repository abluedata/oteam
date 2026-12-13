import cx from "classnames";
import { customProviderLogo, getProviderLogo } from "../../../assets/providers";
import styles from "../index.module.less";

const PICKER_PANEL_TARGET_HEIGHT = 400;
const PICKER_PANEL_VIEWPORT_GUTTER = 16;

export function resolveModelLogo(model: {
  provider_name: string;
  provider_kind: string;
}): string {
  const name = model.provider_name;
  const slug = name.toLowerCase().replace(/\s+/g, "-");
  return (
    getProviderLogo(name) ??
    getProviderLogo(name.toLowerCase()) ??
    getProviderLogo(slug) ??
    getProviderLogo(model.provider_kind) ??
    customProviderLogo
  );
}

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
