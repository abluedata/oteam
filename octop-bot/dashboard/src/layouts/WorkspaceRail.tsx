import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { prefetchRoute } from "../routes/prefetch";
import { publicUrl } from "../utils/publicUrl";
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
  const places = (sections.find((section) => !section.id)?.items ?? []).filter(
    (item) => !isAccountNavKey(item.key),
  );
  const foldLabel = collapsed
    ? t("layout.expandNav", "展开导航栏")
    : t("layout.collapseNav", "收起导航栏");

  return (
    <nav
      className={styles.rail}
      aria-label={t("nav.mainNavigation")}
      data-oteam-navigation=""
      data-collapsed={collapsed}
      data-mac-chrome={macChrome}
    >
      <button
        type="button"
        className={styles.brand}
        title={foldLabel}
        aria-label={foldLabel}
        aria-expanded={!collapsed}
        onClick={onFold}
      >
        <img src={publicUrl("logo_mark.svg")} alt="Oteam" />
      </button>
      <div className={styles.places}>
        {places.map((item) => (
          <button
            type="button"
            key={item.key}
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
        ))}
        <WorkspaceMoreMenu
          sections={sections}
          selectedKey={selectedKey}
          compact={collapsed}
          excludeKeys={places.map((item) => item.key)}
          onNavigate={onNavigate}
          onCustomize={onCustomize}
        />
      </div>
      <div className={styles.account}>{account}</div>
    </nav>
  );
}
