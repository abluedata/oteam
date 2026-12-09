import type { RefObject } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button } from "antd";
import Markdown from "../../../../components/Markdown/LazyMarkdown";
import styles from "../index.module.less";
import {
  describeHtmlEntryNotice,
  inspectHtmlPreview,
  isolateHtmlPreview,
} from "./htmlPreviewDoc";

/**
 * Rich preview kinds — documents that benefit from rendered view.
 * Source-code files (``.py`` / ``.js`` / ``.json`` / …) intentionally stay on
 * plain source mode: Prism/JSON-tree previews reflow heavily on panel resize.
 */
export type PreviewKind = "markdown" | "html";

export function getPreviewKind(path: string): PreviewKind | null {
  const ext = path.split(".").pop()?.toLowerCase();
  if (ext === "md" || ext === "markdown") return "markdown";
  if (ext === "html" || ext === "htm") return "html";
  return null;
}

/** Whether the file should open in preview (vs source) by default. */
export function defaultPreviewMode(path: string): boolean {
  return getPreviewKind(path) !== null;
}

/** Preview kinds that need a flex-filled host (e.g. iframe) rather than scrollable text. */
export function previewNeedsFillLayout(kind: PreviewKind | null): boolean {
  return kind === "html";
}

function useDockResizing(elRef: RefObject<HTMLElement | null>): boolean {
  const [resizing, setResizing] = useState(false);
  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const panel = el.closest("[data-dock-panel]");
    if (!panel) return;
    const sync = () =>
      setResizing(panel.getAttribute("data-dock-resizing") === "1");
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(panel, {
      attributes: true,
      attributeFilter: ["data-dock-resizing"],
    });
    return () => mo.disconnect();
  }, [elRef]);
  return resizing;
}

/**
 * During dock resize, freeze a DOM snapshot so markdown does not reflow (jank)
 * and the panel does not flash blank (unmount).
 */
function MarkdownPreview({ content }: { content: string }) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const liveRef = useRef<HTMLDivElement | null>(null);
  const freezeHtmlRef = useRef("");
  const heightRef = useRef(0);
  const widthRef = useRef(0);
  const [frozenHtml, setFrozenHtml] = useState<string | null>(null);
  const resizing = useDockResizing(wrapRef);

  useEffect(() => {
    if (resizing) {
      const live = liveRef.current;
      if (live && frozenHtml === null) {
        heightRef.current = live.offsetHeight;
        widthRef.current = live.offsetWidth;
        freezeHtmlRef.current = live.innerHTML;
        setFrozenHtml(freezeHtmlRef.current);
      }
      return;
    }
    if (frozenHtml !== null) {
      setFrozenHtml(null);
    }
  }, [resizing, frozenHtml]);

  return (
    <div
      ref={wrapRef}
      className={styles.markdownPreviewHost}
      style={
        frozenHtml !== null
          ? {
              minHeight: heightRef.current || undefined,
              height: heightRef.current || undefined,
              overflow: "hidden",
              position: "relative",
            }
          : { position: "relative" }
      }
    >
      {frozenHtml !== null && (
        <div
          className={styles.markdownPreview}
          style={{
            pointerEvents: "none",
            width: widthRef.current || undefined,
          }}
          dangerouslySetInnerHTML={{ __html: frozenHtml }}
          aria-hidden
        />
      )}
      <div
        ref={liveRef}
        style={frozenHtml !== null ? { display: "none" } : undefined}
      >
        <Markdown content={content} className={styles.markdownPreview} />
      </div>
    </div>
  );
}

function HtmlSandboxPreview({
  content,
  onNavigateLink,
  onSwitchToSource,
}: {
  content: string;
  onNavigateLink?: (href: string) => void;
  onSwitchToSource?: () => void;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const navRef = useRef(onNavigateLink);
  navRef.current = onNavigateLink;

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const win = iframeRef.current?.contentWindow;
      if (!win || event.source !== win) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== "object") return;
      if (data.__IFRAME_READY__ === true) {
        try {
          win.postMessage({ __ALLOW_IFRAME__: true }, "*");
        } catch {
          // ignore sandbox postMessage errors
        }
        return;
      }
      if (
        data.__OCTOP_PREVIEW_NAV__ === true &&
        typeof data.href === "string" &&
        data.href.trim()
      ) {
        navRef.current?.(data.href.trim());
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const inspection = useMemo(() => inspectHtmlPreview(content), [content]);
  const srcDoc = useMemo(() => isolateHtmlPreview(content), [content]);

  // Render in a sandboxed iframe with an opaque origin (no
  // ``allow-same-origin``) so the previewed markup cannot reach our
  // cookies, JWT, or parent DOM. Scripts run in that isolated origin only.
  const frame = (
    <iframe
      ref={iframeRef}
      title="HTML preview"
      className={styles.htmlFrame}
      srcDoc={srcDoc}
      sandbox="allow-scripts allow-popups allow-forms"
    />
  );

  if (!inspection.autoSourceMode) {
    return frame;
  }

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        minHeight: 0,
        width: "100%",
        height: "100%",
      }}
    >
      <Alert
        type="info"
        showIcon
        banner
        message={describeHtmlEntryNotice(inspection, true)}
        action={
          onSwitchToSource ? (
            <Button size="small" type="link" onClick={onSwitchToSource}>
              查看源码
            </Button>
          ) : undefined
        }
      />
      {frame}
    </div>
  );
}

export default function FilePreview({
  kind,
  content,
  onNavigateLink,
  onSwitchToSource,
}: {
  kind: PreviewKind;
  content: string;
  onNavigateLink?: (href: string) => void;
  onSwitchToSource?: () => void;
}) {
  switch (kind) {
    case "markdown":
      return <MarkdownPreview content={content} />;
    case "html":
      return (
        <HtmlSandboxPreview
          content={content}
          onNavigateLink={onNavigateLink}
          onSwitchToSource={onSwitchToSource}
        />
      );
    default:
      return null;
  }
}
