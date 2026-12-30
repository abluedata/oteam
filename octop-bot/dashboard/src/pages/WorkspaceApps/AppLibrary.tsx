import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Bot,
  CircleHelp,
  Ellipsis,
  Globe2,
  Info,
  MessageSquarePlus,
  Pin,
  PinOff,
  Plus,
  Search,
  Share2,
  Settings2,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  AppAudience,
  AppCatalog,
  AppDraft,
  AppTemplate,
  WorkspaceApp,
  WorkspaceAppsApi,
} from "../../api/modules/workspaceApps";
import { apiErrorMessage } from "../../utils/apiError";
import { AppFeatureIcon } from "./AppFeatureIcon";
import { AppForm, AppSettingsForm, TemplateChoices } from "./AppForms";
import type { AppMode } from "./WorkspaceAppsHost";
import styles from "./library.module.less";

interface Props {
  api: WorkspaceAppsApi;
  catalog?: AppCatalog;
  error: string;
  narrow: boolean;
  onRefresh: () => void;
  onClose: () => void;
  onUpdate: (result: AppCatalog) => void;
  onOpen: (item: WorkspaceApp, mode?: AppMode) => void;
  onShareToChat?: (title: string, url: string) => Promise<void>;
  onCompose: (item: WorkspaceApp, useInChat: boolean) => Promise<void>;
  onCreate: (draft: AppDraft, preview: boolean) => Promise<void>;
  editing: boolean;
}

type Screen = "list" | "new" | "templates" | "settings" | "help" | "more";

