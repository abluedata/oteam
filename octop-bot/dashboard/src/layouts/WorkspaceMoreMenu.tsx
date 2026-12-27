import { useId, useRef, useState } from "react";
import { Ellipsis, Grid2X2, SlidersHorizontal, Smartphone } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { NavSection } from "./sidebarNav";
import WorkspaceMenuSurface from "./WorkspaceMenuSurface";
import styles from "./WorkspaceMoreMenu.module.less";

export function isAccountNavKey(key: string): boolean {
  return key === "models" || key.startsWith("admin-");
}

interface Props {
  sections: NavSection[];
  selectedKey: string;
  onNavigate: (path: string) => void;
  onCustomize: () => void;
  compact?: boolean;
  excludeKeys?: readonly string[];
}

export default function WorkspaceMoreMenu({
  sections,
  selectedKey,
  onNavigate,
  onCustomize,
  compact = false,
  excludeKeys = [],
}: Props) {
  const { t } = useTranslation();
  const ref = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const groups = sections
    .map((section) =>
      section.items.filter(
        (item) => !isAccountNavKey(item.key) && !excludeKeys.includes(item.key),
      ),
    )
    .filter((items) => items.length);
  return (
    <>
      <button
        type="button"
        ref={ref}
        data-workspace-more-trigger=""
        className={styles.trigger}
        data-compact={compact || undefined}
        aria-label={t("common.more")}
        title={t("common.more")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <Ellipsis size={22} strokeWidth={1.8} />
        {!compact && <span>{t("common.more")}</span>}
      </button>
      {open && ref.current && (
        <WorkspaceMenuSurface
          id={id}
          anchor={ref.current}
          label={t("common.more")}
          onClose={() => setOpen(false)}
        >
          {groups.map((items) => (
            <div className={styles.group} key={items[0].key}>
              {items.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="menuitem"
                  data-nav-key={item.key}
                  aria-current={item.key === selectedKey ? "page" : undefined}
                  onClick={() => {
                    setOpen(false);
                    onNavigate(item.path);
                  }}
                >
                  {item.icon}
                  <span>{t(item.labelKey)}</span>
                </button>
              ))}
            </div>
          ))}
          <div className={styles.group}>
            {sections.some(({ items }) =>
              items.some(({ key }) => key === "sessions"),
            ) && (
              <button
                type="button"
                role="menuitem"
                data-nav-key="workspace-apps"
                onClick={() => {
                  setOpen(false);
                  onNavigate("/sessions?apps=1");
                }}
              >
                <Grid2X2 size={15} />
                {t("workspaceApps.title")}
              </button>
            )}
            {sections.some(({ items }) =>
              items.some(({ key }) => key === "octop-bot" || key === "chat"),
            ) && (
              <button
                type="button"
                role="menuitem"
                data-nav-key="remote"
                aria-current={selectedKey === "remote" ? "page" : undefined}
                onClick={() => {
                  setOpen(false);
                  onNavigate("/remote");
                }}
              >
                <Smartphone size={15} />
                {t("remote.title")}
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onCustomize();
              }}
            >
              <SlidersHorizontal size={15} />
              {t("nav.customize")}
            </button>
          </div>
        </WorkspaceMenuSurface>
      )}
    </>
  );
}
