import { useState } from "react";
import { Grid2X2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";
import type { LocalSessionSummary } from "../../api/modules/localSessions";
import type { AppReference } from "../../api/modules/workspaceApps";
import { workspaceAppsApi } from "../../api/modules/workspaceAppsClient";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useIsMobile } from "../../hooks/useIsMobile";
import { message } from "../../utils/antdMessage";
import { copyText } from "../../utils/copyText";
import { navAllowed } from "../../utils/permissions";
import { WorkspaceAppsHost } from "../WorkspaceApps/WorkspaceAppsHost";
import { useSessionVisible } from "./sessionVisibility";
import styles from "./Sessions.module.less";

export function MobileAppButton() {
  const narrow = useIsMobile();
  const { t } = useTranslation();
  const [, setSearchParams] = useSearchParams();
  if (!narrow) return null;
  return (
    <button
      type="button"
      className={styles.iconBtn}
      aria-label={t("workspaceApps.title")}
      onClick={() =>
        setSearchParams(
          (prev) => {
            const next = new URLSearchParams(prev);
            next.set("apps", "1");
            return next;
          },
          { replace: true },
        )
      }
    >
      <Grid2X2 size={16} />
    </button>
  );
}

export function SessionApps({
  narrow,
  session,
  activeAppId,
  load,
  openDraft,
}: {
  narrow: boolean;
  session: LocalSessionSummary | null;
  activeAppId?: string;
  load: () => Promise<boolean>;
  openDraft: (workspaceId: string, draft: string, app: AppReference) => boolean;
}) {
  const { t } = useTranslation();
  const visible = useSessionVisible();
  const user = useCurrentUser();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(false);
  const requested = visible ? params.get("apps") : null;
  async function shareToChat(title: string, url: string) {
    if (!(await copyText(`${title}\n${url}`)))
      throw new Error(t("common.copyFailed"));
    message.success(t("workspaceApps.sharedToChatCopied"));
    setOpen(false);
    navigate("/chat");
  }
  return (
    <WorkspaceAppsHost
      api={workspaceAppsApi}
      visible={visible}
      activeAppId={activeAppId}
      narrow={narrow}
      open={Boolean(requested) || open}
      requestedId={requested && requested !== "1" ? requested : undefined}
      setOpen={(value) => {
        setOpen(value);
        if (!requested) return;
        const next = new URLSearchParams(params);
        next.delete("apps");
        setParams(next, { replace: true });
      }}
      runningWorkspace={
        session?.is_turn_active ? session.workspace_id : undefined
      }
      onShareToChat={user && navAllowed(user, "chat") ? shareToChat : undefined}
      onCompose={async (workspaceId, draft, app) => {
        if (!(await load()))
          throw new Error(t("workspaceApps.workspaceFailed"));
        if (!openDraft(workspaceId, draft, app))
          throw new Error(t("workspaceSessions.tabLimitReached"));
      }}
    />
  );
}
