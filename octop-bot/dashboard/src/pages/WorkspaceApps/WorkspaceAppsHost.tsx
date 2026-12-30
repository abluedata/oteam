import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  AppCatalog,
  AppDraft,
  AppReference,
  WorkspaceApp,
  WorkspaceAppsApi,
} from "../../api/modules/workspaceApps";
import { apiErrorMessage } from "../../utils/apiError";
import { AppFeatureIcon } from "./AppFeatureIcon";
import { AppLibrary } from "./AppLibrary";
import { AppLinkStatus } from "./AppLoadError";
import { AppViewer } from "./AppViewer";
import { appPrompt } from "./templates";
import styles from "./library.module.less";

export type AppMode =
  | "open"
  | "draft"
  | "manage"
  | "about"
  | "submit"
  | "remove";
interface Selection {
  app: WorkspaceApp;
  mode: AppMode;
  key: number;
  warning?: string;
}

interface Props {
  api: WorkspaceAppsApi;
  visible: boolean;
  narrow: boolean;
  inlineTrigger?: boolean;
  requestedId?: string;
  draftPreviewRequest?: { id: string; key: number };
  activeAppId?: string;
  open: boolean;
  setOpen: (value: boolean) => void;
  runningWorkspace?: string;
  onShareToChat?: (title: string, url: string) => Promise<void>;
  onCompose: (
    workspaceId: string,
    draft: string,
    app: AppReference,
  ) => Promise<void>;
}

