import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  AppPage,
  WorkspaceAppsApi,
} from "../../api/modules/workspaceApps";
import { bridge } from "./appSdk";
import styles from "./viewer.module.less";

// In rapid-open tests, taps still hit the outer frame up to 111 ms after
// mounting. Use elapsed paint time so high-refresh displays get the same guard.
const frameWarmupMs = 120;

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
  onDirty,
}: {
  page: AppPage;
  api?: WorkspaceAppsApi;
  appId?: string;
  ask?: (prompt: string) => Promise<string>;
  onDirty?: (dirty: boolean, text?: string) => void;
}) {
  const { t } = useTranslation();
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [missed, setMissed] = useState(false);
  const dismiss = useRef(0);
  const paint = useRef(0);
  const storage = Boolean(api && appId);
  useLayoutEffect(() => {
    setReady(false);
    setMissed(false);
    return () => {
      cancelAnimationFrame(paint.current);
      window.clearTimeout(dismiss.current);
    };
  }, [page.html, storage]);

  function frameClicked() {
    // Clicks inside a document never bubble to its iframe element. If the
    // browser hit the frame itself, only notify the user. Never resend.
    if (!ready) return;
    setMissed(true);
    window.clearTimeout(dismiss.current);
    dismiss.current = window.setTimeout(() => setMissed(false), 5000);
  }

  function loaded() {
    cancelAnimationFrame(paint.current);
    paint.current = requestAnimationFrame((firstPaint) => {
      const reveal = (now: number) => {
        if (now - firstPaint >= frameWarmupMs) setReady(true);
        else paint.current = requestAnimationFrame(reveal);
      };
      paint.current = requestAnimationFrame(reveal);
    });
  }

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
              onDirty,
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
      onDirty?.(false);
    };
  }, [api, appId, page.html, page.version, ask, onDirty]);
  return (
    <div className={styles.frame} aria-busy={!ready}>
      <iframe
        ref={frame}
        title={page.title}
        tabIndex={ready ? undefined : -1}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={appDocument(page.html, storage)}
        onLoad={loaded}
        onClick={frameClicked}
      />
      {!ready && (
        <div className={styles.loading} role="status">
          {t("workspaceApps.loading")}
        </div>
      )}
      {ready && missed && (
        <div className={styles.missedClick} role="status">
          {t("workspaceApps.missedClick")}
        </div>
      )}
    </div>
  );
}
