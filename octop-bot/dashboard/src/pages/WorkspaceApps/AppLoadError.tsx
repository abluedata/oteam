import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiErrorMessage, parseApiError } from "../../utils/apiError";
import { copyText } from "../../utils/copyText";
import library from "./library.module.less";
import styles from "./viewer.module.less";

interface Props {
  error: unknown;
  busy: boolean;
  canEdit: boolean;
  onReload: () => void;
  onRecover: (selection: File | number) => void;
}

export function AppLinkStatus({
  error,
  onReload,
  onClose,
  inline = false,
}: {
  error: string;
  onReload: () => void;
  onClose: () => void;
  inline?: boolean;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);
  const title = t(error ? "workspaceApps.linkError" : "workspaceApps.loading");
  const status = (
    <section className={library.linkStatus}>
      <h2 role={error ? undefined : "status"}>{title}</h2>
      {error && <p role="alert">{error}</p>}
      <div className={library.footer}>
        <button type="button" className={library.secondary} onClick={onClose}>
          {t(inline ? "workspaceApps.backToApps" : "workspaceApps.close")}
        </button>
        {error && (
          <button type="button" className={library.primary} onClick={onReload}>
            {t("workspaceApps.retry")}
          </button>
        )}
      </div>
    </section>
  );
  if (inline) return status;
  return (
    <dialog
      ref={dialog}
      className={library.dialog}
      data-centered
      aria-label={title}
      onCancel={onClose}
    >
      {status}
    </dialog>
  );
}

export function AppInputRecovery({
  version,
  text,
  busy,
  onReload,
}: Pick<Props, "busy" | "onReload"> & { version: number; text: string }) {
  const { t } = useTranslation();
  const field = useRef<HTMLTextAreaElement>(null);
  const [result, setResult] = useState("");
  async function copy() {
    const ok = await copyText(text);
    if (!ok) {
      field.current?.focus();
      field.current?.select();
    }
    setResult(
      t(ok ? "workspaceApps.inputCopied" : "workspaceApps.selectInput"),
    );
  }
  return (
    <div className={styles.missingDraft}>
      <div className={styles.recovery}>
        <strong role="alert">
          {t("workspaceApps.newRelease", { version })}
        </strong>
        <p>{t("workspaceApps.inputHint")}</p>
        <textarea
          aria-label={t("workspaceApps.previousInput")}
          ref={field}
          value={text}
          rows={5}
          wrap="off"
          readOnly
        />
        <button className={styles.primary} onClick={() => void copy()}>
          {t("workspaceApps.copyInput")}
        </button>
        {result && <span role="status">{result}</span>}
        <button className={styles.secondary} disabled={busy} onClick={onReload}>
          {t("workspaceApps.openLatest")}
        </button>
      </div>
    </div>
  );
}

export function AppLoadError({
  error,
  busy,
  canEdit,
  onReload,
  onRecover,
}: Props) {
  const { t } = useTranslation();
  const file = useRef<HTMLInputElement>(null);
  const details = parseApiError(error)?.details;
  const missing = canEdit && details?.draft_missing === true;
  const version = details?.last_version;
  const hasVersion = typeof version === "number" && version > 0;

  return (
    <div className={missing ? styles.missingDraft : styles.center} role="alert">
      {missing ? (
        <div className={styles.recovery}>
          <strong>{t("workspaceApps.missingDraft")}</strong>
          <p>
            {t(
              hasVersion
                ? "workspaceApps.recoverHint"
                : "workspaceApps.fileHint",
            )}
          </p>
          {hasVersion && (
            <button
              className={styles.primary}
              disabled={busy}
              onClick={() => onRecover(version)}
            >
              {t("workspaceApps.recoverVersion", { version })}
            </button>
          )}
          <button
            className={styles.secondary}
            disabled={busy}
            onClick={() => file.current?.click()}
          >
            {t("workspaceApps.recoverFile")}
          </button>
          <input
            type="file"
            ref={file}
            hidden
            accept=".html,.htm,text/html"
            onChange={(event) => {
              const selected = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (
                selected &&
                window.confirm(
                  t("workspaceApps.confirmFile", { name: selected.name }),
                )
              ) {
                onRecover(selected);
              }
            }}
          />
        </div>
      ) : (
        <p>{apiErrorMessage(error, t("workspaceApps.failed"), t)}</p>
      )}
      <button className={styles.link} disabled={busy} onClick={onReload}>
        {t("workspaceApps.retry")}
      </button>
    </div>
  );
}

export async function readDraftFile(file: File, invalid: string) {
  if (!file.size || file.size > 1024 * 1024) throw new Error(invalid);
  try {
    const html = new TextDecoder("utf-8", { fatal: true }).decode(
      await file.arrayBuffer(),
    );
    if (html.trim() && !html.includes("\0")) return html;
  } catch {
    // Treat an unreadable file or invalid UTF-8 as a failed selection.
  }
  throw new Error(invalid);
}
