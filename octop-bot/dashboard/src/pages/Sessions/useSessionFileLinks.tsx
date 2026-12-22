import { LocalFileMenu } from "../../components/LocalFileMenu";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Alert, Drawer, Spin } from "antd";
import { Globe } from "lucide-react";
import { useTranslation } from "react-i18next";
import { localSessionsApi } from "../../api/modules/localSessions";
import CodePreview from "../../components/CodePreview";
import { probeWorkspaceTextBlob } from "../Workspaces/workspaceCache";
import { openSessionWorkspaceLink } from "./sessionWorkspaceLinkNavigation";
import { parseSessionFileLink } from "./sessionFileLink";
import { fileTreeIcon } from "../../utils/fileTreeIcon";

type FileLink = NonNullable<ReturnType<typeof parseSessionFileLink>>;
const DocumentPreviewCore = lazy(
  () => import("../../components/DocumentPreviewCore"),
);

export function useSessionFileLinks(
  sessionKey?: string | null,
  workspacePath?: string,
) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<FileLink | null>(null);
  const [text, setText] = useState("");
  const [pdfBlob, setPdfBlob] = useState<Blob | null>(null);
  const fetchPdfBlob = useCallback(async () => pdfBlob!, [pdfBlob]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef(0);
  const close = useCallback(() => {
    requestId.current += 1;
    setSelected(null);
  }, []);
  useEffect(() => {
    close();
    return () => {
      requestId.current += 1;
    };
  }, [close, sessionKey, workspacePath]);

  const open = useCallback(
    async (file: FileLink) => {
      const id = ++requestId.current;
      setSelected(file);
      setText("");
      setPdfBlob(null);
      setError("");
      setLoading(true);
      try {
        if (file.relativePath === null) {
          setError(
            t(
              "workspaceSessions.fileOutsideWorkspace",
              "该文件不在当前会话工作区内，无法预览。",
            ),
          );
          return;
        }
        if (!sessionKey) return;
        const blob = await localSessionsApi.fetchMediaBlob(
          sessionKey,
          file.relativePath,
        );
        if (id !== requestId.current) return;
        if (/\.pdf$/i.test(file.path) || blob.type === "application/pdf") {
          setPdfBlob(blob);
          return;
        }
        const result = await probeWorkspaceTextBlob(blob);
        if (id !== requestId.current) return;
        if (result.isBinary)
          setError(
            t("workspace.binaryHint", "该文件可能是二进制内容，请使用下载获取"),
          );
        else setText(result.text);
      } catch {
        if (id === requestId.current)
          setError(
            t(
              "workspaceSessions.filePreviewFailed",
              "无法读取该文件，请检查路径和访问权限。",
            ),
          );
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    },
    [sessionKey, t],
  );

  const renderLink = useCallback(
    (href: string, children: ReactNode) => {
      if (/^https?:\/\//i.test(href))
        return (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
          >
            <Globe size={13} style={{ flexShrink: 0, opacity: 0.72 }} />
            <span>{children}</span>
          </a>
        );
      const file = parseSessionFileLink(href, workspacePath);
      if (!file || !sessionKey) return null;
      return (
        <LocalFileMenu path={file.path} root={workspacePath}>
          <a
            href={href}
            title={file.path}
            style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
            onClick={(event) => {
              event.preventDefault();
              if (!openSessionWorkspaceLink(sessionKey, file)) void open(file);
            }}
          >
            <span style={{ display: "inline-flex", flexShrink: 0 }}>
              {fileTreeIcon(file.path, 14)}
            </span>
            <span>{children}</span>
          </a>
        </LocalFileMenu>
      );
    },
    [open, sessionKey, workspacePath],
  );

  const preview = (
    <Drawer
      open={selected !== null}
      onClose={close}
      title={selected?.path}
      width="min(900px, 95vw)"
      destroyOnClose
    >
      {loading ? (
        <Spin />
      ) : error ? (
        <Alert type="error" showIcon message={error} />
      ) : selected && pdfBlob ? (
        <Suspense fallback={<Spin />}>
          <DocumentPreviewCore
            key={`${sessionKey}:${selected.path}`}
            kind="pdf"
            filename={selected.path.split("/").pop() || selected.path}
            fetchBlob={fetchPdfBlob}
          />
        </Suspense>
      ) : selected ? (
        <CodePreview
          key={`${sessionKey}:${selected.path}`}
          path={selected.path}
          value={text}
          highlightRange={selected.highlightRange}
          height="100%"
        />
      ) : null}
    </Drawer>
  );
  return { renderLink, preview };
}
