import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { appRequestId } from "../../api/modules/workspaceApps";
import { responseStatus } from "./appRefresh";
import styles from "./viewer.module.less";

type Props =
  | {
      onSend: (message: string, requestId: string) => Promise<unknown>;
      onDirty?: never;
    }
  | { onSend?: never; onDirty: (dirty: boolean) => void };

type State =
  | "idle"
  | "busy"
  | "sent"
  | "uncertain"
  | "full"
  | "stale"
  | "error";

export function AppFeedback({ onSend, onDirty }: Props) {
  const { t } = useTranslation();
  const [message, setMessage] = useState("");
  const [state, setState] = useState<State>("idle");
  const [requestId] = useState(appRequestId);
  const value = message.trim();
  const dirty = !!value && state !== "sent";
  useEffect(() => {
    if (onDirty) {
      onDirty(dirty);
      return () => onDirty(false);
    }
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, onDirty]);

  const sending = state === "busy";
  const frozen = state === "stale";
  const retry = state === "uncertain";
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!value || sending || frozen) return;
    if (!onSend) {
      setState("sent");
      return;
    }
    setState("busy");
    try {
      await onSend(value, requestId);
      setState("sent");
    } catch (error) {
      const status = responseStatus(error);
      if (status === 429) setState("full");
      else if (status === 404 || status === 409) setState("stale");
      else if (!status || status >= 500) setState("uncertain");
      else setState("error");
    }
  }

  return (
    <form className={styles.publicForm} onSubmit={submit} aria-busy={sending}>
      {state === "sent" ? (
        <>
          <strong role="status">
            {t(
              onSend
                ? "workspaceApps.received"
                : "workspaceApps.previewReceived",
            )}
          </strong>
          {!onSend && (
            <button
              type="button"
              onClick={() => {
                setMessage("");
                setState("idle");
              }}
            >
              {t("workspaceApps.previewAgain")}
            </button>
          )}
        </>
      ) : (
        <>
          {!onSend && <small>{t("workspaceApps.feedbackPreview")}</small>}
          <label>
            {t("workspaceApps.feedbackLabel")}
            <textarea
              required
              maxLength={2000}
              rows={onSend ? 4 : 3}
              readOnly={sending || retry || frozen}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
          </label>
          {state !== "idle" && !sending && (
            <div role="alert">
              {t(
                retry
                  ? "workspaceApps.feedbackUncertain"
                  : frozen
                  ? "workspaceApps.feedbackStale"
                  : state === "full"
                  ? "workspaceApps.feedbackFull"
                  : "workspaceApps.feedbackError",
              )}
            </div>
          )}
          <button type="submit" disabled={sending || !value || frozen}>
            {t(
              !onSend
                ? "workspaceApps.previewSend"
                : retry
                ? "workspaceApps.retryFeedback"
                : "workspaceApps.sendFeedback",
            )}
          </button>
        </>
      )}
    </form>
  );
}
