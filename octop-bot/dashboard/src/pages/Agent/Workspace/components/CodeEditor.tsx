/**
 * CodeEditor — Monaco-based IDE editor for workspace text/code files.
 *
 * Lazy-loads the editor so Monaco is fetched only when a user edits a
 * file. The full ``min/vs`` tree, including workers, is served from this
 * origin at ``/monaco/vs``. Language comes from ``getEditorLanguage``.
 *
 * While an ancestor dock panel has ``data-dock-resizing``, automaticLayout
 * is paused so popup/right-panel resize stays smooth; layout() runs once
 * when resizing ends.
 */

import {
  type CSSProperties,
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Spin } from "antd";
import {
  buildMonacoTheme,
  useCodeTypography,
  useCodeTheme,
  CODE_THEME_OPTIONS,
  PALETTES,
} from "@/components/codePreviewThemes";
import type { BeforeMount, OnMount } from "@monaco-editor/react";
import { useTheme } from "../../../../context/ThemeContext";
import { getEditorLanguage } from "../utils/editorLanguage";
import styles from "../index.module.less";
import editorStyles from "./CodeEditor.module.less";

const MonacoEditor = lazy(() => import("@/components/monaco"));

const registerThemes: BeforeMount = (monaco) => {
  for (const { value: id } of CODE_THEME_OPTIONS) {
    if (id === "auto") continue;
    monaco.editor.defineTheme(id, buildMonacoTheme(id));
  }
};

interface CodeEditorProps {
  path: string;
  zoom?: number;
  value: string;
  searchTrigger?: number;
  highlightRange?: { startLine: number; endLine: number } | null;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  /** Override the Monaco language derived from the file extension. */
  language?: string;
}

export default function CodeEditor({
  path,
  zoom = 100,
  value,
  onChange,
  searchTrigger,
  highlightRange,
  readOnly = false,
  language,
}: CodeEditorProps) {
  const { t } = useTranslation();
  const resolvedLanguage = language ?? getEditorLanguage(path);
  const { isDark } = useTheme();
  const { typography } = useCodeTypography();
  const theme = useCodeTheme(isDark);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [instance, setInstance] = useState<Parameters<OnMount>[0] | null>(null);
  useEffect(() => {
    if (instance && searchTrigger)
      void instance.getAction("actions.find")?.run();
  }, [instance, searchTrigger]);

  const start = highlightRange?.startLine;
  const end = highlightRange?.endLine;
  useEffect(() => {
    const model = instance?.getModel();
    if (!instance || !model || !start || !end || start < 1) return;
    const startLineNumber = Math.min(start, model.getLineCount());
    const endLineNumber = Math.max(
      startLineNumber,
      Math.min(end, model.getLineCount()),
    );
    const decorations = instance.createDecorationsCollection([
      {
        range: { startLineNumber, endLineNumber, startColumn: 1, endColumn: 1 },
        options: {
          isWholeLine: true,
          className: editorStyles.sourceLineHighlight,
        },
      },
    ]);
    instance.revealLineInCenter(startLineNumber);
    return () => {
      if (!model.isDisposed()) decorations.clear();
    };
  }, [instance, start, end, path]);

  const editorRef = useRef<{
    updateOptions: (opts: { automaticLayout?: boolean }) => void;
    layout: () => void;
  } | null>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const panel = wrap.closest("[data-dock-panel]");
    if (!panel) return;

    const sync = () => {
      const editor = editorRef.current;
      if (!editor) return;
      const resizing = panel.getAttribute("data-dock-resizing") === "1";
      editor.updateOptions({ automaticLayout: !resizing });
      if (!resizing) editor.layout();
    };

    sync();
    const mo = new MutationObserver(sync);
    mo.observe(panel, {
      attributes: true,
      attributeFilter: ["data-dock-resizing"],
    });
    return () => mo.disconnect();
  }, []);

  const handleMount: OnMount = (editor) => {
    editorRef.current = editor;
    setInstance(editor);
    const panel = wrapRef.current?.closest("[data-dock-panel]");
    if (panel?.getAttribute("data-dock-resizing") === "1") {
      editor.updateOptions({ automaticLayout: false });
    }
  };

  const fallback = (
    <div className={styles.viewerLoading}>
      <Spin />
    </div>
  );

  return (
    <div
      ref={wrapRef}
      className={editorStyles.codeEditor}
      style={
        {
          "--editor-linked-line": PALETTES[theme].highlightLineBg,
          "--editor-linked-accent": PALETTES[theme].highlightLineBar,
        } as CSSProperties
      }
    >
      <Suspense fallback={fallback}>
        <MonacoEditor
          height="100%"
          loading={t("common.loading")}
          language={resolvedLanguage}
          beforeMount={registerThemes}
          theme={theme}
          value={value}
          onChange={readOnly ? undefined : (v) => onChange?.(v ?? "")}
          onMount={handleMount}
          options={{
            minimap: { enabled: false },
            ...typography,
            fontSize: Math.round((typography.fontSize * zoom) / 100),
            lineHeight: Math.round((typography.lineHeight * zoom) / 100),
            padding: { top: 10, bottom: 10 },
            lineNumbers: "on",
            renderLineHighlight: "all",
            lineNumbersMinChars: 3,
            scrollBeyondLastLine: false,
            readOnly,
            wordWrap: "off",
            automaticLayout: true,
            tabSize: 2,
            renderWhitespace: "selection",
            fixedOverflowWidgets: true,
          }}
        />
      </Suspense>
    </div>
  );
}
