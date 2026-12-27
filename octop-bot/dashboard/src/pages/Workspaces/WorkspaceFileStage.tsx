import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Segmented, Spin, Tooltip } from "antd";
import {
  ArrowDownToLine,
  ChevronLeft,
  Copy,
  Download,
  Folder,
  GitBranch,
  ListTree,
  Maximize2,
  Minimize2,
  Search,
  X,
} from "lucide-react";
import type {
  StandaloneWorkspaceFileEntry,
  StandaloneWorkspaceGitDiff,
  StandaloneWorkspaceItem,
} from "../../api/modules/workspaces";
import { workspaceFileEndpoint } from "../../api/modules/workspaces";
import WorkspaceTextPane, { MarkdownMode } from "./WorkspaceTextPane";
import { useWorkspaceZoom, WorkspaceZoom } from "./WorkspaceZoom";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { formatServerMonthDayClock } from "../../utils/formatMessageTime";
import FileViewer from "../Agent/Workspace/components/FileViewer";
import GitDiffView from "../Agent/Workspace/components/GitDiffView";
import {
  getPreviewKind,
  previewNeedsFillLayout,
} from "../Agent/Workspace/components/FilePreview";
import { getDocKind } from "../Agent/Workspace/utils/docKind";
import { getMediaKind } from "../Agent/Workspace/utils/mediaKind";
import { fileBasename, formatFileSize } from "../OctopBot/aiTeam/taskFileProbe";
import { extractMarkdownHeadings } from "./markdownOutline";
import { useSessionFileEdit } from "./useSessionFileEdit";
import WorkspacePreviewMode from "../Agent/Workspace/components/WorkspacePreviewMode";
import WorkspaceSaveActions from "./WorkspaceSaveActions";
import WorkspaceFileIcon from "./WorkspaceFileIcon";
import styles from "./stage.module.less";

interface WorkspaceFileStageProps {
  workspace: Pick<
    StandaloneWorkspaceItem,
    "id" | "name" | "root_path" | "display_path"
  > | null;
  compact?: boolean;
  revision?: number;
  canWrite?: boolean;
  fetchUrlOverride?: string;
  highlightRange?: { startLine: number; endLine: number } | null;
  diffPath?: string;
  gitDiffError?: string;
  onRetryDiff?: () => void;
  activeEntry: StandaloneWorkspaceFileEntry | null;
  fileText: string;
  onFileSaved: (content: string) => void;
  onDirtyChange?: (path: string, dirty: boolean) => void;
  openPaths?: Set<string>;
  fileLoading: boolean;
  fileError: string;
  isBinary: boolean;
  gitDiff: StandaloneWorkspaceGitDiff | null;
  gitDiffLoading: boolean;
  viewKind: "file" | "diff";
  onViewKindChange: (kind: "file" | "diff") => void;
  fullscreen: boolean;
  onToggleFullscreen?: () => void;
  onCloseFile: () => void;
  onCopyPath: (path: string) => void;
  onDownload: (path: string) => void;
  onRevealFolder?: (dirPath: string) => void;
  quickEntries: StandaloneWorkspaceFileEntry[];
  onSelectFile: (entry: StandaloneWorkspaceFileEntry) => void;
}

