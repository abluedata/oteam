import { useEffect, useRef } from "react";
import {
  ArrowUpRight,
  Bot,
  Ellipsis,
  Globe2,
  Info,
  MessageSquarePlus,
  Pin,
  PinOff,
  Plus,
  Settings2,
  Share2,
  Trash2,
  Upload,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  AppAudience,
  AppTemplate,
  WorkspaceApp,
} from "../../api/modules/workspaceApps";
import { AppFeatureIcon } from "./AppFeatureIcon";
import { TemplateChoices } from "./AppForms";
import type { AppMode } from "./WorkspaceAppsHost";
import styles from "./AppsPage.module.less";

interface Props {
  item: WorkspaceApp;
  pinned: boolean;
  selected: boolean;
  admin: boolean;
  busy: boolean;
  editing: boolean;
  menuOpen: boolean;
  shareLink: string;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  onOpen: (item: WorkspaceApp, mode?: AppMode) => void;
  onPin: (item: WorkspaceApp) => void;
  onCompose: (item: WorkspaceApp, useInChat: boolean) => void;
  onShareToChat?: (item: WorkspaceApp, link: string) => void;
}

export function AppCard({
  item,
  pinned,
  selected,
  admin,
  busy,
  editing,
  menuOpen,
  shareLink,
  onToggleMenu,
  onCloseMenu,
  onOpen,
  onPin,
  onCompose,
  onShareToChat,
}: Props) {
  const { t } = useTranslation();
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) onCloseMenu();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCloseMenu();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen, onCloseMenu]);

  const manage = item.mine || admin;
  const pinLabel = t(pinned ? "workspaceApps.unpin" : "workspaceApps.pin");
  const statusKind = item.pending_version
    ? "pending"
    : item.paused
    ? "paused"
    : item.version
    ? "live"
    : "draft";
  const statusText = item.pending_version
    ? t("workspaceApps.pending")
    : item.paused
    ? t("workspaceApps.paused")
    : item.version
    ? t("workspaceApps.live", { version: item.version })
    : t("workspaceApps.draft");

  return (
    <article
      className={styles.card}
      data-selected={selected || undefined}
      data-app-id={item.id}
    >
      <div className={styles.cardTop}>
        <button
          type="button"
          className={styles.cardLaunch}
          title={item.title}
          onClick={() => onOpen(item)}
        >
          <span className={styles.cardIcon}>
            {Array.from(item.title)[0] ?? "A"}
          </span>
          <span className={styles.cardMeta}>
            <strong>{item.title}</strong>
            <span className={styles.cardSub}>
              {item.author && <span>{item.author}</span>}
              <span className={styles.statusBadge} data-state={statusKind}>
                {statusText}
              </span>
            </span>
          </span>
        </button>
        <button
          type="button"
          className={styles.pinBtn}
          data-pinned={pinned || undefined}
          title={pinLabel}
          aria-label={pinLabel}
          disabled={busy}
          onClick={() => onPin(item)}
        >
          {pinned ? <PinOff size={15} /> : <Pin size={15} />}
        </button>
      </div>

      <p className={styles.cardBrief}>
        {item.brief?.trim() || t(`workspaceApps.${item.audience}`)}
      </p>

      <div className={styles.cardFooter}>
        <div className={styles.cardPrimaryActions}>
          <button
            type="button"
            className={styles.cardActionBtn}
            onClick={() => onOpen(item)}
          >
            <ArrowUpRight size={13} />
            {t("workspaceApps.open")}
          </button>
          {item.mine && (
            <button
              type="button"
              className={styles.cardActionBtn}
              disabled={busy || editing}
              onClick={() => onCompose(item, false)}
            >
              <Bot size={13} />
              {t("workspaceApps.edit")}
            </button>
          )}
        </div>

        <div className={styles.cardMenuWrap} ref={menuRef}>
          <button
            type="button"
            className={styles.iconBtn}
            aria-label={t("workspaceApps.options", { title: item.title })}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={onToggleMenu}
          >
            <Ellipsis size={16} />
          </button>
          {menuOpen && (
            <div className={styles.cardMenu} role="menu">
              {item.mine && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={busy || editing}
                  onClick={() => {
                    onCloseMenu();
                    onCompose(item, true);
                  }}
                >
                  <MessageSquarePlus size={14} />
                  {t("workspaceApps.chat")}
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onCloseMenu();
                  onOpen(item, "about");
                }}
              >
                <Info size={14} />
                {t("workspaceApps.about")}
              </button>
              {item.mine && !item.pending_version && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onCloseMenu();
                    onOpen(item, "submit");
                  }}
                >
                  <Upload size={14} />
                  {t("workspaceApps.submit")}
                </button>
              )}
              {manage && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onCloseMenu();
                    onOpen(item, "manage");
                  }}
                >
                  <Settings2 size={14} />
                  {t("workspaceApps.manage")}
                </button>
              )}
              {onShareToChat && shareLink && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={busy || editing}
                  onClick={() => {
                    onCloseMenu();
                    onShareToChat(item, shareLink);
                  }}
                >
                  <Share2 size={14} />
                  {t("workspaceApps.shareToChat")}
                </button>
              )}
              {manage && (
                <button
                  type="button"
                  role="menuitem"
                  className={styles.danger}
                  onClick={() => {
                    onCloseMenu();
                    onOpen(item, "remove");
                  }}
                >
                  <Trash2 size={14} />
                  {t("workspaceApps.remove")}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

export function AppsEmptyState({
  audience,
  canCreate,
  busy,
  dirty,
  onCreate,
  onChooseTemplate,
  onOpenHelp,
  onOpenSettings,
}: {
  audience: AppAudience;
  canCreate: boolean;
  busy: boolean;
  dirty: boolean;
  onCreate: () => void;
  onChooseTemplate: (tpl: AppTemplate) => void;
  onOpenHelp: () => void;
  onOpenSettings: () => void;
}) {
  const { t } = useTranslation();
  const internal = audience === "internal";
  return (
    <div className={styles.emptyState}>
      <div className={styles.emptyHeroIcon}>
        {internal ? (
          <AppFeatureIcon size={28} strokeWidth={1.75} />
        ) : (
          <Globe2 size={28} strokeWidth={1.75} />
        )}
      </div>
      <h2>
        {t(internal ? "workspaceApps.empty" : "workspaceApps.externalEmpty")}
      </h2>
      {canCreate ? (
        <>
          <p>{t("workspaceApps.quickStart")}</p>
          <button
            type="button"
            className={styles.createCta}
            disabled={busy || dirty}
            onClick={onCreate}
          >
            <Plus size={16} strokeWidth={2.2} />
            {t("workspaceApps.createApp")}
          </button>
          <div className={styles.emptyTemplates}>
            <TemplateChoices audience={audience} onChoose={onChooseTemplate} />
          </div>
        </>
      ) : (
        <p>{t("workspaceApps.limited")}</p>
      )}
      <div className={styles.emptyFooterLinks}>
        <button type="button" onClick={onOpenHelp}>
          {t("workspaceApps.help")}
        </button>
        <button type="button" onClick={onOpenSettings}>
          {t("workspaceApps.settings")}
        </button>
      </div>
    </div>
  );
}
