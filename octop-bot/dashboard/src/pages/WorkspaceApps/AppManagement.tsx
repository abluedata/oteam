import { useEffect, useState } from "react";
import { ArrowLeft, Bot, History, Inbox, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  AppAction,
  AppAccessInfo,
  AppPage,
  WorkspaceApp,
  WorkspaceAppsApi,
} from "../../api/modules/workspaceApps";
import { AppAccessPanel } from "./AppAccessPanel";
import { AppHistory, AppInbox, AppInfo } from "./AppPanels";
import styles from "./viewer.module.less";

export type AppTool =
  | "manage"
  | "about"
  | "history"
  | "inbox"
  | "access"
  | "design"
  | "source"
  | "remove"
  | AppAction;

interface Props {
  app: WorkspaceApp;
  page?: AppPage;
  tool: Exclude<AppTool, "source" | "design">;
  admin: boolean;
  api: WorkspaceAppsApi;
  timezone: string;
  busy: boolean;
  onTool: (tool?: AppTool, version?: number) => void;
  onEdit: () => void;
  onDirty: (dirty: boolean) => void;
  onDataChange: () => void;
  onChange: (
    action: AppAction | "remove",
    note: string,
    policyRevision?: number,
  ) => void;
}

export function AppManagement({
  app,
  page,
  tool,
  admin,
  api,
  timezone,
  busy,
  onTool,
  onEdit,
  onDirty,
  onDataChange,
  onChange,
}: Props) {
  const { t } = useTranslation();
  const [note, setNote] = useState("");
  const { version, pending_version: pending, mine, paused } = app;
  const managed = mine || admin;
  const review =
    admin &&
    app.audience === "internal" &&
    (tool === "approve" || tool === "resume");
  const [access, setAccess] = useState<AppAccessInfo>();
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!review) return;
    let active = true;
    setAccess(undefined);
    setFailed(false);
    api.access(app.id).then(
      (value) => {
        if (active) setAccess(value);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [api, app.id, review, attempt]);
  const capabilities = [
    access?.agent && t("workspaceApps.reviewAccess.expert"),
    access?.ingest && t("workspaceApps.board.events"),
    access?.url && t("workspaceApps.accessPanel.source"),
  ].filter(Boolean);
  const inbox = app.template === "feedback" || app.template === "events";
  const preview =
    tool === "submit"
      ? 0
      : tool === "approve" || tool === "return"
      ? pending
      : version;
  const ready =
    tool === "remove" ||
    tool === "withdraw" ||
    tool === "pause" ||
    page?.version === preview;
  const controls = (
    <div className={styles.toolbar}>
      {mine && (
        <button disabled={busy} className={styles.secondary} onClick={onEdit}>
          <Bot size={15} />
          {t("workspaceApps.edit")}
        </button>
      )}
      {mine && !pending && (
        <button
          disabled={busy}
          className={styles.primary}
          onClick={() => onTool("submit", 0)}
        >
          {t("workspaceApps.submit")}
        </button>
      )}
      {!!pending && admin && (
        <>
          <button
            className={styles.primary}
            disabled={busy}
            onClick={() => onTool("approve", pending)}
          >
            {t("workspaceApps.reviewVersion", { version: pending })}
          </button>
          <button
            className={styles.secondary}
            disabled={busy}
            onClick={() => onTool("return", pending)}
          >
            {t("workspaceApps.return")}
          </button>
        </>
      )}
      {!!pending && mine && (
        <button
          className={styles.secondary}
          disabled={busy}
          onClick={() => onTool("withdraw")}
        >
          {t("workspaceApps.withdraw")}
        </button>
      )}
      {admin && app.audience === "internal" && (
        <button className={styles.secondary} onClick={() => onTool("access")}>
          {t("workspaceApps.access")}
        </button>
      )}
      {inbox && (
        <button className={styles.secondary} onClick={() => onTool("inbox")}>
          <Inbox size={14} />
          {t("workspaceApps.inbox")}
        </button>
      )}
      <button className={styles.secondary} onClick={() => onTool("history")}>
        <History size={14} />
        {t("workspaceApps.history")}
      </button>
      {!!version && (!paused || admin) && (
        <button
          className={styles.secondary}
          disabled={busy}
          onClick={() => (paused ? onTool("resume", version) : onTool("pause"))}
        >
          {t(paused ? "workspaceApps.resume" : "workspaceApps.pause")}
        </button>
      )}
      <button
        disabled={busy}
        className={styles.danger}
        onClick={() => onTool("remove")}
      >
        {t("workspaceApps.remove")}
      </button>
    </div>
  );
  const detail = { app, api, timezone };
  const home = tool === "manage" || !managed;
  return (
    <section className={styles.panel} data-tool={tool}>
      <div className={styles.panelHeading}>
        {!home && (
          <button
            className={styles.iconBtn}
            disabled={busy}
            aria-label={t("workspaceApps.back")}
            onClick={() => onTool("manage")}
          >
            <ArrowLeft size={15} />
          </button>
        )}
        <strong>{t(`workspaceApps.${tool}`)}</strong>
        <button
          className={styles.iconBtn}
          disabled={busy}
          aria-label={t("workspaceApps.closePanel")}
          onClick={() => onTool()}
        >
          <X size={15} />
        </button>
      </div>
      {tool === "manage" || tool === "about" ? (
        <>
          {tool === "manage" && managed && controls}
          {paused && <p>{t("workspaceApps.pausedHint")}</p>}
          {!!pending && (
            <p>{t("workspaceApps.pendingHint", { version: pending })}</p>
          )}
          <AppInfo {...detail} />
        </>
      ) : tool === "access" ? (
        admin && (
          <AppAccessPanel
            {...detail}
            onDirty={onDirty}
            onDataChange={onDataChange}
          />
        )
      ) : tool === "history" ? (
        <AppHistory {...detail} onView={(value) => onTool(undefined, value)} />
      ) : tool === "inbox" ? (
        <AppInbox {...detail} />
      ) : (
        <>
          <p>
            {t(`workspaceApps.confirm.${tool}`, {
              title: app.title,
              version: preview,
            })}
          </p>
          {review ? (
            access ? (
              <div className={styles.notice}>
                <strong>
                  {t("workspaceApps.reviewAccess.scope", {
                    role: t("workspaceApps.accessPanel." + access.members),
                    writers: access.writers.length,
                    readers: access.readers.length,
                  })}
                </strong>
                <div>{t("workspaceApps.reviewAccess.managers")}</div>
                {capabilities.length > 0 && (
                  <div>
                    {t("workspaceApps.reviewAccess.enabled", {
                      features: capabilities.join(" · "),
                    })}
                  </div>
                )}
                {access.url && (
                  <div>{t("workspaceApps.accessPanel.sourceVisible")}</div>
                )}
                <button
                  className={styles.link}
                  disabled={busy}
                  onClick={() => onTool("access")}
                >
                  {t("workspaceApps.access")}
                </button>
              </div>
            ) : failed ? (
              <div role="alert" className={styles.error}>
                {t("workspaceApps.reviewAccess.unavailable")}
                <button
                  className={styles.link}
                  disabled={busy}
                  onClick={() => retry((n) => n + 1)}
                >
                  {t("workspaceApps.retry")}
                </button>
              </div>
            ) : (
              <p role="status">{t("workspaceApps.loading")}</p>
            )
          ) : (
            (tool === "submit" || tool === "approve" || tool === "resume") && (
              <p className={styles.notice}>
                {t(
                  app.audience === "external"
                    ? "workspaceApps.externalScope"
                    : "workspaceApps.internalScope",
                )}
              </p>
            )
          )}
          {tool === "return" && (
            <textarea
              rows={2}
              maxLength={500}
              placeholder={t("workspaceApps.note")}
              aria-label={t("workspaceApps.note")}
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                onDirty(!!e.target.value);
              }}
            />
          )}
          <div className={styles.footer}>
            <button
              className={styles.secondary}
              disabled={busy}
              onClick={() => onTool()}
            >
              {t("workspaceApps.cancel")}
            </button>
            <button
              className={tool === "remove" ? styles.danger : styles.primary}
              disabled={busy || !ready || (review && !access)}
              onClick={() =>
                onChange(
                  tool,
                  note.trim(),
                  review ? access?.revision : undefined,
                )
              }
            >
              {t(`workspaceApps.${tool}`)}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
