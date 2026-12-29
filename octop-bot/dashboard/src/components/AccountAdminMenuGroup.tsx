import { useId, useState } from "react";
import { ChevronRight, RefreshCw, Shield } from "lucide-react";
import { useTranslation } from "react-i18next";
import cx from "classnames";
import type { NavItem } from "../layouts/sidebarNav";
import styles from "./AvatarDropdown.module.less";

const COLLAPSE_THRESHOLD = 3;

interface Props {
  adminItems: NavItem[];
  canCheckUpdates: boolean;
  currentPath: string;
  onSelect: (path: string) => void;
}

/**
 * Collapses dense admin links (3+ entries) behind an in-place expandable row
 * so the account popover stays compact beside the left rail while preserving
 * single-click visibility for users who only hold 1–2 delegated admin entries.
 */
export default function AccountAdminMenuGroup({
  adminItems,
  canCheckUpdates,
  currentPath,
  onSelect,
}: Props) {
  const { t } = useTranslation();
  const listId = useId();
  const totalCount = adminItems.length + (canCheckUpdates ? 1 : 0);
  const collapsible = adminItems.length > 0 && totalCount >= COLLAPSE_THRESHOLD;
  const activeInAdmin =
    adminItems.some(
      (item) =>
        currentPath === item.path || currentPath.startsWith(item.path + "/"),
    ) || currentPath.startsWith("/admin/");
  const [expanded, setExpanded] = useState(activeInAdmin);

  if (totalCount === 0) return null;

  const updateButton = canCheckUpdates ? (
    <button
      type="button"
      className={styles.menuItem}
      onClick={() => onSelect("/admin/advanced?tab=updates")}
    >
      <RefreshCw size={16} strokeWidth={1.8} />
      <span>{t("account.checkUpdates")}</span>
    </button>
  ) : null;

  if (!collapsible) {
    return (
      <>
        {adminItems.length > 0 && (
          <div className={styles.management}>
            <div className={styles.managementLabel}>{t("nav.admin")}</div>
            {adminItems.map((item) => (
              <button
                type="button"
                key={item.key}
                className={styles.menuItem}
                onClick={() => onSelect(item.path)}
              >
                {item.icon}
                <span>{t(item.labelKey)}</span>
              </button>
            ))}
          </div>
        )}
        {updateButton}
      </>
    );
  }

  return (
    <div className={styles.management}>
      <button
        type="button"
        className={cx(styles.menuItem, styles.managementToggle)}
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <Shield size={16} strokeWidth={1.8} />
        <span className={styles.managementToggleLabel}>{t("nav.admin")}</span>
        <span className={styles.managementCount}>{totalCount}</span>
        <ChevronRight
          size={14}
          strokeWidth={1.8}
          className={cx(
            styles.managementChevron,
            expanded && styles.managementChevronOpen,
          )}
        />
      </button>
      {expanded && (
        <div id={listId} className={styles.managementList}>
          {adminItems.map((item) => (
            <button
              type="button"
              key={item.key}
              className={cx(styles.menuItem, styles.managementSubItem)}
              aria-current={
                currentPath === item.path ||
                currentPath.startsWith(item.path + "/")
                  ? "page"
                  : undefined
              }
              onClick={() => onSelect(item.path)}
            >
              {item.icon}
              <span>{t(item.labelKey)}</span>
            </button>
          ))}
          {canCheckUpdates && (
            <button
              type="button"
              className={cx(styles.menuItem, styles.managementSubItem)}
              onClick={() => onSelect("/admin/advanced?tab=updates")}
            >
              <RefreshCw size={15} strokeWidth={1.8} />
              <span>{t("account.checkUpdates")}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
