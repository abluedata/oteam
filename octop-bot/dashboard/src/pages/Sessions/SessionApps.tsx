import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import type { LocalSessionSummary } from "../../api/modules/localSessions";
import type { AppReference } from "../../api/modules/workspaceApps";
import { workspaceAppsApi } from "../../api/modules/workspaceAppsClient";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useIsMobile } from "../../hooks/useIsMobile";
import { message } from "../../utils/antdMessage";
import { copyText } from "../../utils/copyText";
import { navAllowed } from "../../utils/permissions";
import { AppFeatureIcon } from "../WorkspaceApps/AppFeatureIcon";
import {
  consumeWorkspaceAppComposeToken,
  type WorkspaceAppComposeState,
} from "../WorkspaceApps/appComposeHandoff";
import { WorkspaceAppsHost } from "../WorkspaceApps/WorkspaceAppsHost";
import { useSessionVisible } from "./sessionVisibility";
import styles from "./Sessions.module.less";

export function MobileAppButton() {
  const narrow = useIsMobile();
  const { t } = useTranslation();
  const [params, setSearchParams] = useSearchParams();
  if (!narrow) return null;
  return (
    <button
      type="button"
      className={styles.iconBtn}
      aria-label={t("workspaceApps.title")}
      aria-haspopup="dialog"
      aria-expanded={params.get("apps") === "1"}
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
      <AppFeatureIcon size={16} />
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
  const location = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(false);
  const [draftPreview, setDraftPreview] = useState<{
    id: string;
    key: number;
  }>();
  const previewSeq = useRef(0);
  const mountedRef = useRef(true);
  const loadRef = useRef(load);
  const openDraftRef = useRef(openDraft);
  const tRef = useRef(t);
  loadRef.current = load;
  openDraftRef.current = openDraft;
  tRef.current = t;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const composeReq = (location.state as WorkspaceAppComposeState | null)
    ?.workspaceAppCompose;

  useEffect(() => {
    if (!visible || !composeReq) return;
    if (!consumeWorkspaceAppComposeToken(composeReq.token)) return;
    // Strip router state immediately so refreshing /sessions never replays this draft.
    navigate(`${location.pathname}${location.search}`, {
      replace: true,
      state: null,
    });
    void (async () => {
      const loaded = await loadRef.current();
      if (!mountedRef.current) return;
      if (!loaded) {
        message.error(tRef.current("workspaceApps.workspaceFailed"));
        return;
      }
      if (
        !openDraftRef.current(
          composeReq.workspaceId,
          composeReq.draft,
          composeReq.app,
        )
      ) {
        message.info(tRef.current("workspaceSessions.tabLimitReached"));
        return;
      }
      if (!narrow && composeReq.openPreview) {
        setDraftPreview({
          id: composeReq.app.id,
          key: ++previewSeq.current,
        });
      }
    })();
  }, [
    visible,
    composeReq,
    narrow,
    location.pathname,
    location.search,
    navigate,
  ]);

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
      draftPreviewRequest={draftPreview}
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
