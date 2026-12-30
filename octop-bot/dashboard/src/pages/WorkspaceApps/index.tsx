import { useEffect, useMemo, useRef, useState } from "react";
import {
  CircleHelp,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "react-router-dom";
import type {
  AppAudience,
  AppCatalog,
  AppDraft,
  AppTemplate,
  WorkspaceApp,
  WorkspaceAppsApi,
} from "../../api/modules/workspaceApps";
import { workspaceAppsApi } from "../../api/modules/workspaceAppsClient";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useIsMobile } from "../../hooks/useIsMobile";
import { message } from "../../utils/antdMessage";
import { apiErrorMessage } from "../../utils/apiError";
import { copyText } from "../../utils/copyText";
import { navAllowed } from "../../utils/permissions";
import { AppCard, AppsEmptyState } from "./AppCard";
import { AppFeatureIcon } from "./AppFeatureIcon";
import { AppLinkStatus } from "./AppLoadError";
import { AppsPageModals, type AppsModalKind } from "./AppsPageModals";
import { AppViewer } from "./AppViewer";
import { createWorkspaceAppComposeState } from "./appComposeHandoff";
import { appPrompt } from "./templates";
import type { AppMode } from "./WorkspaceAppsHost";
import styles from "./AppsPage.module.less";

interface Selection {
  app: WorkspaceApp;
  mode: AppMode;
  key: number;
  warning?: string;
}