export function WorkspaceAppsHost({
  api,
  visible,
  narrow,
  inlineTrigger,
  requestedId,
  draftPreviewRequest,
  activeAppId,
  open,
  setOpen,
  runningWorkspace,
  onShareToChat,
  onCompose,
}: Props) {
  const { t } = useTranslation();
  const [catalog, setCatalog] = useState<AppCatalog>();
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [selection, setSelection] = useState<Selection>();
  const [dirty, setDirty] = useState(false);
  const lastKey = useRef(0);
  const lastDraftPreviewKey = useRef(0);
  const previousApp = useRef(activeAppId);
  // Keep the member URL copyable and reloadable until the viewer closes.
  const viewingLink = requestedId && requestedId === selection?.app.id;
  const shown = visible && open && !viewingLink;

  useEffect(() => {
    if (!visible || (!shown && narrow)) return;
    let current = true;
    setError("");
    setChecking(true);
    api.list().then(
      (result) => {
        if (!current) return;
        setCatalog(result);
        setChecking(false);
      },
      (err) => {
        if (!current) return;
        setError(apiErrorMessage(err, t("workspaceApps.failed"), t));
        setChecking(false);
      },
    );
    return () => {
      current = false;
    };
  }, [api, visible, shown, narrow, refresh, t]);

  const linked = shown && requestedId && !dirty;
  const released =
    linked && !checking && !error
      ? catalog?.apps.find(
          (app) => app.id === requestedId && app.version && !app.paused,
        )
      : undefined;
  useEffect(() => {
    if (!released) return;
    setSelection({ app: released, mode: "open", key: ++lastKey.current });
  }, [released]);

  useEffect(() => {
    if (
      !visible ||
      narrow ||
      dirty ||
      !draftPreviewRequest ||
      draftPreviewRequest.key === lastDraftPreviewKey.current
    )
      return;
    let current = true;
    api.list().then(
      (result) => {
        if (!current) return;
        setCatalog(result);
        lastDraftPreviewKey.current = draftPreviewRequest.key;
        const item = result.apps.find(
          (candidate) =>
            candidate.id === draftPreviewRequest.id && candidate.mine,
        );
        if (item) {
          setSelection({ app: item, mode: "draft", key: ++lastKey.current });
          setOpen(false);
        }
      },
      () => {
        /* keep draft session tab open even if preview refresh fails */
      },
    );
    return () => {
      current = false;
    };
  }, [api, visible, narrow, draftPreviewRequest, dirty, setOpen]);

  useEffect(() => {
    if (previousApp.current === activeAppId) return;
    previousApp.current = activeAppId;
    if (
      !activeAppId ||
      !selection ||
      selection.app.id === activeAppId ||
      !visible ||
      narrow ||
      shown ||
      dirty
    )
      return;
    const app = catalog?.apps.find(
      (item) => item.id === activeAppId && item.mine,
    );
    if (app) setSelection({ app, mode: "draft", key: ++lastKey.current });
  }, [activeAppId, catalog, selection, visible, narrow, shown, dirty]);

  const discard = () => !dirty || window.confirm(t("workspaceApps.discard"));
  function view(app: WorkspaceApp, mode: AppMode = "open", warning?: string) {
    if (!discard()) return;
    setDirty(false);
    setSelection({ app, mode, key: ++lastKey.current, warning });
    setOpen(false);
  }
  function close() {
    if (!discard()) return;
    setDirty(false);
    if (viewingLink) setOpen(false);
    setSelection(undefined);
  }
  async function compose(app: WorkspaceApp, useInChat: boolean) {
    const ready = await api.prepare(app.id);
    const draft = useInChat
      ? t("workspaceApps.chatInstruction", {
          title: ready.title,
          file: ready.file,
        })
      : appPrompt(t, ready, true);
    await onCompose(ready.workspace_id!, draft, {
      id: ready.id,
      title: ready.title,
    });
    if (narrow) {
      setOpen(false);
      setSelection(undefined);
    } else view(ready, "draft");
  }
  async function create(draft: AppDraft, preview: boolean) {
    const created = await api.create(draft);
    setCatalog((prev) => prev && { ...prev, apps: [created, ...prev.apps] });
    if (preview) {
      view(created, "draft");
      return;
    }
    try {
      await onCompose(created.workspace_id!, appPrompt(t, created, false), {
        id: created.id,
        title: created.title,
      });
      if (narrow) {
        setOpen(false);
        setSelection(undefined);
      } else view(created, "draft");
    } catch (err) {
      view(
        created,
        "draft",
        apiErrorMessage(err, t("workspaceApps.workspaceFailed"), t),
      );
    }
  }
  const pins =
    catalog?.pins
      .map((id) => catalog.apps.find((app) => app.id === id))
      .filter((item): item is WorkspaceApp => !!item) ?? [];
  const trigger = (
    <button
      type="button"
      className={styles.trigger}
      data-active={shown || undefined}
      aria-haspopup="dialog"
      aria-expanded={shown}
      aria-label={t("workspaceApps.title")}
      title={t("workspaceApps.title")}
      onClick={() => setOpen(!open)}
    >
      <AppFeatureIcon size={18} strokeWidth={1.8} />
    </button>
  );
  return (
    <>
      {selection && (
        <AppViewer
          key={selection.key}
          app={selection.app}
          initial={selection.mode}
          warning={selection.warning}
          api={api}
          catalog={catalog!}
          active={visible}
          narrow={narrow}
          running={
            runningWorkspace === selection.app.workspace_id &&
            (!activeAppId || activeAppId === selection.app.id)
          }
          onDirty={setDirty}
          onClose={close}
          onCompose={compose}
          onRefresh={async () => {
            const latest = await api.list();
            const app = latest.apps.find(
              (item) => item.id === selection.app.id,
            );
            setCatalog(latest);
            if (app)
              setSelection((current) =>
                current?.key === selection.key ? { ...current, app } : current,
              );
            return app;
          }}
          onChange={(app) => {
            if (!app && viewingLink) setOpen(false);
            setRefresh((n) => n + 1);
            setCatalog(
              (current) =>
                current && {
                  ...current,
                  apps: current.apps.flatMap((item) =>
                    item.id !== selection.app.id ? [item] : app ? [app] : [],
                  ),
                },
            );
            setSelection((current) =>
              current?.key !== selection.key
                ? current
                : app
                ? { ...current, app, warning: undefined }
                : undefined,
            );
          }}
        />
      )}
      {!narrow ? (
        <aside aria-label={t("workspaceApps.title")} className={styles.rail}>
          {trigger}
          {pins.map((app) => (
            <button
              type="button"
              key={app.id}
              title={app.title}
              aria-label={app.title}
              data-active={selection?.app.id === app.id || undefined}
              className={styles.pinned}
              onClick={() => view(app)}
            >
              {Array.from(app.title)[0]}
            </button>
          ))}
        </aside>
      ) : (
        inlineTrigger && trigger
      )}
      {linked && !released && (
        <AppLinkStatus
          error={checking ? "" : error || t("workspaceApps.linkUnavailable")}
          onReload={() => setRefresh((n) => n + 1)}
          onClose={() => setOpen(false)}
        />
      )}
      {shown && !linked && (
        <AppLibrary
          api={api}
          catalog={catalog}
          error={error}
          narrow={narrow}
          onRefresh={() => setRefresh((n) => n + 1)}
          onClose={() => setOpen(false)}
          onUpdate={setCatalog}
          onOpen={view}
          onShareToChat={onShareToChat}
          onCompose={compose}
          onCreate={create}
          editing={dirty}
        />
      )}
    </>
  );
}
