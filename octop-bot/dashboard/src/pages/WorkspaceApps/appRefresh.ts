import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AppPage,
  WorkspaceApp,
  WorkspaceAppsApi,
} from "../../api/modules/workspaceApps";
import type { AppMode } from "./WorkspaceAppsHost";

export function startVersion(app: WorkspaceApp, mode: AppMode) {
  if (mode === "draft" || mode === "submit") return 0;
  if (!app.mine && app.pending_version && (!app.version || mode === "manage"))
    return app.pending_version;
  return !app.version || app.paused ? 0 : undefined;
}

export function responseStatus(error: unknown) {
  return error && typeof error === "object" && "status" in error
    ? Number(error.status)
    : 0;
}

export function accessExpired(error: unknown) {
  return [401, 403, 404, 409].includes(responseStatus(error));
}

export function usePendingEdits(
  dirty: boolean,
  onDirty: (dirty: boolean) => void,
) {
  useEffect(() => {
    onDirty(dirty);
    if (!dirty) return;
    function beforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [onDirty, dirty]);
}

// Keep only the text the document explicitly supplied, in this viewer's
// memory. Never pass unsubmitted input to the next version's scripts.
export function useFrameAccess(
  api: WorkspaceAppsApi,
  id: string,
  page: AppPage | undefined,
  active: boolean,
  cancel: () => void,
  onDirty: (dirty: boolean) => void,
  onDenied: (error: unknown) => void,
) {
  const draft = useRef<string>();
  const [recovery, setRecovery] = useState<{
    page: AppPage;
    text: string;
    version: number;
  }>();
  const frameDirty = useCallback(
    (dirty: boolean, text?: string) => {
      draft.current = dirty ? text : undefined;
      onDirty(dirty);
    },
    [onDirty],
  );
  useEffect(() => {
    setRecovery(undefined);
    draft.current = undefined;
  }, [page]);
  const current = recovery?.page === page ? recovery : undefined;
  useEffect(() => {
    if (!active || !page?.version || page.template === "tracker") return;
    const version = current?.version ?? page.version;
    return observeApp(
      async (obsolete) => {
        try {
          const status = await api.check(id, version);
          if (!obsolete() && !status.agent) cancel();
        } catch (error) {
          if (obsolete() || responseStatus(error) !== 409) throw error;
          cancel();
          if (!current && !draft.current) throw error;
          // A pause can also return 409. Recheck live access before keeping
          // any input and continue checking it while the copy is displayed.
          const next = await api.page(id);
          if (obsolete()) return;
          const text = current?.text ?? draft.current;
          if (!text || next.version === version) throw error;
          setRecovery({ page, text, version: next.version });
        }
      },
      (error) => {
        if (!accessExpired(error)) return true;
        cancel();
        setRecovery(undefined);
        onDenied(error);
        return false;
      },
    );
  }, [api, id, active, page, current, cancel, onDenied]);
  return { recovery: current, frameDirty };
}

// One check per active document. A response from a previous visit must not
// replace a newer permission decision, even when requests complete out of order.
export function observeApp(
  read: (obsolete: () => boolean) => Promise<void>,
  retry: (error: unknown) => boolean,
  onOffline?: () => void,
) {
  let timer: number;
  let generation = 0;
  async function check() {
    window.clearTimeout(timer);
    const turn = ++generation;
    if (document.hidden) return;
    const obsolete = () => generation !== turn;
    try {
      await read(obsolete);
    } catch (error) {
      if (obsolete() || !retry(error)) return;
    }
    if (!obsolete()) timer = window.setTimeout(check, 10000);
  }
  document.addEventListener("visibilitychange", check);
  window.addEventListener("online", check);
  if (onOffline) window.addEventListener("offline", onOffline);
  void check();
  return () => {
    generation++;
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", check);
    window.removeEventListener("online", check);
    if (onOffline) window.removeEventListener("offline", onOffline);
  };
}