export function AppLibrary({
  api,
  catalog,
  error,
  narrow,
  onRefresh,
  onClose,
  onUpdate,
  onOpen,
  onShareToChat,
  onCompose,
  onCreate,
  editing,
}: Props) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [audience, setAudience] = useState<AppAudience>("internal");
  const [screen, setScreen] = useState<Screen>("list");
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState("");
  const [template, setTemplate] = useState<AppTemplate>("blank");
  const [selected, setSelected] = useState<WorkspaceApp>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const internal = audience === "internal";
  const items =
    catalog?.apps.filter((item) => item.audience === audience) ?? [];
  const keyword = query.trim().toLowerCase();
  const matches = items.filter((item) =>
    [item.title, item.brief, item.author]
      .join(" ")
      .toLowerCase()
      .includes(keyword),
  );
  const drafts = matches.filter((item) => item.mine && !item.version);
  const review = matches.filter(
    (item) => catalog?.admin && item.pending_version,
  );
  const myPins = matches.filter((item) => catalog?.pins.includes(item.id));
  const [dirty, setDirty] = useState(false);
  const canCreate = !!catalog?.can_create && !editing;
  const list = screen === "list";
  const title =
    screen === "more"
      ? selected?.title
      : t(`workspaceApps.${list ? "title" : screen}`);
  const full = screen === "new" || screen === "settings" || screen === "help";
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function go(next: Screen) {
    setNotice("");
    setScreen(next);
  }
  function back() {
    if (busy || (dirty && !window.confirm(t("workspaceApps.discard")))) return;
    if (list) onClose();
    else go("list");
  }
  function start(id: AppTemplate) {
    setTemplate(id);
    go("new");
  }
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setNotice("");
    try {
      await action();
    } catch (err) {
      setNotice(apiErrorMessage(err, t("workspaceApps.failed"), t));
    } finally {
      setBusy(false);
    }
  }
  function update(request: () => Promise<AppCatalog>) {
    void run(async () => {
      onUpdate(await request());
      go("list");
    });
  }
  function pin(item: WorkspaceApp) {
    const pins = catalog!.pins;
    update(() =>
      api.pins(
        pins.includes(item.id)
          ? pins.filter((id) => id !== item.id)
          : [...pins, item.id],
      ),
    );
  }
  function rows(label: string, apps: WorkspaceApp[]) {
    if (!apps.length) return null;
    return (
      <section className={styles.group} key={label}>
        <h3>
          {label} <span>{apps.length}</span>
        </h3>
        {apps.map((item) => {
          const pinned = catalog!.pins.includes(item.id);
          const pinLabel = t(
            pinned ? "workspaceApps.unpin" : "workspaceApps.pin",
          );
          const state = item.pending_version
            ? "pending"
            : item.paused
            ? "paused"
            : !item.version
            ? "draft"
            : "";
          return (
            <div key={item.id} className={styles.row}>
              <button
                type="button"
                className={styles.launch}
                title={item.title}
                onClick={() => onOpen(item)}
              >
                <span className={styles.icon}>{Array.from(item.title)[0]}</span>
                <span className={styles.summary}>
                  <strong>{item.title}</strong>
                  <small>
                    {[item.author, item.brief?.trim()]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                </span>
                {state && (
                  <span className={styles.badge}>
                    {t(`workspaceApps.${state}`)}
                  </span>
                )}
              </button>
              <button
                type="button"
                className={styles.pin}
                data-pinned={pinned || undefined}
                title={pinLabel}
                aria-label={pinLabel}
                disabled={busy}
                onClick={() => pin(item)}
              >
                {pinned ? <PinOff size={14} /> : <Pin size={14} />}
              </button>
              <button
                type="button"
                className={styles.iconBtn}
                aria-label={t("workspaceApps.options", { title: item.title })}
                onClick={() => {
                  setSelected(item);
                  go("more");
                }}
              >
                <Ellipsis size={16} />
              </button>
            </div>
          );
        })}
      </section>
    );
  }
  function more(item: WorkspaceApp) {
    const pinned = catalog!.pins.includes(item.id);
    const manage = item.mine || catalog!.admin;
    const link =
      item.version && !item.paused ? api.shareUrl(item.id, item.audience) : "";
    return (
      <div className={styles.menu}>
        <button onClick={() => onOpen(item)}>
          <ArrowUpRight />
          {t("workspaceApps.open")}
        </button>
        {item.mine && (
          <button
            disabled={busy || editing}
            onClick={() => run(() => onCompose(item, true))}
          >
            <MessageSquarePlus />
            {t("workspaceApps.chat")}
          </button>
        )}
        <button onClick={() => onOpen(item, "about")}>
          <Info />
          {t("workspaceApps.about")}
        </button>
        {item.mine && (
          <button
            disabled={busy || editing}
            onClick={() => run(() => onCompose(item, false))}
          >
            <Bot />
            {t("workspaceApps.edit")}
          </button>
        )}
        {item.mine && !item.pending_version && (
          <button onClick={() => onOpen(item, "submit")}>
            <Upload />
            {t("workspaceApps.submit")}
          </button>
        )}
        {manage && (
          <button onClick={() => onOpen(item, "manage")}>
            <Settings2 />
            {t("workspaceApps.manage")}
          </button>
        )}
        <button disabled={busy} onClick={() => pin(item)}>
          {pinned ? <PinOff /> : <Pin />}
          {t(pinned ? "workspaceApps.unpin" : "workspaceApps.pin")}
        </button>
        {onShareToChat && link && (
          <button
            disabled={busy || editing}
            onClick={() => run(() => onShareToChat(item.title, link))}
          >
            <Share2 />
            {t("workspaceApps.shareToChat")}
          </button>
        )}
        {manage && (
          <button
            className={styles.danger}
            onClick={() => onOpen(item, "remove")}
          >
            <Trash2 />
            {t("workspaceApps.remove")}
          </button>
        )}
      </div>
    );
  }

  const settings = (
    <button
      className={styles.iconBtn}
      type="button"
      title={t("workspaceApps.settings")}
      aria-label={t("workspaceApps.settings")}
      onClick={() => go("settings")}
    >
      <SlidersHorizontal size={16} />
    </button>
  );
  const help = (
    <button
      className={styles.iconBtn}
      type="button"
      title={t("workspaceApps.help")}
      aria-label={t("workspaceApps.help")}
      onClick={() => go("help")}
    >
      <CircleHelp size={16} />
    </button>
  );
  const createButton = canCreate && (
    <button
      type="button"
      className={styles.primary}
      onClick={() =>
        internal && !items.length ? start("blank") : go("templates")
      }
    >
      <Plus size={15} />
      {t("workspaceApps.new")}
    </button>
  );
  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      data-centered={full || undefined}
      data-narrow={narrow || undefined}
      aria-label={title}
      aria-busy={busy}
      onCancel={(e) => {
        e.preventDefault();
        back();
      }}
      onClick={(e) => {
        if (e.target === dialog.current) back();
      }}
    >
      <div className={styles.content}>
        <header className={styles.header}>
          {list ? (
            <>
              {(["internal", "external"] as const).map((value) => (
                <button
                  type="button"
                  className={styles.tab}
                  key={value}
                  aria-pressed={audience === value}
                  onClick={() => {
                    setAudience(value);
                    setQuery("");
                    setSearch(false);
                  }}
                >
                  {t(`workspaceApps.${value}`)}
                </button>
              ))}
              <span className={styles.spacer} />
              {items.length > 0 && (
                <>
                  <button
                    type="button"
                    className={styles.iconBtn}
                    aria-label={t("workspaceApps.search")}
                    onClick={() => {
                      setSearch(!search);
                      setQuery("");
                    }}
                  >
                    <Search size={16} />
                  </button>
                  {help}
                </>
              )}
              {catalog && settings}
            </>
          ) : (
            <>
              {!full && (
                <button
                  type="button"
                  className={styles.iconBtn}
                  disabled={busy}
                  aria-label={t("workspaceApps.back")}
                  onClick={back}
                >
                  <ArrowLeft size={16} />
                </button>
              )}
              <h2>{title}</h2>
            </>
          )}
          {(narrow || !list) && (
            <button
              className={styles.iconBtn}
              disabled={busy}
              type="button"
              aria-label={t("workspaceApps.close")}
              onClick={back}
            >
              <X size={17} />
            </button>
          )}
        </header>
        {notice && (
          <div className={styles.error} role="alert">
            {notice}
          </div>
        )}
        {list && error && (
          <div className={styles.error} role="alert">
            {error}{" "}
            <button type="button" onClick={onRefresh}>
              {t("workspaceApps.retry")}
            </button>
          </div>
        )}
        {list && !catalog && !error && (
          <p role="status" className={styles.center}>
            {t("workspaceApps.loading")}
          </p>
        )}
        {list && catalog && (
          <>
            {editing && (
              <p className={styles.notice}>{t("workspaceApps.editingHint")}</p>
            )}
            {search && (
              <input
                type="search"
                className={styles.search}
                autoFocus
                value={query}
                placeholder={t("workspaceApps.search")}
                aria-label={t("workspaceApps.search")}
                onChange={(e) => setQuery(e.target.value)}
              />
            )}
            {items.length ? (
              <>
                <div className={styles.scroll}>
                  {!keyword &&
                    narrow &&
                    rows(t("workspaceApps.pinned"), myPins)}
                  {!keyword && rows(t("workspaceApps.review"), review)}
                  {!keyword && rows(t("workspaceApps.myDrafts"), drafts)}
                  {rows(t("workspaceApps.all"), matches)}
                  {!matches.length && (
                    <p className={styles.center}>
                      {t("workspaceApps.noMatches")}
                    </p>
                  )}
                </div>
                {canCreate && (
                  <div className={styles.actions}>{createButton}</div>
                )}
              </>
            ) : (
              <div className={styles.empty}>
                <div className={styles.emptyIcon}>
                  {internal ? (
                    <AppFeatureIcon size={21} />
                  ) : (
                    <Globe2 size={22} />
                  )}
                </div>
                <h2>
                  {t(
                    internal
                      ? "workspaceApps.empty"
                      : "workspaceApps.externalEmpty",
                  )}
                </h2>
                {canCreate && (
                  <>
                    {internal && (
                      <>
                        <p>{t("workspaceApps.quickStart")}</p>
                        <TemplateChoices audience={audience} onChoose={start} />
                      </>
                    )}
                    {createButton}
                  </>
                )}
                {!catalog.can_create && <p>{t("workspaceApps.limited")}</p>}
                <div className={styles.links}>
                  {!internal && canCreate && (
                    <button type="button" onClick={() => start("blank")}>
                      {t("workspaceApps.configure")}
                    </button>
                  )}
                  <button type="button" onClick={() => go("help")}>
                    {t("workspaceApps.help")}
                  </button>
                  <button type="button" onClick={() => go("settings")}>
                    {t("workspaceApps.settings")}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
        {screen === "templates" && (
          <div className={styles.form}>
            <p>
              {t(
                internal
                  ? "workspaceApps.quickStart"
                  : "workspaceApps.externalHint",
              )}
            </p>
            <TemplateChoices audience={audience} onChoose={start} />
            <button
              type="button"
              className={styles.secondary}
              onClick={() => start("blank")}
            >
              <Plus size={15} />
              {t("workspaceApps.blank")}
            </button>
          </div>
        )}
        {screen === "new" && (
          <AppForm
            initial={template}
            audience={audience}
            busy={busy}
            onCancel={back}
            onDirty={setDirty}
            onCreate={(draft, preview) => run(() => onCreate(draft, preview))}
          />
        )}
        {screen === "settings" && catalog && (
          <AppSettingsForm
            catalog={catalog}
            busy={busy}
            onSave={(value) => update(() => api.settings(value))}
            onReset={() => update(() => api.pins(null))}
          />
        )}
        {screen === "help" && (
          <div className={styles.form}>
            {["start", "use", "publish", "privacy"].map((id) => (
              <section key={id}>
                <strong>{t(`workspaceApps.helpText.${id}Title`)}</strong>
                <p>{t(`workspaceApps.helpText.${id}`)}</p>
              </section>
            ))}
          </div>
        )}
        {screen === "more" && selected && more(selected)}
      </div>
    </dialog>
  );
}
