import {
  memo,
  useEffect,
  useRef,
  useState,
  useCallback,
  useMemo,
  type CSSProperties,
  type ReactNode,
  type AnchorHTMLAttributes,
  type TableHTMLAttributes,
  type ImgHTMLAttributes,
} from "react";
import ReactMarkdown from "react-markdown";
import { markdownUrlTransform, resolveImageSrc } from "./mediaUrls";
import remarkGfm from "remark-gfm";
import { remarkCodexFileCitation } from "./remarkCodexFileCitation";
import type { PluggableList } from "unified";
import { useTranslation } from "react-i18next";
import cx from "classnames";
import { localSessionsApi } from "../../api/modules/localSessions";
import { workspacesApi } from "../../api/modules/workspaces";
import {
  AuthFileDownloadLink,
  isAuthDownloadHref,
} from "../AuthFileDownloadLink";
import { isShellLanguage } from "../../utils/shellCodeBlock";
import { copyText } from "../../utils/copyText";
import { loadMermaid } from "./mermaidLoader";
import { HighlightedCode } from "./syntaxHighlight";
import { useMathPlugins } from "./mathPlugins";
import { stabilizeStreamingMarkdown } from "./stabilizeStreamingMarkdown";
import styles from "./index.module.less";

/* ---- Mermaid block component ---- */
function MermaidBlock({ code }: { code: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [svg, setSvg] = useState<string>("");
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const trimmed = code.trim();
    if (!trimmed) return;

    const id = `mermaid-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;

    const cleanup = () => {
      // mermaid.render() inserts elements into the DOM on failure;
      // aggressively remove any leftover nodes it may have created.
      document.getElementById(id)?.remove();
      document.getElementById("d" + id)?.remove();
      // Mermaid v11 may create <style> or <svg> with the generated id
      document.querySelectorAll(`[id^="${id}"]`).forEach((el) => {
        if (!containerRef.current?.contains(el)) el.remove();
      });
    };

    (async () => {
      try {
        const mermaid = await loadMermaid();

        // Validate syntax first without rendering to DOM — this avoids
        // the visible error elements that mermaid.render() creates on failure.
        await mermaid.parse(trimmed);

        // Syntax is valid — now render. We need a temporary container in
        // the DOM for mermaid to render into.
        const tempContainer = document.createElement("div");
        tempContainer.id = id;
        tempContainer.style.position = "absolute";
        tempContainer.style.left = "-9999px";
        tempContainer.style.top = "-9999px";
        tempContainer.style.visibility = "hidden";
        document.body.appendChild(tempContainer);

        const { svg: rendered } = await mermaid.render(id, trimmed);
        if (!cancelled) {
          setSvg(rendered);
          setError(false);
        }
      } catch {
        if (!cancelled) {
          setError(true);
          setSvg("");
        }
      } finally {
        cleanup();
      }
    })();

    return () => {
      cancelled = true;
      cleanup();
    };
  }, [code]);

  if (error) {
    return (
      <pre className={styles.codeBlock}>
        <code>{code}</code>
      </pre>
    );
  }

  if (!svg) {
    return null;
  }

  return (
    <div
      ref={containerRef}
      className={styles.mermaidBlock}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

function resolveWorkspaceRelativePath(
  src: string,
  workspacePath?: string,
): string | null {
  if (!src) return null;
  if (
    /^https?:\/\//i.test(src) ||
    src.startsWith("data:") ||
    src.startsWith("blob:") ||
    src.startsWith("/api/")
  ) {
    return null;
  }
  let filePath = src.trim();
  if (filePath.startsWith("file://")) {
    try {
      filePath = decodeURIComponent(new URL(filePath).pathname);
    } catch {
      filePath = filePath.replace(/^file:\/\//, "");
    }
  } else {
    try {
      filePath = decodeURIComponent(filePath);
    } catch {
      // Keep raw string if it contains an incomplete percent escape.
    }
  }
  if (/[/\\]\.octop[/\\]workspace[/\\]/.test(filePath)) {
    return null;
  }
  const normalizedFile = filePath.replace(/\\/g, "/");
  const normalizedRoot = (workspacePath || "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "");
  if (normalizedRoot && normalizedFile.startsWith(`${normalizedRoot}/`)) {
    return normalizedFile.slice(normalizedRoot.length + 1);
  }
  if (!normalizedFile.startsWith("/") && !/^[a-zA-Z]:\//.test(normalizedFile)) {
    return normalizedFile.replace(/^\.\//, "");
  }
  return null;
}

/** Markdown image with automatic file:// and workspace-relative path resolution. */
function MarkdownImage({
  src,
  alt,
  workspaceId,
  workspacePath,
  sessionKey,
  node: _node,
  ...props
}: {
  src?: string;
  alt?: string;
  workspaceId?: string;
  workspacePath?: string;
  sessionKey?: string;
  node?: unknown;
} & ImgHTMLAttributes<HTMLImageElement>) {
  const rawSrc = src || "";
  const resolved = resolveImageSrc(rawSrc);
  const canResolveWorkspace = Boolean(workspaceId || sessionKey);
  const workspaceRelPath = useMemo(
    () =>
      canResolveWorkspace
        ? resolveWorkspaceRelativePath(rawSrc, workspacePath)
        : null,
    [canResolveWorkspace, rawSrc, workspacePath],
  );
  const [imgSrc, setImgSrc] = useState(workspaceRelPath ? "" : resolved);
  const failed = useRef(false);

  useEffect(() => {
    failed.current = false;
    if (!workspaceRelPath || !canResolveWorkspace) {
      setImgSrc(resolved);
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    const fetchBlob = async (): Promise<Blob> => {
      if (workspaceId && !workspaceId.startsWith("local-")) {
        try {
          return await workspacesApi.fetchFileBlob(
            workspaceId,
            workspaceRelPath,
            true,
          );
        } catch (err) {
          if (!sessionKey) throw err;
        }
      }
      if (sessionKey) {
        return localSessionsApi.fetchMediaBlob(sessionKey, workspaceRelPath);
      }
      throw new Error("No workspace or session key for image");
    };
    fetchBlob()
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setImgSrc(objectUrl);
      })
      .catch(() => {
        if (!cancelled) {
          failed.current = true;
          setImgSrc("");
        }
      });
    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [
    canResolveWorkspace,
    resolved,
    sessionKey,
    workspaceId,
    workspaceRelPath,
  ]);

  const handleError = useCallback(() => {
    if (failed.current) return;
    failed.current = true;
    // If the resolved URL also fails (e.g. image not in workspace), show alt text gracefully
    setImgSrc("");
  }, []);

  if (!imgSrc) {
    // Render a subtle placeholder instead of a broken image icon
    return (
      <span style={{ color: "var(--fn-text-tertiary, #999)", fontSize: 13 }}>
        [{alt || "image"}]
      </span>
    );
  }

  return (
    <img
      src={imgSrc}
      alt={alt}
      onError={handleError}
      style={{ maxWidth: "100%", borderRadius: 8 }}
      {...props}
    />
  );
}

function ShellRunButton({
  code,
  onRun,
  disabled,
  disabledTitle,
  label,
}: {
  code: string;
  onRun?: (code: string) => void;
  disabled?: boolean;
  disabledTitle?: string;
  label: string;
}) {
  if (!onRun) return null;
  return (
    <button
      type="button"
      className={styles.codeRunBtn}
      onClick={() => onRun(code)}
      disabled={disabled}
      title={disabled ? disabledTitle : label}
    >
      {label}
    </button>
  );
}

/* ---- Copy button for code blocks ---- */
function CodeCopyButton({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const ok = await copyText(code);
    if (!ok) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <button className={styles.codeCopyBtn} onClick={handleCopy} title="Copy">
      {copied ? "✓" : "⎘"}
    </button>
  );
}

/* ---- Detect dark mode ---- */
function useIsDark() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const mql = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mql) return;
    setDark(mql.matches);
    const handler = (e: MediaQueryListEvent) => setDark(e.matches);
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, []);
  return dark;
}

/* ---- Main Markdown component ---- */
export interface MarkdownProps {
  content: string;
  className?: string;
  style?: CSSProperties;
  /** When true, mermaid blocks render as source code to avoid parse errors on incomplete content */
  isStreaming?: boolean;
  /** Run shell code blocks in the active terminal */
  onRunShellCommand?: (code: string) => void;
  shellCommandDisabled?: boolean;
  shellCommandDisabledTitle?: string;
  shellCommandLabel?: string;
  /** Optional caller-supplied remark plugins (e.g. domain citation pills). */
  extraRemarkPlugins?: PluggableList;
  /** Optional custom link renderer; return null to fall back to default <a> behavior. */
  renderCustomLink?: (href: string, children: ReactNode) => ReactNode | null;
  /** Optional workspace id/path/sessionKey for rendering workspace-relative images via authenticated blob fetch. */
  workspaceId?: string;
  workspacePath?: string;
  sessionKey?: string;
}

const Markdown = memo(function Markdown({
  content,
  className,
  style,
  isStreaming,
  onRunShellCommand,
  shellCommandDisabled,
  shellCommandDisabledTitle,
  shellCommandLabel,
  extraRemarkPlugins,
  renderCustomLink,
  workspaceId,
  workspacePath,
  sessionKey,
}: MarkdownProps) {
  const isDark = useIsDark();
  const { t } = useTranslation();
  const runLabel = shellCommandLabel ?? t("terminal.ai.execBtn");
  const renderContent = useMemo(
    () => (isStreaming ? stabilizeStreamingMarkdown(content) : content),
    [content, isStreaming],
  );
  const { remarkPlugins: mathRemark, rehypePlugins: mathRehype } =
    useMathPlugins(renderContent);
  const remarkPlugins = useMemo(
    () =>
      extraRemarkPlugins?.length
        ? [
            remarkGfm,
            remarkCodexFileCitation,
            ...mathRemark,
            ...extraRemarkPlugins,
          ]
        : [remarkGfm, remarkCodexFileCitation, ...mathRemark],
    [mathRemark, extraRemarkPlugins],
  );
  const rehypePlugins = useMemo(() => [...mathRehype], [mathRehype]);
  const components = useMemo(
    () => ({
      code(
        codeProps: React.ComponentPropsWithoutRef<"code"> & {
          className?: string;
        },
      ) {
        const { className: codeClassName, children, ...props } = codeProps;
        const match = /language-(\w+)/.exec(codeClassName || "");
        const codeString = String(children).replace(/\n$/, "");

        // Mermaid blocks — show source code while streaming to avoid parse errors
        if (match && match[1] === "mermaid") {
          if (isStreaming) {
            return (
              <div className={styles.codeBlockWrapper}>
                <div className={styles.codeBlockHeader}>
                  <span className={styles.codeBlockLang}>mermaid</span>
                  <CodeCopyButton code={codeString} />
                </div>
                <HighlightedCode
                  language="text"
                  code={codeString}
                  isDark={isDark}
                  plain
                />
              </div>
            );
          }
          return <MermaidBlock code={codeString} />;
        }

        // Fenced code blocks with language
        if (match) {
          const shellLang = isShellLanguage(match[1]);
          return (
            <div className={styles.codeBlockWrapper}>
              <div className={styles.codeBlockHeader}>
                <span className={styles.codeBlockLang}>{match[1]}</span>
                <div className={styles.codeBlockActions}>
                  {shellLang && (
                    <ShellRunButton
                      code={codeString}
                      onRun={onRunShellCommand}
                      disabled={shellCommandDisabled}
                      disabledTitle={shellCommandDisabledTitle}
                      label={runLabel}
                    />
                  )}
                  <CodeCopyButton code={codeString} />
                </div>
              </div>
              <HighlightedCode
                language={match[1]}
                code={codeString}
                isDark={isDark}
                plain={!!isStreaming}
              />
            </div>
          );
        }

        // Fenced code blocks without language
        if (
          "node" in props &&
          (props as Record<string, unknown>).node &&
          codeString.includes("\n")
        ) {
          return (
            <div className={styles.codeBlockWrapper}>
              <div className={styles.codeBlockHeader}>
                <span className={styles.codeBlockLang}>text</span>
                <CodeCopyButton code={codeString} />
              </div>
              <HighlightedCode
                language="text"
                code={codeString}
                isDark={isDark}
                plain={!!isStreaming}
              />
            </div>
          );
        }

        // Inline code
        return (
          <code className={styles.inlineCode} {...props}>
            {children}
          </code>
        );
      },

      // Table styling
      table({
        children,
        ...props
      }: {
        children?: ReactNode;
      } & TableHTMLAttributes<HTMLTableElement>) {
        return (
          <div className={styles.tableWrapper}>
            <table {...props}>{children}</table>
          </div>
        );
      },

      // Auth-required workspace downloads use blob fetch; other links open
      // in a new tab (JWT lives in Authorization, not the browser navigation).
      a({
        children,
        href,
        node: _node,
        ...props
      }: {
        children?: ReactNode;
        href?: string;
        node?: unknown;
      } & AnchorHTMLAttributes<HTMLAnchorElement>) {
        if (href && renderCustomLink) {
          const custom = renderCustomLink(href, children);
          if (custom !== null) {
            return custom;
          }
        }
        if (isAuthDownloadHref(href)) {
          return (
            <AuthFileDownloadLink url={href!} style={{ color: "inherit" }}>
              {children}
            </AuthFileDownloadLink>
          );
        }
        return (
          <a href={href} target="_blank" rel="noreferrer" {...props}>
            {children}
          </a>
        );
      },

      // Images: convert file:// and workspace-relative paths to accessible URLs
      img({
        src,
        alt,
        ...props
      }: {
        src?: string;
        alt?: string;
        node?: unknown;
      } & ImgHTMLAttributes<HTMLImageElement>) {
        return (
          <MarkdownImage
            src={src}
            alt={alt}
            workspaceId={workspaceId}
            workspacePath={workspacePath}
            sessionKey={sessionKey}
            {...props}
          />
        );
      },
    }),
    [
      isDark,
      isStreaming,
      onRunShellCommand,
      renderCustomLink,
      runLabel,
      sessionKey,
      shellCommandDisabled,
      shellCommandDisabledTitle,
      workspaceId,
      workspacePath,
    ],
  );

  return (
    <div
      className={cx(
        styles.markdownBody,
        isStreaming && styles.markdownStreaming,
        className,
      )}
      style={style}
    >
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        urlTransform={markdownUrlTransform}
        components={components}
      >
        {renderContent}
      </ReactMarkdown>
    </div>
  );
});

export default Markdown;
