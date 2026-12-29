import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  Bot,
  Code2,
  Info,
  PanelsTopLeft,
  Maximize2,
  Minimize2,
  RefreshCw,
  Share2,
  Settings2,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  AppAction,
  AppCatalog,
  AppPage,
  WorkspaceApp,
  WorkspaceAppsApi,
} from "../../api/modules/workspaceApps";
import { apiErrorMessage } from "../../utils/apiError";
import { useHorizontalResize } from "../../hooks/useHorizontalResize";
import { AppQuestion, useAppQuestion } from "./AppQuestion";
import { AppFrame } from "./AppFrame";
import { AppManagement, type AppTool } from "./AppManagement";
import type { AppMode } from "./WorkspaceAppsHost";
import styles from "./viewer.module.less";

const BusinessBoard = lazy(() => import("./BusinessBoard"));
const BoardEditor = lazy(() => import("./BoardEditor"));

interface Props {
  app: WorkspaceApp;
  initial: AppMode;
  warning?: string;
  api: WorkspaceAppsApi;
  catalog: AppCatalog;
  narrow: boolean;
  active: boolean;
  running: boolean;
  onClose: () => void;
  onDirty: (dirty: boolean) => void;
  onCompose: (app: WorkspaceApp, useInChat: boolean) => Promise<void>;
  onChange: (app?: WorkspaceApp) => void;
  onRefresh: () => Promise<WorkspaceApp | undefined>;
}

function startVersion(app: WorkspaceApp, mode: AppMode) {
  if (mode === "draft" || mode === "submit") return 0;
  if (!app.mine && app.pending_version && (!app.version || mode === "manage"))
    return app.pending_version;
  return !app.version || app.paused ? 0 : undefined;
}

