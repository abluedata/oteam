import { lazy, Suspense, type RefObject, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Spin, Segmented } from "antd";
import Markdown from "../../components/Markdown/LazyMarkdown";
import CodeEditor from "../Agent/Workspace/components/CodeEditor";
import styles from "./stage.module.less";

const WorkspaceMarkdown = lazy(() => import("./WorkspaceMarkdown"));

interface Props {
  path: string;
  text: string;
  saving: boolean;
  change?: (value: string) => void;
  zoom: number;
  source: boolean;
  document: boolean;
  readerRef: RefObject<HTMLDivElement>;
  searchTrigger: number;
  highlightRange?: { startLine: number; endLine: number } | null;
}

export default function WorkspaceTextPane({
  path,
  text,
  saving,
  change,
  zoom,
  source,
  document,
  readerRef,
  searchTrigger,
  highlightRange,
}: Props) {
  return (
    <>
      {source && (
        <div className={styles.readerFill}>
          <CodeEditor
            path={path}
            value={text}
            readOnly={!change || saving}
            onChange={change}
            zoom={zoom}
            searchTrigger={searchTrigger}
            highlightRange={highlightRange}
          />
        </div>
      )}
      {document && (
        <div
          className={styles.readerScroll + " " + styles.documentScroll}
          ref={readerRef}
        >
          <article
            className={styles.markdownArticle}
            style={{ "--document-zoom": zoom / 100 } as CSSProperties}
          >
            {change && !source ? (
              <Suspense fallback={<Spin />}>
                <WorkspaceMarkdown
                  text={text}
                  saving={saving}
                  onChange={change}
                />
              </Suspense>
            ) : (
              <Markdown content={text} />
            )}
          </article>
        </div>
      )}
    </>
  );
}

type Mode = "document" | "source" | "split";
export function MarkdownMode({
  editable,
  mode,
  onChange,
}: {
  editable: boolean;
  mode: Mode;
  onChange: (mode: Mode) => void;
}) {
  const { t } = useTranslation();
  return (
    <Segmented<Mode>
      size="small"
      value={mode}
      options={[
        {
          label: t(editable ? "workspace.documentMode" : "common.preview"),
          value: "document",
        },
        { label: t("workspace.source"), value: "source" },
        { label: t("workspace.splitMode"), value: "split" },
      ]}
      onChange={onChange}
    />
  );
}
