import { Fragment, type ReactNode } from "react";
import { Moon, Sun } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useTheme } from "../context/ThemeContext";
import { prefetchRoute } from "../routes/prefetch";
import { publicUrl } from "../utils/publicUrl";
import {
  isMacPlatform,
  railShortcutAria,
  railShortcutLabel,
} from "../utils/railShortcuts";
import type { NavSection } from "./sidebarNav";
import WorkspaceMoreMenu, { isAccountNavKey } from "./WorkspaceMoreMenu";
import styles from "./WorkspaceRail.module.less";

interface Props {
  sections: NavSection[];
  selectedKey: string;
  collapsed: boolean;
  macChrome: boolean;
  onFold: () => void;
  onNavigate: (path: string) => void;
  onCustomize: () => void;
  account: ReactNode;
}

export default function WorkspaceRail({
  sections,
  selectedKey,
  collapsed,
  macChrome,
  onFold,
  onNavigate,
  onCustomize,
  account,
}: Props) {
  const { t } = useTranslation();
  const { isDark, toggle } = useTheme();
  const places = (sections.find((section) => !section.id)?.items ?? []).filter(
    (item) => !isAccountNavKey(item.key),
  );
  const foldLabel = collapsed
    ? t("layout.expandNav", "展开导航栏")
    : t("layout.collapseNav", "收起导航栏");
  const foldHint = `${foldLabel} (${railShortcutLabel(
    "toggle-nav",
    isMacPlatform(),
  )})`;
  const themeLabel = isDark
    ? t("theme.switchToLight", "切换浅色模式")
    : t("theme.switchToDark", "切换深色模式");

  return (
    <nav
      className={styles.rail}
      aria-label={t("nav.mainNavigation")}
      data-oteam-navigation=""
      data-collapsed={collapsed}
      data-mac-chrome={macChrome}
    >
      <div className={styles.mast}>
        <button
          type="button"
          className={styles.brand}
          title={foldHint}
          aria-label={foldLabel}
          aria-expanded={!collapsed}
          aria-keyshortcuts={railShortcutAria("toggle-nav")}
          onClick={onFold}
        >
          <img
            src={publicUrl("logo_mark.svg")}
            alt="Oteam"
            className={styles.mark}
          />
        </button>
      </div>
      <div className={styles.places}>
        {places.map((item, index) => (
          <Fragment key={item.key}>
            {index === 4 && (
              <span className={styles.railLine} aria-hidden="true" />
            )}
            <button
              type="button"
              data-nav-key={item.key}
              data-tour-target={
                item.key === "chat"
                  ? "nav-chat"
                  : item.key === "team-tasks"
                  ? "nav-tasks"
                  : item.key === "octop-bot-exp"
                  ? "nav-exp"
                  : undefined
              }
              className={styles.place}
              aria-label={t(item.labelKey)}
              aria-current={selectedKey === item.key ? "page" : undefined}
              title={t(item.labelKey)}
              onPointerEnter={() => prefetchRoute(item.path)}
              onFocus={() => prefetchRoute(item.path)}
              onClick={() => onNavigate(item.path)}
            >
              {item.icon}
              {!collapsed && <span>{t(item.labelKey)}</span>}
            </button>
          </Fragment>
        ))}
        {places.length > 0 && places.length <= 4 && (
          <span className={styles.railLine} aria-hidden="true" />
        )}
        <WorkspaceMoreMenu
          sections={sections}
          selectedKey={selectedKey}
          compact={collapsed}
          excludeKeys={places.map((item) => item.key)}
          onNavigate={onNavigate}
          onCustomize={onCustomize}
        />
      </div>
      <div className={styles.footer}>
        <button
          type="button"
          className={styles.tool}
          title={themeLabel}
          aria-label={themeLabel}
          onClick={toggle}
        >
          {isDark ? (
            <Sun size={18} strokeWidth={1.8} aria-hidden />
          ) : (
            <Moon size={18} strokeWidth={1.8} aria-hidden />
          )}
        </button>
        <div className={styles.account}>{account}</div>
      </div>
    </nav>
  );
}