export function AppViewer({
  app,
  initial,
  warning,
  api,
  catalog,
  narrow,
  active,
  running,
  onClose,
  onDirty,
  onCompose,
  onChange,
  onRefresh,
}: Props) {
  const { t } = useTranslation();
  const { size, onResizeStart } = useHorizontalResize({
    min: 340,
    max: 1080,
    defaultSize: 520,
    side: "right",
  });
  const [expanded, setExpanded] = useState(false);
  const [page, setPage] = useState<AppPage>();
  const [target, setTarget] = useState(() => startVersion(app, initial));
  const [refresh, setRefresh] = useState(0);
  const [failed, setFailed] = useState<unknown>();
  const [tool, setTool] = useState<AppTool | undefined>(
    initial === "open" || initial === "draft" ? undefined : initial,
  );
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(warning ?? "");
  const lastRunning = useRef(running);
  const { ask, question, done } = useAppQuestion();
  const editing = tool === "source" || tool === "design";
  const dirty = editing && source !== page?.html;
  const manage = app.mine || catalog.admin;
  const canEdit = app.mine && target === 0;
  const personal =
    app.audience === "internal" && (target === undefined || canEdit);
  const expandedMode = narrow || expanded;
  const info = manage ? "manage" : "about";
  const panelLabel = t(`workspaceApps.${info}`);

  useEffect(() => {
    let current = true;
    setPage(undefined);
    setFailed(undefined);
    api.page(app.id, target).then(
      (result) => {
        if (current) setPage(result);
      },
      (err) => {
        if (current) setFailed(err);
      },
    );
    return () => {
      current = false;
    };
  }, [api, app.id, target, refresh]);

  useEffect(() => {
    if (lastRunning.current && !running && !editing && target === 0)
      setRefresh((n) => n + 1);
    lastRunning.current = running;
  }, [running, editing, target]);

  useEffect(() => {
    onDirty(dirty);
  }, [onDirty, dirty]);

  function open(tool?: AppTool, version?: number) {
    if (dirty && !window.confirm(t("workspaceApps.discard"))) return;
    setTool(tool);
    setMessage("");
    if (version !== undefined && version !== target) {
      setPage(undefined);
      setTarget(version);
    }
  }
  function reload() {
    setMessage("");
    setRefresh((n) => n + 1);
  }
  function reloadApp() {
    void run(async () => {
      const updated = await onRefresh();
      if (!updated) {
        setPage(undefined);
        setTool(undefined);
        setFailed(new Error(t("workspaceApps.linkUnavailable")));
        return;
      }
      if (
        app.version !== updated.version ||
        app.pending_version !== updated.pending_version ||
        app.paused !== updated.paused
      ) {
        setTool(tool && manage ? "manage" : undefined);
        if (target === undefined || (target && target === app.pending_version))
          setTarget(startVersion(updated, "open"));
      }
      reload();
    });
  }
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try {
      await action();
    } catch (err) {
      setMessage(apiErrorMessage(err, t("workspaceApps.failed"), t));
    } finally {
      setBusy(false);
    }
  }
  function change(action: AppAction | "remove", note: string) {
    void run(async () => {
      if (action === "remove") {
        await api.remove(app.id);
        onChange();
        return;
      }
      const version =
        action === "approve" || action === "return" || action === "withdraw"
          ? app.pending_version
          : app.version;
      const updated = await api.change(app.id, {
        action,
        version,
        note,
        expected: action === "submit" ? page?.html : undefined,
      });
      onChange(updated);
      setTool("manage");
      setTarget(updated.version && !updated.paused ? undefined : 0);
      reload();
    });
  }
  function save() {
    if (!page || !canEdit) return;
    void run(async () => {
      const updated = await api.save(app.id, source, page.html);
      setPage(updated);
      setTool(undefined);
    });
  }
  const edit = () => run(() => onCompose(app, false));
  const versionLabel = page?.version
    ? `v${page.version}`
    : t("workspaceApps.draftLabel");
  const live = target === undefined;
  return (
    <>
      {!expandedMode && (
        <div
          className={styles.divider}
          data-split-divider=""
          onPointerDown={onResizeStart}
        />
      )}
      <aside
        className={styles.viewer}
        data-full={expandedMode || undefined}
        data-active={active || undefined}
        aria-label={t("workspaceApps.preview")}
        style={{ width: expandedMode ? undefined : size }}
      >
        <header className={styles.header}>
          <strong title={app.title}>{app.title}</strong>
          {manage && !editing && (
            <select
              aria-label={t("workspaceApps.version")}
              disabled={busy}
              value={live ? "live" : String(target)}
              onChange={(e) => {
                const value = e.target.value;
                setTool(undefined);
                setMessage("");
                setTarget(value === "live" ? undefined : Number(value));
              }}
            >
              <option value="0">{t("workspaceApps.draftLabel")}</option>
              {!!app.version && !app.paused && (
                <option value="live">
                  {t("workspaceApps.live", { version: app.version })}
                </option>
              )}
              {!!app.pending_version && (
                <option value={app.pending_version}>
                  {t("workspaceApps.waiting", { version: app.pending_version })}
                </option>
              )}
              {!!target && target !== app.pending_version && (
                <option value={target}>v{target}</option>
              )}
            </select>
          )}
          {!manage && page && <small>{versionLabel}</small>}
          {!editing && (
            <>
              <button
                className={styles.iconBtn}
                onClick={reloadApp}
                disabled={busy}
                title={t("workspaceApps.refresh")}
                aria-label={t("workspaceApps.refresh")}
              >
                <RefreshCw size={14} />
              </button>
              {manage && (
                <button
                  className={styles.iconBtn}
                  disabled={!page || busy}
                  aria-label={t("workspaceApps.source")}
                  title={t("workspaceApps.source")}
                  onClick={() => {
                    setSource(page!.html);
                    open("source");
                  }}
                >
                  <Code2 size={16} />
                </button>
              )}
              {manage && !!app.version && !app.paused && (
                <button
                  type="button"
                  className={styles.iconBtn}
                  disabled={busy}
                  aria-label={t("workspaceApps.share")}
                  title={t("workspaceApps.share")}
                  aria-pressed={tool === "about"}
                  onClick={() => open(tool === "about" ? undefined : "about")}
                >
                  <Share2 size={15} />
                </button>
              )}
              <button
                className={styles.iconBtn}
                disabled={busy}
                aria-label={panelLabel}
                title={panelLabel}
                aria-pressed={!!tool}
                onClick={() => open(tool ? undefined : info)}
              >
                {manage ? <Settings2 size={16} /> : <Info size={16} />}
              </button>
            </>
          )}
          {!narrow && (
            <button
              className={styles.iconBtn}
              aria-label={t(
                expanded ? "workspaceApps.restore" : "workspaceApps.expand",
              )}
              title={t(
                expanded ? "workspaceApps.restore" : "workspaceApps.expand",
              )}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </button>
          )}
          <button
            className={styles.iconBtn}
            disabled={busy}
            aria-label={t("workspaceApps.close")}
            title={t("workspaceApps.close")}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>
        {message && tool !== "design" && (
          <div className={styles.error} role="alert">
            {message}
          </div>
        )}
        {question && page && (
          <AppQuestion
            api={api}
            id={app.id}
            version={page.version}
            prompt={question.prompt}
            onDone={done}
          />
        )}
        {tool && tool !== "source" && tool !== "design" && (
          <AppManagement
            key={tool}
            app={app}
            admin={catalog.admin}
            api={api}
            timezone={catalog.timezone}
            page={page}
            tool={tool}
            busy={busy}
            onTool={open}
            onChange={change}
            onEdit={edit}
          />
        )}
        {failed ? (
          <div className={styles.center} role="alert">
            <p>{apiErrorMessage(failed, t("workspaceApps.failed"), t)}</p>
            <button className={styles.link} disabled={busy} onClick={reloadApp}>
              {t("workspaceApps.retry")}
            </button>
          </div>
        ) : !page ? (
          <p role="status" className={styles.center}>
            {t("workspaceApps.loading")}
          </p>
        ) : tool === "design" ? (
          <Suspense fallback={<p>{t("workspaceApps.loading")}</p>}>
            <BoardEditor
              html={page.html}
              busy={busy}
              error={message}
              onChange={setSource}
              onSave={save}
              onClose={() => {
                if (!dirty || window.confirm(t("workspaceApps.discard")))
                  setTool(undefined);
              }}
            />
          </Suspense>
        ) : editing ? (
          <>
            <textarea
              className={styles.source}
              aria-label={t("workspaceApps.source")}
              spellCheck={false}
              readOnly={!canEdit || busy}
              value={source}
              onChange={(e) => setSource(e.target.value)}
            />
            <div className={styles.bottom}>
              <small>{versionLabel}</small>
              <button
                className={styles.secondary}
                disabled={busy}
                onClick={() => open()}
              >
                {t("workspaceApps.back")}
              </button>
              {canEdit && (
                <button
                  className={styles.primary}
                  disabled={busy || !dirty || !source.trim()}
                  onClick={save}
                >
                  {t("workspaceApps.save")}
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            {page.template === "tracker" ? (
              <Suspense fallback={<p>{t("workspaceApps.loading")}</p>}>
                <BusinessBoard
                  managed={manage}
                  key={page.version}
                  id={app.id}
                  page={page}
                  api={personal ? api : undefined}
                  active={active}
                  timezone={catalog.timezone}
                  ask={ask}
                />
              </Suspense>
            ) : (
              <AppFrame
                ask={ask}
                key={page.version}
                appId={app.id}
                api={personal ? api : undefined}
                page={page}
              />
            )}
            {page.template === "feedback" && (
              <p className={styles.notice}>
                {t("workspaceApps.feedbackPreview")}
              </p>
            )}
            {!tool && manage && (
              <div className={styles.bottom}>
                {app.mine && (
                  <button
                    className={styles.link}
                    disabled={busy}
                    onClick={edit}
                  >
                    <Bot size={15} />
                    {t("workspaceApps.edit")}
                  </button>
                )}
                {page.template === "tracker" && canEdit && !narrow && (
                  <button
                    className={styles.secondary}
                    disabled={busy}
                    onClick={() => {
                      setSource(page.html);
                      open("design");
                    }}
                  >
                    <PanelsTopLeft size={15} />
                    {t("workspaceApps.board.design")}
                  </button>
                )}
                {app.pending_version ? (
                  <button
                    className={styles.secondary}
                    disabled={busy}
                    onClick={() =>
                      open(
                        catalog.admin ? "approve" : "manage",
                        app.pending_version,
                      )
                    }
                  >
                    {t(
                      catalog.admin
                        ? "workspaceApps.reviewVersion"
                        : "workspaceApps.waiting",
                      { version: app.pending_version },
                    )}
                  </button>
                ) : (
                  app.mine &&
                  target === 0 && (
                    <button
                      className={styles.primary}
                      disabled={busy}
                      onClick={() => open("submit")}
                    >
                      {t("workspaceApps.submit")}
                    </button>
                  )
                )}
              </div>
            )}
          </>
        )}
      </aside>
    </>
  );
}
