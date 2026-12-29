import { useLayoutEffect, useRef } from "react";
import type {
  AppPage,
  WorkspaceAppsApi,
} from "../../api/modules/workspaceApps";
import { bridge } from "./appSdk";
import styles from "./viewer.module.less";

const policy = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

export function appDocument(html: string, storage: boolean) {
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer">${
    storage ? bridge : ""
  }${html.replace(/^\s*<!doctype html>/i, "")}`;
}

export function AppFrame({
  page,
  api,
  appId,
  ask,
}: {
  page: AppPage;
  api?: WorkspaceAppsApi;
  appId?: string;
  ask?: (prompt: string) => Promise<string>;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => {
    if (!api || !appId) return;
    let port: MessagePort | undefined;
    let disconnect: (() => void) | undefined;
    const connect = (event: MessageEvent) => {
      if (
        port ||
        event.source !== frame.current?.contentWindow ||
        event.origin !== "null" ||
        event.data !== "oteam:app-ready" ||
        event.ports.length !== 1
      )
        return;
      const channel = event.ports[0];
      port = channel;
      void import("./appTools")
        .then(({ connectAppTools }) => {
          if (port === channel) {
            disconnect = connectAppTools(
              channel,
              api,
              appId,
              page.version,
              ask ?? (() => Promise.reject()),
            );
          }
        })
        .catch(() => channel.close());
    };
    window.addEventListener("message", connect);
    return () => {
      window.removeEventListener("message", connect);
      disconnect?.();
      port?.close();
      port = undefined;
    };
  }, [api, appId, page.html, page.version, ask]);
  return (
    <iframe
      ref={frame}
      title={page.title}
      className={styles.frame}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={appDocument(page.html, Boolean(api && appId))}
    />
  );
}
