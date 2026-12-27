import { useSessionVisible } from "./sessionVisibility";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import type { LocalSessionSummary } from "../../api/modules/localSessions";
import type { AppReference } from "../../api/modules/workspaceApps";
import { useSessionPanes } from "./useSessionPanes";

export function useSessionNavigation(
  sessions: LocalSessionSummary[],
  defaultKey: string | null,
  narrow: boolean,
) {
  const visible = useSessionVisible();
  const navigate = useNavigate();
  const fromList = useLocation().state?.fromSessionList === true;
  const {
    sessionKey: routeSessionKey,
    agentId: routeAgentId,
    threadId: routeThreadId,
  } = useParams();
  // React Router already decoded the path parameters.
  const routeKey =
    routeSessionKey ??
    (routeAgentId ? `oteam:${routeAgentId}:${routeThreadId ?? ""}` : null);
  const state = useSessionPanes(routeKey);
  const { activePane, openSessionInActivePane, syncPaneKeys } = state;
  const [mobileDetailOpen, setMobileDetailOpen] = useState(Boolean(routeKey));
  const previousRoute = useRef(routeKey);
  const [searchParams, setSearchParams] = useSearchParams();
  const { openNewInPane } = state;

  useEffect(() => {
    if (!visible || searchParams.get("create") !== "1") return;
    openNewInPane(searchParams.get("workspace"), {
      newTab: true,
      fallbackPrimaryKey: defaultKey,
    });
    setMobileDetailOpen(true);
    const next = new URLSearchParams(searchParams);
    next.delete("create");
    next.delete("workspace");
    setSearchParams(next, { replace: true });
  }, [visible, defaultKey, openNewInPane, searchParams, setSearchParams]);

  useLayoutEffect(() => {
    const aliases = new Map<string, string>();
    for (const item of sessions) {
      if (item.pending_session_key)
        aliases.set(item.pending_session_key, item.session_key);
    }
    syncPaneKeys(defaultKey, aliases);
  }, [sessions, defaultKey, syncPaneKeys]);

  useEffect(() => {
    if (!visible) return;
    // A link from embedded chat (including a fork or a new thread) wins
    // over the pane that rendered before this location change.
    if (previousRoute.current !== routeKey) {
      previousRoute.current = routeKey;
      if (routeKey) {
        if (activePane.sessionKey !== routeKey)
          openSessionInActivePane(routeKey);
        setMobileDetailOpen(true);
      } else if (activePane.mode !== "new") {
        setMobileDetailOpen(false);
      }
      return;
    }
    const key = activePane.sessionKey;
    if ((!mobileDetailOpen && (narrow || !routeKey)) || key === routeKey)
      return;
    if (!key && activePane.mode === "session") return;
    const target = key ? `/sessions/s/${encodeURIComponent(key)}` : "/sessions";
    // A phone hides the list in detail mode. Preserve that entry for system Back.
    const enteringDetail = narrow && !routeKey && Boolean(key);
    navigate(target, {
      replace: !enteringDetail,
      state: enteringDetail || fromList ? { fromSessionList: true } : null,
    });
  }, [
    visible,
    activePane,
    routeKey,
    mobileDetailOpen,
    narrow,
    fromList,
    navigate,
    openSessionInActivePane,
  ]);

  const backToList = () => {
    setMobileDetailOpen(false);
    if (fromList) navigate(-1);
    else navigate("/sessions", { replace: true });
  };
  const openDraft = (workspaceId: string, draft: string, app: AppReference) => {
    if (!state.openDraftInPane(workspaceId, draft, app, defaultKey))
      return false;
    setMobileDetailOpen(true);
    return true;
  };
  return {
    ...state,
    openDraft,
    mobileDetailOpen,
    setMobileDetailOpen,
    backToList,
    routeSessionKey,
    routeAgentId,
    routeThreadId,
  };
}