export default function WorkspaceFileStage({
  workspace,
  compact = false,
  revision = 0,
  canWrite = false,
  fetchUrlOverride,
  highlightRange: linkRange,
  diffPath,
  gitDiffError,
  onRetryDiff,
  activeEntry,
  fileText,
  onFileSaved,
  onDirtyChange,
  openPaths,
  fileLoading,
  fileError,
  isBinary,
  gitDiff,
  gitDiffLoading,
  viewKind,
  onViewKindChange,
  fullscreen,
  onToggleFullscreen,
  onCloseFile,
  onCopyPath,
  onDownload,
  onRevealFolder,
  quickEntries,
  onSelectFile,
}: WorkspaceFileStageProps) {
  const timeZone = useServerTimezone();
  const line = activeEntry?.content_match?.line;
  const highlightRange = useMemo(
    () => (line ? { startLine: line, endLine: line } : linkRange),
    [line, linkRange],
  );
  const [mode, setMode] = useState<"document" | "source" | "split" | null>(
    null,
  );
  const [outlineOpen, setOutlineOpen] = useState(true);
  const [activeHeadingIdx, setActiveHeadingIdx] = useState(0);
  const [searchTrigger, setSearchTrigger] = useState(0);
  const readerRef = useRef<HTMLDivElement | null>(null);

  const activePath =
    viewKind === "diff" ? diffPath ?? gitDiff?.path : activeEntry?.path;
  const stageClass = `${styles.stagePane} ${
    compact ? styles.compactStage : ""
  }`;

  useEffect(() => {
    setMode(null);
    setSearchTrigger(0);
    setActiveHeadingIdx(0);
  }, [activePath, workspace?.id, viewKind, highlightRange]);

  const previewKind = activePath ? getPreviewKind(activePath) : null;
  const mediaKind = activePath ? getMediaKind(activePath) : null;
  const docKind = activePath ? getDocKind(activePath) : null;
  const isMarkdown = previewKind === "markdown";
  const isText = Boolean(
    viewKind === "file" && activePath && !mediaKind && !docKind && !isBinary,
  );
  const { canEdit, dirty, text, change, discard, saving, save } =
    useSessionFileEdit({
      allowed: canWrite && isText && !fileLoading && !fileError,
      workspaceId: workspace?.id,
      path: activePath ?? null,
      fileText,
      onSaved: onFileSaved,
      onDirtyChange,
      openPaths,
    });
  const split = isMarkdown && mode === "split";
  const previewMode = mode
    ? mode === "document"
    : !highlightRange && (isMarkdown || !dirty);
  // Keep the source view after a restored draft is saved or undone.
  useEffect(() => {
    if (previewKind === "html" && dirty && mode === null) setMode("source");
  }, [previewKind, dirty, mode]);
  const showRichPreview = isText && previewKind !== null;
  const showMarkdown = isText && isMarkdown && (previewMode || split);
  const useCodePreview = isText && (!previewKind || !previewMode || split);
  const zoom = useWorkspaceZoom(useCodePreview || showMarkdown);
  const needsFill = previewNeedsFillLayout(previewKind) || Boolean(docKind);

  const headings = useMemo(
    () => (showMarkdown && !split ? extractMarkdownHeadings(text) : []),
    [text, showMarkdown, split],
  );

  const minHeadingLevel = useMemo(
    () => (headings.length > 0 ? Math.min(...headings.map((h) => h.level)) : 1),
    [headings],
  );

  const scrollToHeading = useCallback((index: number) => {
    setActiveHeadingIdx(index);
    const host = readerRef.current;
    if (!host) return;
    const nodes = host.querySelectorAll("h1, h2, h3, h4, h5, h6");
    const target = nodes[index];
    if (target instanceof HTMLElement) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, []);

  const folderSegments = useMemo(() => {
    if (!activePath) return [];
    const parts = activePath.split("/").filter(Boolean);
    if (parts.length <= 1) return [];
    return parts.slice(0, -1).map((label, idx) => ({
      label,
      dirPath: parts.slice(0, idx + 1).join("/"),
    }));
  }, [activePath]);

  const metaLine = useMemo(() => {
    if (viewKind === "diff" && gitDiff) {
      return gitDiff.staged ? "Git Diff · 已暂存" : "Git Diff · 工作区变更";
    }
    if (!activeEntry) return "";
    const parts: string[] = [];
    const sizeText = formatFileSize(activeEntry.size);
    if (sizeText) parts.push(sizeText);
    if (activeEntry.modified_ms > 0) {
      const stamp = formatServerMonthDayClock(
        activeEntry.modified_ms,
        timeZone,
        { padded: true },
      );
      if (stamp) parts.push(stamp.replace("/", "-"));
    }
    return parts.join(" · ");
  }, [activeEntry, gitDiff, timeZone, viewKind]);

  if (!activePath) {
    const fileShortcuts = quickEntries.filter((e) => !e.is_dir).slice(0, 8);
    return (
      <main
        className={stageClass}
        aria-label="文件全景阅读区"
        data-testid="workspaces-stage-pane"
      >
        <div className={styles.emptyOverview}>
          <div>
            <h2 className={styles.overviewTitle}>
              {workspace?.name || "工作区全景"}
            </h2>
            {workspace && (
              <div className={styles.overviewPath}>
                {workspace.root_path || workspace.display_path}
              </div>
            )}
          </div>
          <p style={{ margin: 0, fontSize: 13, color: "var(--ws-ink-2)" }}>
            从左侧目录选择任意文档、代码或 Git 变更即可在此全景阅读；Markdown
            文档会自动生成可折叠章节目录大纲。
          </p>
          {fileShortcuts.length > 0 && (
            <div>
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  color: "var(--ws-ink-3)",
                  marginBottom: 8,
                }}
              >
                快速打开
              </div>
              <div className={styles.quickGrid}>
                {fileShortcuts.map((entry) => (
                  <button
                    key={entry.path}
                    type="button"
                    className={styles.quickCard}
                    onClick={() => onSelectFile(entry)}
                  >
                    <WorkspaceFileIcon path={entry.path} size={15} />
                    <span className={styles.quickLabel}>{entry.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </main>
    );
  }

  const fetchUrl =
    fetchUrlOverride ??
    (workspace
      ? workspaceFileEndpoint(workspace.id, activePath, true)
      : undefined);

  return (
    <main
      className={stageClass}
      aria-label="文件全景阅读区"
      data-testid="workspaces-stage-pane"
      ref={zoom.ref}
      onKeyDownCapture={(event) => {
        zoom.shortcut(event);
        if (
          !canEdit ||
          (!useCodePreview && !showMarkdown && !dirty) ||
          !(event.metaKey || event.ctrlKey) ||
          event.altKey ||
          event.shiftKey ||
          event.nativeEvent.isComposing ||
          event.key.toLowerCase() !== "s"
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) void save();
      }}
    >
      <header className={styles.stageHeader}>
        <div className={styles.stageFileInfo}>
          <span className={styles.stageFileIcon} aria-hidden>
            {viewKind === "diff" ? (
              <GitBranch size={15} />
            ) : (
              <WorkspaceFileIcon path={activePath} size={16} />
            )}
          </span>
          <div className={styles.stageTitleCol}>
            <span className={styles.stageFileName} title={activePath}>
              {fileBasename(activePath)}
            </span>
            {metaLine && (
              <span className={styles.stageFileMeta}>{metaLine}</span>
            )}
          </div>
        </div>

        <div className={styles.stageToolbar}>
          {!compact && gitDiff && activeEntry && (
            <Segmented
              size="small"
              value={viewKind}
              options={[
                { label: "差异", value: "diff" },
                { label: "全文", value: "file" },
              ]}
              onChange={(v) => onViewKindChange(v as "file" | "diff")}
            />
          )}
          {isMarkdown && showRichPreview ? (
            <MarkdownMode
              editable={canEdit}
              mode={split ? "split" : previewMode ? "document" : "source"}
              onChange={setMode}
            />
          ) : (
            showRichPreview && (
              <WorkspacePreviewMode
                preview={previewMode}
                editable={canEdit}
                onChange={(preview) => setMode(preview ? "document" : "source")}
              />
            )
          )}
          {(useCodePreview || showMarkdown) && (
            <WorkspaceZoom zoom={zoom.zoom} change={zoom.change} />
          )}
          {canEdit && (useCodePreview || showMarkdown || dirty) && (
            <WorkspaceSaveActions
              dirty={dirty}
              saving={saving}
              save={save}
              discard={discard}
            />
          )}
          {!compact && headings.length > 0 && !outlineOpen && (
            <Tooltip title="展开文档目录">
              <button
                type="button"
                className={styles.iconBtn}
                aria-label="展开目录"
                onClick={() => setOutlineOpen(true)}
              >
                <ListTree size={14} />
              </button>
            </Tooltip>
          )}
          {useCodePreview && (
            <Tooltip title="查找 (Ctrl+F)">
              <button
                type="button"
                className={styles.iconBtn}
                aria-label="查找"
                onClick={() => setSearchTrigger((n) => n + 1)}
              >
                <Search size={14} />
              </button>
            </Tooltip>
          )}
          <Tooltip title="复制相对路径">
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="复制路径"
              onClick={() => onCopyPath(activePath)}
            >
              <Copy size={14} />
            </button>
          </Tooltip>
          {(compact || activeEntry) && (
            <Tooltip title="下载文件">
              <button
                type="button"
                className={styles.iconBtn}
                aria-label="下载文件"
                onClick={() => onDownload(activePath)}
              >
                <ArrowDownToLine size={14} />
              </button>
            </Tooltip>
          )}
          {onToggleFullscreen && (
            <Tooltip title={fullscreen ? "退出全景全屏" : "全景全屏查看"}>
              <button
                type="button"
                className={`${styles.iconBtn} ${
                  fullscreen ? styles.iconBtnActive : ""
                }`}
                aria-label={fullscreen ? "退出全屏" : "全屏查看"}
                onClick={onToggleFullscreen}
              >
                {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </button>
            </Tooltip>
          )}
          {!compact && (
            <Tooltip title="关闭文件">
              <button
                type="button"
                className={styles.iconBtn}
                aria-label="关闭文件"
                onClick={onCloseFile}
              >
                <X size={15} />
              </button>
            </Tooltip>
          )}
        </div>
      </header>

      {onRevealFolder && (
        <nav className={styles.breadcrumbBar} aria-label="文件路径">
          <Folder size={13} style={{ flexShrink: 0 }} />
          <button
            type="button"
            className={styles.crumbBtn}
            onClick={() => onRevealFolder?.(".")}
          >
            {workspace?.name || "根目录"}
          </button>
          {folderSegments.map((seg) => (
            <span
              key={seg.dirPath}
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
            >
              <span>/</span>
              <button
                type="button"
                className={styles.crumbBtn}
                onClick={() => onRevealFolder?.(seg.dirPath)}
              >
                {seg.label}
              </button>
            </span>
          ))}
        </nav>
      )}

      <div className={styles.stageBody}>
        {!compact && headings.length > 0 && outlineOpen && (
          <aside
            className={styles.outlinePane}
            aria-label="文档目录大纲"
            data-testid="workspace-markdown-outline"
          >
            <div className={styles.outlineHead}>
              <button
                type="button"
                className={styles.outlineToggleBtn}
                onClick={() => setOutlineOpen(false)}
              >
                <ChevronLeft size={13} />
                <span>目录</span>
              </button>
            </div>
            <div className={styles.outlineScroll}>
              {headings.map((h) => {
                const indent = Math.max(0, h.level - minHeadingLevel) * 12;
                return (
                  <button
                    key={h.id}
                    type="button"
                    className={`${styles.outlineItem} ${
                      activeHeadingIdx === h.index
                        ? styles.outlineItemActive
                        : ""
                    }`}
                    style={{ paddingLeft: 8 + indent }}
                    title={h.text}
                    onClick={() => scrollToHeading(h.index)}
                  >
                    {h.text}
                  </button>
                );
              })}
            </div>
          </aside>
        )}

        {viewKind === "diff" ? (
          <div className={styles.readerScroll}>
            {gitDiffLoading ? (
              <div style={{ padding: 48, textAlign: "center" }}>
                <Spin tip="正在加载差异…" />
              </div>
            ) : gitDiffError ? (
              <Alert
                type="error"
                showIcon
                message={gitDiffError}
                action={
                  onRetryDiff && (
                    <Button size="small" onClick={onRetryDiff}>
                      重试
                    </Button>
                  )
                }
              />
            ) : gitDiff?.binary ? (
              <Alert
                type="info"
                showIcon
                message="该文件为二进制文件，无法展示文本差异"
              />
            ) : (
              <GitDiffView
                diff={gitDiff?.diff || ""}
                truncated={Boolean(gitDiff?.truncated)}
              />
            )}
          </div>
        ) : fileError ? (
          <div className={styles.readerScroll}>
            <Alert
              type="error"
              showIcon
              message="读取文件失败"
              description={fileError}
            />
          </div>
        ) : fileLoading ? (
          <div className={styles.readerScroll} style={{ textAlign: "center" }}>
            <Spin tip="正在加载文件…" />
          </div>
        ) : isBinary ? (
          <div
            className={styles.readerScroll}
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 12,
            }}
          >
            <p style={{ margin: 0, color: "var(--ws-ink-3)" }}>
              该文件为二进制内容，暂不支持在线文本预览，请下载后查看。
            </p>
            <Button
              type="primary"
              icon={<Download size={14} />}
              onClick={() => onDownload(activePath)}
            >
              下载 {fileBasename(activePath)}
            </Button>
          </div>
        ) : useCodePreview || showMarkdown ? (
          <WorkspaceTextPane
            key={JSON.stringify([workspace?.id, activePath])}
            path={activePath}
            text={text}
            change={canEdit ? change : undefined}
            saving={saving}
            source={useCodePreview}
            document={showMarkdown}
            readerRef={readerRef}
            zoom={zoom.zoom}
            searchTrigger={searchTrigger}
            highlightRange={highlightRange}
          />
        ) : (
          <div className={needsFill ? styles.readerFill : styles.readerScroll}>
            <FileViewer
              key={JSON.stringify([fetchUrl, revision])}
              onDownload={() => onDownload(activePath)}
              path={activePath}
              fetchUrl={fetchUrl}
              editMode={false}
              value={text}
              onChange={() => {}}
              previewMode={previewMode}
              onSwitchToSource={() => setMode("source")}
            />
          </div>
        )}
      </div>
    </main>
  );
}
