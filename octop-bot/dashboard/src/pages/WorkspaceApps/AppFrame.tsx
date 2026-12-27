import { useLayoutEffect, useRef } from "react";
import type {
  AppPage,
  WorkspaceAppsApi,
} from "../../api/modules/workspaceApps";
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

// Only the original document receives this port. A frame navigation does not
// hand the next document the user's data or an authenticated HTTP client.
const bridge = `<script>
(() => {
  const channel = new MessageChannel();
  const pending = new Map();
  let serial = 0;
  channel.port1.onmessage = ({data}) => {
    const call = pending.get(data.id);
    if (!call) return;
    pending.delete(data.id);
    if (!data.ok) call.reject(new Error("storage"));
    else call.resolve(data.value);
  };
  function request(op, value) {
    return new Promise((resolve, reject) => {
      const id = ++serial;
      channel.port1.postMessage({ id, op, value });
      pending.set(id, {resolve, reject});
    });
  }
  window.oteam = Object.freeze({
    load: () => request("load"),
    save: value => request("save", value)
  });
  parent.postMessage("oteam:app-ready", "*", [channel.port2]);
})();
</script>`;

export function appDocument(html: string, storage: boolean) {
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer">${
    storage ? bridge : ""
  }${html.replace(/^\s*<!doctype html>/i, "")}`;
}

export function AppFrame({
  page,
  api,
  appId,
}: {
  page: AppPage;
  api?: WorkspaceAppsApi;
  appId?: string;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => {
    if (!api || !appId) return;
    let port: MessagePort | undefined;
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
      channel.onmessage = async ({ data }) => {
        const id = data?.id;
        if (!Number.isSafeInteger(id)) return;
        try {
          if (data.op === "load") {
            const { content } = await api.readData(appId);
            channel.postMessage({
              id,
              ok: true,
              value: content ? JSON.parse(content) : null,
            });
          } else if (data.op === "save") {
            const content = JSON.stringify(data.value);
            if (
              content === undefined ||
              new TextEncoder().encode(content).length > 65536
            )
              throw new Error("size");
            await api.saveData(appId, content);
            channel.postMessage({ id, ok: true });
          }
        } catch {
          channel.postMessage({ id, ok: false });
        }
      };
    };
    window.addEventListener("message", connect);
    return () => {
      window.removeEventListener("message", connect);
      port?.close();
    };
  }, [api, appId, page.html]);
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
