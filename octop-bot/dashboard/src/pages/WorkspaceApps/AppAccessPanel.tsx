import { useState, useEffect, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import type {
  AppAccessInfo,
  AppPolicy,
  WorkspaceApp,
  WorkspaceAppsApi,
} from "../../api/modules/workspaceApps";
import { apiErrorMessage } from "../../utils/apiError";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import styles from "./business.module.less";
import controls from "./viewer.module.less";

function accounts(value: string) {
  return value
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function AppAccessPanel({
  api,
  app,
  timezone,
}: {
  api: WorkspaceAppsApi;
  app: WorkspaceApp;
  timezone: string;
}) {
  const { t } = useTranslation();
  const label = (key: string) => t("workspaceApps.accessPanel." + key);
  const [state, setState] = useState<AppAccessInfo>();
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [refresh, reload] = useState(0);
  const [clear, setClear] = useState(false);
  useEffect(() => {
    let active = true;
    api.access(app.id).then(
      (value) => {
        if (active) setState(value);
      },
      (err) => {
        if (active)
          setError(apiErrorMessage(err, t("workspaceApps.failed"), t));
      },
    );
    return () => {
      active = false;
    };
  }, [api, app.id, refresh, t]);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!state || busy) return;
    const form = new FormData(event.currentTarget);
    const value = (key: string) => String(form.get(key) ?? "").trim();
    const url = value("url");
    setError("");
    setBusy(true);
    try {
      setState(
        await api.configure(app.id, {
          revision: state.revision,
          members: value("members") as AppPolicy["members"],
          readers: accounts(value("readers")),
          writers: accounts(value("writers")),
          url,
          token: clear || !url ? "" : value("token") || undefined,
          agent: form.has("agent"),
          ingest: form.has("ingest"),
          interval_minutes: url ? Number(value("interval")) : 0,
        }),
      );
      setSaved(true);
      setDirty(false);
      setClear(false);
    } catch (err) {
      setError(apiErrorMessage(err, t("workspaceApps.failed"), t));
    } finally {
      setBusy(false);
    }
  }
  async function sync() {
    setError("");
    setBusy(true);
    setSaved(false);
    try {
      await api.sync(app.id, app.version);
    } catch (err) {
      setError(apiErrorMessage(err, t("workspaceApps.failed"), t));
    } finally {
      reload((n) => n + 1);
      setBusy(false);
    }
  }
  return (
    <>
      {error && (
        <div role="alert" className={controls.error}>
          {error}{" "}
          <button
            className={controls.link}
            onClick={() => {
              setState(undefined);
              setDirty(false);
              setClear(false);
              setError("");
              reload((n) => n + 1);
            }}
          >
            {t("workspaceApps.refresh")}
          </button>
        </div>
      )}
      {state ? (
        <form
          key={state.revision}
          onSubmit={save}
          className={styles.access}
          onChange={() => {
            setDirty(true);
            setSaved(false);
          }}
        >
          <h3>{label("heading")}</h3>
          <p>{label("hint")}</p>
          <label>
            {label("members")}
            <select name="members" defaultValue={state.members} disabled={busy}>
              {["read", "write", "none"].map((k) => (
                <option key={k} value={k}>
                  {label(k)}
                </option>
              ))}
            </select>
          </label>
          {(["writers", "readers"] as const).map((key) => (
            <label key={key}>
              {label(key)}
              <input
                name={key}
                defaultValue={state[key].join(", ")}
                placeholder={label("hintNames")}
                disabled={busy}
              />
            </label>
          ))}
          {(["agent", "ingest"] as const).map((key) => (
            <label className={styles.check} key={key}>
              <input
                type="checkbox"
                name={key}
                defaultChecked={state[key]}
                disabled={busy}
              />
              {label(key)}
            </label>
          ))}
          {state.ingest && (
            <>
              <p>{label("ingestHint")}</p>
              <input
                readOnly
                value={api.ingestUrl(app.id)}
                aria-label={label("ingest")}
                onFocus={(event) => event.target.select()}
              />
            </>
          )}
          <h3>{label("source")}</h3>
          <p>{label("urlHint")}</p>
          <label>
            {label("url")}
            <input
              disabled={busy}
              type="url"
              maxLength={1024}
              name="url"
              defaultValue={state.url}
              placeholder="https://api.example.org/contracts"
            />
          </label>
          <label>
            {label("token")}
            <input
              type="password"
              maxLength={4096}
              name="token"
              autoComplete="new-password"
              disabled={busy || clear}
              placeholder={label(state.has_token ? "keep" : "optional")}
            />
          </label>
          {state.has_token && (
            <label className={styles.check}>
              <input
                type="checkbox"
                disabled={busy}
                checked={clear}
                onChange={(e) => setClear(e.target.checked)}
              />
              {label("clear")}
            </label>
          )}
          <label>
            {label("interval")}
            <select
              name="interval"
              defaultValue={state.interval_minutes}
              disabled={busy}
            >
              {[0, 10, 30, 60, 360, 1440].map((value) => (
                <option key={value} value={value}>
                  {value
                    ? t("workspaceApps.accessPanel.minutes", { count: value })
                    : label("manual")}
                </option>
              ))}
            </select>
          </label>
          <div className={controls.footer + " " + styles.accessActions}>
            <small role="status">
              {saved ? (
                label("saved")
              ) : !app.version || app.paused || dirty ? (
                label("syncHint")
              ) : state.last_run > 0 ? (
                <>
                  {formatServerDateTime(state.last_run, timezone)} ·{" "}
                  {label(state.last_status)}
                </>
              ) : null}
            </small>
            <button
              type="button"
              className={controls.secondary}
              disabled={
                !app.version || app.paused || busy || dirty || !state.url
              }
              onClick={() => void sync()}
            >
              {label("sync")}
            </button>
            <button disabled={busy || !dirty} className={controls.primary}>
              {t("workspaceApps.save")}
            </button>
          </div>
        </form>
      ) : (
        !error && <p>{t("workspaceApps.loading")}</p>
      )}
    </>
  );
}
