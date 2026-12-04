import type { TFunction } from "i18next";
import { Tooltip } from "antd";
import { motion } from "motion/react";
import cx from "classnames";
import { prefetchRoute } from "../routes/prefetch";
import type { NavItem } from "./sidebarNav";
import styles from "./Sidebar.module.less";

const COLLAPSED_PILL_TRANSITION = {
  type: "spring",
  stiffness: 460,
  damping: 35,
  mass: 0.8,
} as const;

function collapsedIconPopClass(key: string): string {
  if (key === "chat") return styles.navIconPopChat;
  if (key === "octop-bot-myai") return styles.navIconPopSparkle;
  return styles.navIconPopDefault;
}

export default function SidebarCollapsedIconNav({
  items,
  selectedKey,
  animSeq = 0,
  onNavigate,
  onReclickActive,
  role,
  hasUpdate,
  t,
}: {
  items: NavItem[];
  selectedKey: string;
  animSeq?: number;
  onNavigate: (path: string) => void;
  onReclickActive?: () => void;
  role: string | null;
  hasUpdate: boolean;
  t: TFunction<"translation", undefined>;
}) {
  return (
    <div className={styles.collapsedNav}>
      {items.map((item) => {
        const active = selectedKey === item.key;
        const showUpdateBadge =
          item.key === "admin-advanced" && role === "admin" && hasUpdate;
        return (
          <Tooltip
            key={item.key}
            title={`${t(item.labelKey)}${
              showUpdateBadge
                ? ` (${t("nav.newVersionBadge", "有新版本")})`
                : item.badge
                ? ` (${item.badge})`
                : ""
            }`}
            placement="right"
            mouseEnterDelay={0.2}
          >
            <button
              type="button"
              data-nav-key={item.key}
              className={
                active
                  ? `${styles.collapsedNavBtn} ${styles.collapsedNavBtnActive}`
                  : styles.collapsedNavBtn
              }
              onClick={() => {
                if (active) {
                  onReclickActive?.();
                }
                onNavigate(item.path);
              }}
              onMouseEnter={() => prefetchRoute(item.path)}
              aria-label={t(item.labelKey)}
              aria-current={active ? "page" : undefined}
            >
              {active ? (
                <motion.span
                  layoutId="sidebar-collapsed-active-pill"
                  className={styles.collapsedNavActivePill}
                  initial={false}
                  transition={COLLAPSED_PILL_TRANSITION}
                  aria-hidden
                >
                  {animSeq > 0 ? (
                    <span
                      key={`sheen-${animSeq}`}
                      className={styles.navActiveSheen}
                    />
                  ) : null}
                </motion.span>
              ) : null}
              <span
                key={active ? `icon-${animSeq}` : "icon-idle"}
                className={cx(
                  styles.collapsedNavIcon,
                  active && styles.navItemIconActive,
                  active && animSeq > 0 && collapsedIconPopClass(item.key),
                )}
              >
                {item.icon}
              </span>
              {showUpdateBadge ? (
                <span
                  className={cx(
                    styles.navUpdateBadge,
                    styles.navUpdateBadgeCollapsed,
                  )}
                >
                  {t("nav.newVersionBadgeShort", "新")}
                </span>
              ) : null}
              {item.badge && (
                <span
                  className={`nav-badge-new nav-badge-new--collapsed ${styles.collapsedNavBadge}`}
                >
                  {item.badge.charAt(0).toUpperCase()}
                </span>
              )}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
