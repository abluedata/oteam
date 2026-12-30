import { useEffect, useState } from "react";
import { Check, Copy, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  AppEvent,
  AppVersion,
  WorkspaceApp,
  WorkspaceAppsApi,
} from "../../api/modules/workspaceApps";
import { apiErrorMessage } from "../../utils/apiError";
import { copyText } from "../../utils/copyText";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import notices from "./THIRD_PARTY_NOTICES.txt?url";
import styles from "./viewer.module.less";

interface PanelProps {
  app: WorkspaceApp;
  api: WorkspaceAppsApi;
  timezone: string;
}

function Address({ label, value }: { label: string; value: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [select, setSelect] = useState(false);
  return (
    <>
      <label className={styles.address}>
        {label}
        <span>
          <input
            type="text"
            readOnly
            value={value}
            onFocus={(e) => e.currentTarget.select()}
          />
          <button
            className={styles.iconBtn}
            type="button"
            title={t("workspaceApps.copy")}
            aria-label={t("workspaceApps.copy")}
            onClick={async () => {
              const success = await copyText(value);
              setCopied(success);
              setSelect(!success);
            }}
          >
            {copied ? <Check size={15} /> : <Copy size={15} />}
          </button>
        </span>
      </label>
      {select && <small role="status">{t("workspaceApps.selectLink")}</small>}
    </>
  );
}

export function AppInfo({ app, api, timezone }: PanelProps) {
  const { t } = useTranslation();
  const external = app.audience === "external";
  const url = api.shareUrl(app.id, app.audience);
  return (
    <div className={styles.info}>
      <strong>{app.title}</strong>
      <small>
        {[
          t(`workspaceApps.${app.audience}`),
          app.author,
          formatServerDateTime(app.created_at, timezone),
        ].join(" · ")}
      </small>
      {app.brief && <p>{app.brief}</p>}
      {app.file && <code>{app.file}</code>}
      {!external && (
        <>
          <p>{t("workspaceApps.storageHint")}</p>
          <a
            className={styles.link}
            href={notices}
            download="OTeam-apps-licenses.txt"
          >
            {t("workspaceApps.notices")}
          </a>
        </>
      )}
      {app.version && !app.paused && url ? (
        <>
          <Address
            label={t(
              external
                ? "workspaceApps.publicLink"
                : "workspaceApps.memberLink",
            )}
            value={url}
          />
          <p>
            {t(
              url.startsWith("/")
                ? "workspaceApps.desktopLink"
                : external
                ? "workspaceApps.linkScope"
                : "workspaceApps.memberLinkHint",
            )}
          </p>
          {app.template === "events" && (
            <>
              <Address
                label={t("workspaceApps.endpoint")}
                value={api.eventUrl(app.id)}
              />
              <p>{t("workspaceApps.eventHint")}</p>
              <code>{'POST · application/json\n{"message":"…"}'}</code>
            </>
          )}
        </>
      ) : (
        external && <p>{t("workspaceApps.externalHint")}</p>
      )}
    </div>
  );
}

export function AppHistory({
  app,
  api,
  timezone,
  onView,
}: PanelProps & { onView: (version: number) => void }) {
  const { t } = useTranslation();
  const [history, setHistory] = useState<AppVersion[]>();
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    let active = true;
    api.history(app.id).then(
      (items) => {
        if (active) setHistory(items);
      },
      (err) => {
        if (active) setError(err);
      },
    );
    return () => {
      active = false;
    };
  }, [api, app.id]);
  if (error)
    return (
      <p role="alert">{apiErrorMessage(error, t("workspaceApps.failed"), t)}</p>
    );
  if (!history) return <p role="status">{t("workspaceApps.loading")}</p>;
  return (
    <>
      {history.length === 0 && <p>{t("workspaceApps.noVersions")}</p>}
      {history.map((item) => (
        <article key={item.version} className={styles.item}>
          <div>
            <strong>
              v{item.version} · {t(`workspaceApps.${item.decision}`)}
            </strong>
            <small>{formatServerDateTime(item.created_at, timezone)}</small>
            {item.note && <p>{item.note}</p>}
          </div>
          <button className={styles.link} onClick={() => onView(item.version)}>
            {t("workspaceApps.preview")}
          </button>
        </article>
      ))}
    </>
  );
}

export function AppInbox({ app, api, timezone }: PanelProps) {
  const { t } = useTranslation();
  const [resolved, setResolved] = useState(false);
  const [records, setRecords] = useState<AppEvent[]>();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    let active = true;
    setError(undefined);
    setRecords(undefined);
    api.events(app.id, resolved).then(
      (items) => {
        if (active) setRecords(items);
      },
      (err) => {
        if (active) setError(err);
      },
    );
    return () => {
      active = false;
    };
  }, [api, app.id, resolved, refresh]);
  async function toggle(item: AppEvent) {
    setBusy(true);
    try {
      await api.resolve(app.id, item.id, !item.resolved);
      setRefresh((n) => n + 1);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className={styles.toolbar}>
        {[false, true].map((done) => (
          <button
            className={styles.secondary}
            aria-pressed={done === resolved}
            key={String(done)}
            onClick={() => setResolved(done)}
          >
            {t(done ? "workspaceApps.done" : "workspaceApps.todo")}
          </button>
        ))}
        <button
          className={styles.iconBtn}
          onClick={() => setRefresh((n) => n + 1)}
          aria-label={t("workspaceApps.refresh")}
        >
          <RefreshCw size={14} />
        </button>
      </div>
      <small>{t("workspaceApps.inboxHint")}</small>
      {error ? (
        <p role="alert">
          {apiErrorMessage(error, t("workspaceApps.failed"), t)}
        </p>
      ) : !records ? (
        <p role="status">{t("workspaceApps.loading")}</p>
      ) : (
        records.length === 0 && <p>{t("workspaceApps.noEvents")}</p>
      )}
      {records?.map((item) => (
        <article key={item.id} className={styles.item}>
          <div>
            <small>{formatServerDateTime(item.created_at, timezone)}</small>
            <p>{item.message}</p>
          </div>
          <button
            className={styles.link}
            disabled={busy}
            onClick={() => toggle(item)}
          >
            {t(resolved ? "workspaceApps.reopen" : "workspaceApps.resolve")}
          </button>
        </article>
      ))}
    </>
  );
}
