import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import type {
  AppAccessInfo,
  WorkspaceApp,
  WorkspaceAppsApi,
} from "../../api/modules/workspaceApps";
import { apiErrorMessage, parseApiError } from "../../utils/apiError";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import {
  hasChanges,
  readAccess,
  reviewAccess,
  validateAccess,
  type Problem,
} from "./accessForm";
import { responseStatus } from "./appRefresh";
import styles from "./business.module.less";
import controls from "./viewer.module.less";

type Directory = Awaited<ReturnType<WorkspaceAppsApi["accountOptions"]>>;

function MemberField({
  name,
  initial,
  invalid,
  busy,
  options,
  onFocus,
}: {
  name: "readers" | "writers";
  initial: string[];
  invalid: boolean;
  busy: boolean;
  options?: Directory;
  onFocus: () => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(initial.join(", "));
  const id = useId();
  const pieces = value.split(/[,，]/);
  const last = pieces.pop()?.trim().toLowerCase() ?? "";
  const selected = pieces.map((v) => v.trim()).filter(Boolean);
  const prefix = selected.length ? selected.join(", ") + ", " : "";
  return (
    <label>
      {t("workspaceApps.accessPanel." + name)}
      <input
        name={name}
        value={value}
        list={id}
        autoComplete="off"
        onFocus={onFocus}
        onChange={(e) => setValue(e.target.value)}
        aria-invalid={invalid}
        placeholder={t("workspaceApps.accessPanel.hintNames")}
        disabled={busy}
      />
      <datalist id={id}>
        {options
          ?.filter(
            (item) =>
              !selected.includes(item.username) &&
              [item.display_name, item.username].some(
                (v) => v?.toLowerCase().includes(last),
              ),
          )
          .slice(0, 30)
          .map((item) => (
            <option
              key={item.username}
              value={prefix + item.username}
              label={item.display_name || item.username}
            />
          ))}
      </datalist>
    </label>
  );
}

function cooldown(lastRun: number) {
  return Math.max(0, Math.min(30, Math.ceil(lastRun + 30 - Date.now() / 1000)));
}

export function AppAccessPanel({
  api,
  app,
  timezone,
  onDirty,
  onDataChange,
}: {
  api: WorkspaceAppsApi;
  app: WorkspaceApp;
  timezone: string;
  onDirty?: (dirty: boolean) => void;
  onDataChange?: () => void;
}) {
  const { t } = useTranslation();
  const label = (key: string) => t("workspaceApps.accessPanel." + key);
  const [state, setState] = useState<AppAccessInfo>();
  const [options, setOptions] = useState<Directory>();
  const [problem, setProblem] = useState<Problem>();
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [refresh, reload] = useState(0);
  const [clear, setClear] = useState(false);
  const [url, setUrl] = useState("");
  const tokenHint = useId();
  const [seconds, setSeconds] = useState(0);
  const lastRun = state?.last_run ?? 0;
  useEffect(() => {
    onDirty?.(dirty);
  }, [dirty, onDirty]);

  useEffect(() => {
    let timer: number;
    function tick() {
      const left = cooldown(lastRun);
      setSeconds(left);
      if (left) timer = window.setTimeout(tick, 1000);
    }
    tick();
    return () => window.clearTimeout(timer);
  }, [lastRun]);

  useEffect(() => {
    let active = true;
    api.access(app.id).then(
      (value) => {
        if (active) {
          setState(value);
          setUrl(value.url);
        }
      },
      (err) => {
        if (active)
          setProblem({
            message: apiErrorMessage(err, t("workspaceApps.failed"), t),
          });
      },
    );
    return () => {
      active = false;
    };
  }, [api, app.id, refresh, t]);

  function refreshSettings() {
    if (dirty && !window.confirm(t("workspaceApps.discard"))) return;
    setState(undefined);
    setDirty(false);
    setClear(false);
    setSaved(false);
    setProblem(undefined);
    reload((n) => n + 1);
  }

  function suggestAccounts() {
    if (options) return;
    setOptions([]);
    // Account lookup is only a convenience. Manual login names remain usable offline.
    void api.accountOptions().then(setOptions, () => {});
  }

  const editor = useRef<HTMLFormElement>(null);
  useEffect(() => {
    // Focus after the failed save has re-enabled the form. Never replay an old
    // error on the next frame while the user may already be fixing it.
    if (busy || !problem?.field) return;
    const input = editor.current?.elements.namedItem(problem.field);
    if (input instanceof HTMLInputElement) {
      input.focus({ preventScroll: true });
      input.scrollIntoView?.({ block: "center" });
    }
  }, [busy, problem]);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!state || busy) return;
    const form = event.currentTarget;
    const input = readAccess(form, state);
    if (!hasChanges(input, state)) return;
    const invalid = validateAccess(input, state, t);
    if (invalid) {
      setProblem(invalid);
      return;
    }
    if (!reviewAccess(input, state, t)) return;
    setProblem(undefined);
    setBusy(true);
    try {
      const updated = await api.configure(app.id, input);
      setState(updated);
      setUrl(updated.url);
      setSaved(true);
      onDataChange?.();
      setDirty(false);
      setClear(false);
    } catch (err) {
      const details = parseApiError(err)?.details;
      const field = details?.field;
      const index = details?.index;
      let issue: Problem;
      if (
        (field === "writers" || field === "readers") &&
        typeof index === "number" &&
        input[field][index]
      ) {
        issue = {
          field,
          message: t("workspaceApps.accessPanel.unknown", {
            name: input[field][index],
          }),
        };
      } else if (responseStatus(err) === 409) {
        issue = { message: label("stale"), stale: true };
      } else if (responseStatus(err) === 422) {
        issue = { field: "url", message: label("invalidUrl") };
      } else {
        issue = { message: apiErrorMessage(err, t("workspaceApps.failed"), t) };
      }
      setProblem(issue);
    } finally {
      setBusy(false);
    }
  }

  async function sync() {
    if (!state || state.token_unavailable || busy || dirty || seconds > 0)
      return;
    setProblem(undefined);
    setBusy(true);
    setSaved(false);
    try {
      await api.sync(app.id, app.version);
    } catch (err) {
      setProblem({
        message: apiErrorMessage(err, t("workspaceApps.failed"), t),
      });
    } finally {
      onDataChange?.();
      try {
        const fresh = await api.access(app.id);
        setState(fresh);
        setUrl(fresh.url);
      } catch {
        setProblem({ message: label("statusUnknown"), stale: true });
      }
      setBusy(false);
    }
  }
  const live = app.version > 0 && !app.paused;
  if (!state)
    return problem ? (
      <div role="alert" className={controls.error}>
        {problem.message}{" "}
        <button className={controls.link} onClick={refreshSettings}>
          {t("workspaceApps.retry")}
        </button>
      </div>
    ) : (
      <p>{t("workspaceApps.loading")}</p>
    );
  return (
    <form
      ref={editor}
      key={state.revision}
      onSubmit={save}
      noValidate
      className={styles.access}
      onChange={(e) => {
        setDirty(hasChanges(readAccess(e.currentTarget, state), state));
        setProblem(undefined);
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
      {(["writers", "readers"] as const).map((name) => (
        <MemberField
          key={name}
          name={name}
          initial={state[name]}
          busy={busy}
          invalid={problem?.field === name}
          onFocus={suggestAccounts}
          options={options}
        />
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
            aria-label={label("endpoint")}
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
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          aria-invalid={problem?.field === "url"}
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
          aria-describedby={state.token_unavailable ? tokenHint : undefined}
          aria-invalid={problem?.field === "token"}
          disabled={busy || clear}
          placeholder={label(
            state.token_unavailable
              ? "replaceToken"
              : state.has_token
              ? url.trim() === state.url
                ? "keep"
                : "newToken"
              : "optional",
          )}
        />
      </label>
      {state.token_unavailable && (
        <div role="alert" id={tokenHint} className={styles.fieldError}>
          {label("unavailableToken")}
        </div>
      )}
      {state.has_token && (
        <label className={styles.check}>
          <input
            type="checkbox"
            disabled={busy}
            name="clear"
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
          disabled={busy || !url.trim()}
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
        {problem && (
          <div role="alert" className={styles.fieldError}>
            {problem.message}
            {problem.stale && (
              <button
                type="button"
                className={controls.link}
                onClick={refreshSettings}
              >
                {label("loadLatest")}
              </button>
            )}
          </div>
        )}
        <small role="status">
          {state.token_unavailable && !dirty ? (
            <button
              type="button"
              className={controls.link}
              onClick={() =>
                editor.current
                  ?.querySelector<HTMLInputElement>('input[name="token"]')
                  ?.focus()
              }
            >
              {label("replaceToken")}
            </button>
          ) : saved ? (
            label("saved")
          ) : dirty ? (
            label("unsaved")
          ) : !live ? (
            label("syncHint")
          ) : !state.url ? (
            label("noSource")
          ) : state.last_run > 0 ? (
            <>
              {formatServerDateTime(state.last_run, timezone)} ·{" "}
              {label(state.last_status)}
            </>
          ) : (
            label("ready")
          )}
        </small>
        <button
          type="button"
          className={controls.secondary}
          aria-label={label("sync")}
          disabled={
            !live ||
            busy ||
            dirty ||
            !state.url ||
            state.token_unavailable ||
            seconds > 0
          }
          onClick={() => void sync()}
        >
          {seconds > 0 && !state.token_unavailable
            ? t("workspaceApps.accessPanel.cooldown", { count: seconds })
            : label("sync")}
        </button>
        <button
          disabled={busy || !dirty || problem?.stale}
          className={controls.primary}
        >
          {t("workspaceApps.save")}
        </button>
      </div>
    </form>
  );
}
