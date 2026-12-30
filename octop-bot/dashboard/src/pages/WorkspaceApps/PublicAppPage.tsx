import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import type { AppPage } from "../../api/modules/workspaceApps";
import { workspaceAppsApi } from "../../api/modules/workspaceAppsClient";
import { AppFeedback } from "./AppFeedback";
import { AppFrame } from "./AppFrame";
import styles from "./viewer.module.less";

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
            <AppFeedback
              key={appId}
              onSend={(message, requestId) =>
                workspaceAppsApi.feedback(
                  appId,
                  message,
                  requestId,
                  page.version,
                )
              }
            />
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
