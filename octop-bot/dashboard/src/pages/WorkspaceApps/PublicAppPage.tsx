import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import type { AppPage } from "../../api/modules/workspaceApps";
import { workspaceAppsApi } from "../../api/modules/workspaceAppsClient";
import { AppFrame } from "./AppFrame";
import styles from "./viewer.module.less";

function PublicFeedback({ id }: { id: string }) {
  const { t } = useTranslation();
  const [message, setMessage] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "sent" | "error">(
    "idle",
  );
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!message.trim() || state === "busy") return;
    setState("busy");
    try {
      await workspaceAppsApi.feedback(id, message.trim());
      setState("sent");
    } catch {
      setState("error");
    }
  }
  return (
    <form className={styles.publicForm} onSubmit={submit}>
      {state === "sent" ? (
        <strong role="status">{t("workspaceApps.received")}</strong>
      ) : (
        <>
          <label>
            {t("workspaceApps.feedbackLabel")}
            <textarea
              required
              maxLength={2000}
              rows={4}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
          </label>
          {state === "error" && (
            <div role="alert">{t("workspaceApps.feedbackError")}</div>
          )}
          <button type="submit" disabled={state === "busy" || !message.trim()}>
            {t("workspaceApps.sendFeedback")}
          </button>
        </>
      )}
    </form>
  );
}

export default function PublicAppPage() {
  const { t } = useTranslation();
  const { appId = "" } = useParams();
  const [page, setPage] = useState<AppPage>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setPage(undefined);
    setFailed(false);
    workspaceAppsApi.publicPage(appId).then(
      (result) => {
        if (active) setPage(result);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [appId]);
  return (
    <main
      className={styles.publicPage}
      data-feedback={page?.template === "feedback" || undefined}
    >
      {page ? (
        <>
          <header>
            <strong>{page.title}</strong>
            <span>Oteam · v{page.version}</span>
          </header>
          <AppFrame page={page} />
          {page.template === "feedback" && (
            <PublicFeedback key={appId} id={appId} />
          )}
        </>
      ) : (
        <p role={failed ? "alert" : "status"}>
          {t(
            failed ? "workspaceApps.linkUnavailable" : "workspaceApps.loading",
          )}
        </p>
      )}
    </main>
  );
}
