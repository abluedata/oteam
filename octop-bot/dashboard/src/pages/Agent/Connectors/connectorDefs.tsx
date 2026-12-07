import { Cable, Mail } from "lucide-react";

import { getConnectorLogo } from "../../../assets/connectors";
import type { ConnectorCatalogEntry } from "../../../api/modules/connectors";
import styles from "./index.module.less";

/** Connectors with a top auth button — hide redundant links under form fields. */
export const HIDE_INLINE_FIELD_GUIDE_KINDS = new Set(["github"]);

export function connectorAccent(
  entry: Pick<ConnectorCatalogEntry, "kind" | "color">,
): string {
  return entry.color || "#1677ff";
}

export function ConnectorLogo({
  kind,
  icon,
  size = 22,
}: {
  kind: string;
  icon?: string | null;
  size?: number;
}) {
  const src =
    getConnectorLogo(kind) ?? (icon ? getConnectorLogo(icon) : undefined);
  if (!src) {
    const Icon = kind === "agently-cli" ? Mail : Cable;
    return (
      <Icon
        size={size}
        className={styles.connectorMcpFallbackIcon}
        aria-hidden
      />
    );
  }
  return (
    <img
      src={src}
      alt=""
      className={styles.connectorLogo}
      style={{ width: size, height: size }}
      draggable={false}
    />
  );
}