export function WorkspaceAppsPageView({
  api = workspaceAppsApi,
}: {
  api?: WorkspaceAppsApi;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { appId } = useParams<{ appId?: string }>();
  const user = useCurrentUser();
  const narrow = useIsMobile();

  const [catalog, setCatalog] = useState<AppCatalog>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [audience, setAudience] = useState<AppAudience>("internal");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [selection, setSelection] = useState<Selection>();
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [modal, setModal] = useState<AppsModalKind>(null);
  const [createAudience, setCreateAudience] = useState<AppAudience>("internal");
  const [createTemplate, setCreateTemplate] = useState<AppTemplate>("blank");
  const lastKey = useRef(0);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    let active = true;
    setError("");
    setChecking(true);
    api.list().then(
      (result) => {
        if (!active) return;
        setCatalog(result);
        setChecking(false);
      },
      (err) => {
        if (active) {
          setError(apiErrorMessage(err, t("workspaceApps.failed"), t));
          setChecking(false);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [api, refresh, t]);

  const linked = appId && !dirty && selection?.app.id !== appId;
  const target =
    linked && !checking && !error
      ? catalog?.apps.find(
          (item) =>
            item.id === appId &&
            (item.mine || catalog.admin || (item.version && !item.paused)),
        )
      : undefined;
  useEffect(() => {
    if (!target) return;
    setAudience(target.audience);
    setSelection({
      app: target,
      mode: target.version && !target.paused ? "open" : "draft",
      key: ++lastKey.current,
    });
  }, [target]);

  const counts = useMemo(() => {
    const apps = catalog?.apps ?? [];
    return {
      internal: apps.filter((item) => item.audience === "internal").length,
      external: apps.filter((item) => item.audience === "external").length,
    };
  }, [catalog]);

  const items = useMemo(
    () => (catalog?.apps ?? []).filter((item) => item.audience === audience),
    [catalog, audience],
  );
  const keyword = query.trim().toLowerCase();
  const matches = useMemo(
    () =>
      items.filter((item) =>
        [item.title, item.brief, item.author]
          .join(" ")
          .toLowerCase()
          .includes(keyword),
      ),
    [items, keyword],
  );

  const review = matches.filter(
    (item) => catalog?.admin && item.pending_version,
  );
  const myPins = matches.filter((item) => catalog?.pins.includes(item.id));
  const drafts = matches.filter((item) => item.mine && !item.version);
  const canCreate = Boolean(catalog?.can_create && !dirty);
  const canShareToChat = Boolean(user && navAllowed(user, "chat"));

  const discard = () => !dirty || window.confirm(t("workspaceApps.discard"));

  function openViewer(
    app: WorkspaceApp,
    mode: AppMode = "open",
    warning?: string,
  ) {
    if (!discard()) return;
    setDirty(false);
    setNotice("");
    setOpenMenuId(null);
    setSelection({ app, mode, key: ++lastKey.current, warning });
  }

  function closeViewer() {
    if (!discard()) return;
    setDirty(false);
    setSelection(undefined);
    if (appId) navigate("/apps", { replace: true });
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

  function openCreateModal(
    initialTemplate: AppTemplate = "blank",
    targetAudience: AppAudience = audience,
  ) {
    if (!canCreate) return;
    setNotice("");
    setCreateAudience(targetAudience);
    setCreateTemplate(initialTemplate);
    setModal("create");
  }

  function togglePin(item: WorkspaceApp) {
    if (!catalog) return;
    const next = catalog.pins.includes(item.id)
      ? catalog.pins.filter((id) => id !== item.id)
      : [...catalog.pins, item.id];
    void run(async () => {
      setCatalog(await api.pins(next));
    });
  }

  async function composeInSession(app: WorkspaceApp, useInChat: boolean) {
    const ready = await api.prepare(app.id);
    const draft = useInChat
      ? t("workspaceApps.chatInstruction", {
          title: ready.title,
          file: ready.file,
        })
      : appPrompt(t, ready, true);
    if (!ready.workspace_id) {
      openViewer(ready, "draft", t("workspaceApps.workspaceFailed"));
      return;
    }
    navigate("/sessions", {
      state: createWorkspaceAppComposeState(
        ready.workspace_id,
        draft,
        { id: ready.id, title: ready.title },
        !useInChat,
      ),
    });
  }

  async function createApp(draft: AppDraft, preview: boolean) {
    const created = await api.create(draft);
    setCatalog((prev) => prev && { ...prev, apps: [created, ...prev.apps] });
    setAudience(created.audience);
    setModal(null);
    if (preview) {
      openViewer(created, "draft");
      return;
    }
    if (!created.workspace_id) {
      openViewer(created, "draft", t("workspaceApps.workspaceFailed"));
      return;
    }
    navigate("/sessions", {
      state: createWorkspaceAppComposeState(
        created.workspace_id,
        appPrompt(t, created, false),
        { id: created.id, title: created.title },
        true,
      ),
    });
  }

  async function shareToChat(item: WorkspaceApp, link: string) {
    if (!(await copyText(`${item.title}\n${link}`))) {
      throw new Error(t("common.copyFailed"));
    }
    message.success(t("workspaceApps.sharedToChatCopied"));
    navigate("/chat");
  }

  function renderSection(
    label: string,
    list: WorkspaceApp[],
    sectionKey: string,
  ) {
    if (!list.length || !catalog) return null;
    return (
      <section className={styles.section} key={sectionKey}>
        <div className={styles.sectionHead}>
          <h2>{label}</h2>
          <span>{list.length}</span>
        </div>
        <div className={styles.grid}>
          {list.map((item) => {
            const shareLink =
              item.version && !item.paused
                ? api.shareUrl(item.id, item.audience)
                : "";
            const menuKey = `${sectionKey}:${item.id}`;
            return (
              <AppCard
                key={menuKey}
                item={item}
                pinned={catalog.pins.includes(item.id)}
                selected={selection?.app.id === item.id}
                admin={catalog.admin}
                busy={busy}
                editing={dirty}
                menuOpen={openMenuId === menuKey}
                shareLink={shareLink}
                onToggleMenu={() =>
                  setOpenMenuId((prev) => (prev === menuKey ? null : menuKey))
                }
                onCloseMenu={() => setOpenMenuId(null)}
                onOpen={openViewer}
                onPin={togglePin}
                onCompose={(target, useInChat) =>
                  void run(() => composeInSession(target, useInChat))
                }
                onShareToChat={
                  canShareToChat
                    ? (target, link) =>
                        void run(() => shareToChat(target, link))
                    : undefined
                }
              />
            );
          })}
        </div>
      </section>
    );
  }

  if (linked) {
    return (
      <div className={styles.page}>
        <AppLinkStatus
          inline
          error={
            checking || target
              ? ""
              : error || t("workspaceApps.linkUnavailable")
          }
          onReload={() => setRefresh((n) => n + 1)}
          onClose={closeViewer}
        />
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <div className={styles.main}>
        <header className={styles.topbar}>
          <div className={styles.heading}>
            <span className={styles.titleIcon}>
              <AppFeatureIcon size={20} strokeWidth={1.85} />
            </span>
            <div className={styles.titleText}>
              <h1>{t("workspaceApps.title")}</h1>
              <p>{t("workspaceApps.pageSubtitle")}</p>
            </div>
          </div>
          <div className={styles.topActions}>
            <button
              type="button"
              className={styles.iconBtn}
              title={t("workspaceApps.refresh")}
              aria-label={t("workspaceApps.refresh")}
              disabled={busy}
              onClick={() => setRefresh((n) => n + 1)}
            >
              <RefreshCw size={15} />
            </button>
            <button
              type="button"
              className={styles.iconBtn}
              title={t("workspaceApps.help")}
              aria-label={t("workspaceApps.help")}
              onClick={() => {
                setNotice("");
                setModal("help");
              }}
            >
              <CircleHelp size={16} />
            </button>
            {catalog && (
              <button
                type="button"
                className={styles.iconBtn}
                title={t("workspaceApps.settings")}
                aria-label={t("workspaceApps.settings")}
                onClick={() => {
                  setNotice("");
                  setModal("settings");
                }}
              >
                <SlidersHorizontal size={16} />
              </button>
            )}
            {catalog?.can_create && (
              <button
                type="button"
                className={styles.createCta}
                disabled={busy || dirty}
                onClick={() => openCreateModal("blank", audience)}
              >
                <Plus size={16} strokeWidth={2.2} />
                {t("workspaceApps.createApp")}
              </button>
            )}
          </div>
        </header>

        <div className={styles.toolbar}>
          <div
            className={styles.tabs}
            role="group"
            aria-label={t("workspaceApps.audience")}
          >
            {(["internal", "external"] as const).map((value) => (
              <button
                key={value}
                type="button"
                className={styles.tabBtn}
                aria-pressed={audience === value}
                onClick={() => {
                  setAudience(value);
                  setQuery("");
                  setOpenMenuId(null);
                }}
              >
                {t(`workspaceApps.${value}`)}
                {catalog && (
                  <span className={styles.tabCount}>{counts[value]}</span>
                )}
              </button>
            ))}
          </div>

          <div className={styles.searchWrap}>
            <Search
              size={15}
              className={styles.searchIcon}
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              placeholder={t("workspaceApps.search")}
              aria-label={t("workspaceApps.search")}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query && (
              <button
                type="button"
                className={styles.clearBtn}
                aria-label={t("workspaceApps.clearSearch")}
                onClick={() => setQuery("")}
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>

        {notice && !modal && (
          <div className={styles.error} role="alert">
            {notice}
          </div>
        )}
        {dirty && (
          <p className={styles.notice}>{t("workspaceApps.editingHint")}</p>
        )}

        <div className={styles.body}>
          {error && (
            <div className={styles.error} role="alert">
              {error}{" "}
              <button type="button" onClick={() => setRefresh((n) => n + 1)}>
                {t("workspaceApps.retry")}
              </button>
            </div>
          )}

          {!catalog && !error && (
            <p role="status" className={styles.center}>
              {t("workspaceApps.loading")}
            </p>
          )}

          {catalog && items.length > 0 && (
            <>
              {!keyword &&
                renderSection(t("workspaceApps.review"), review, "review")}
              {!keyword &&
                renderSection(t("workspaceApps.pinned"), myPins, "pinned")}
              {!keyword &&
                renderSection(t("workspaceApps.myDrafts"), drafts, "drafts")}
              {renderSection(t("workspaceApps.all"), matches, "all")}
              {!matches.length && (
                <p className={styles.center}>{t("workspaceApps.noMatches")}</p>
              )}
            </>
          )}

          {catalog && items.length === 0 && (
            <AppsEmptyState
              audience={audience}
              canCreate={catalog.can_create}
              busy={busy}
              dirty={dirty}
              onCreate={() => openCreateModal("blank", audience)}
              onChooseTemplate={(tpl) => openCreateModal(tpl, audience)}
              onOpenHelp={() => {
                setNotice("");
                setModal("help");
              }}
              onOpenSettings={() => {
                setNotice("");
                setModal("settings");
              }}
            />
          )}
        </div>
      </div>

      {selection && catalog && (
        <AppViewer
          key={selection.key}
          app={selection.app}
          initial={selection.mode}
          warning={selection.warning}
          api={api}
          catalog={catalog}
          active
          narrow={narrow}
          running={false}
          onDirty={setDirty}
          onClose={closeViewer}
          onCompose={composeInSession}
          onRefresh={async () => {
            const latest = await api.list();
            const updated = latest.apps.find(
              (item) => item.id === selection.app.id,
            );
            setCatalog(latest);
            if (updated) {
              setSelection((current) =>
                current?.key === selection.key
                  ? { ...current, app: updated }
                  : current,
              );
            }
            return updated;
          }}
          onChange={(updated) => {
            if (!updated && appId) navigate("/apps", { replace: true });
            setRefresh((n) => n + 1);
            setCatalog(
              (current) =>
                current && {
                  ...current,
                  apps: current.apps.flatMap((item) =>
                    item.id !== selection.app.id
                      ? [item]
                      : updated
                      ? [updated]
                      : [],
                  ),
                },
            );
            setSelection((current) =>
              current?.key !== selection.key
                ? current
                : updated
                ? { ...current, app: updated, warning: undefined }
                : undefined,
            );
          }}
        />
      )}

      <AppsPageModals
        modal={modal}
        narrow={narrow}
        audience={createAudience}
        template={createTemplate}
        catalog={catalog}
        busy={busy}
        notice={notice}
        onAudienceChange={setCreateAudience}
        onTemplateChange={setCreateTemplate}
        onClose={() => {
          setNotice("");
          setModal(null);
        }}
        onCreate={(draft, preview) => void run(() => createApp(draft, preview))}
        onSaveSettings={(value) =>
          void run(async () => {
            setCatalog(await api.settings(value));
            setModal(null);
          })
        }
        onResetPins={() =>
          void run(async () => {
            setCatalog(await api.pins(null));
            setModal(null);
          })
        }
      />
    </div>
  );
}

export default function WorkspaceAppsPage() {
  return <WorkspaceAppsPageView />;
}
