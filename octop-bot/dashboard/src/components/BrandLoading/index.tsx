import { createElement } from "react";
import { useTranslation } from "react-i18next";

import styles from "./BrandLoading.module.less";

interface BrandLoadingProps {
  label?: string;
  /** Cover the viewport. Route fallbacks fill their parent instead. */
  viewport?: boolean;
}

export default function BrandLoading({ label, viewport }: BrandLoadingProps) {
  const { t } = useTranslation();
  // The element registered by index.html supplies its own animated dots.
  const status = (label ?? t("common.loading")).replace(/(?:…|\.\.\.)\s*$/, "");

  return (
    <div
      className={viewport ? `${styles.host} ${styles.viewport}` : styles.host}
      role="status"
      aria-live="polite"
    >
      {createElement("oteam-loading", null, status)}
    </div>
  );
}
