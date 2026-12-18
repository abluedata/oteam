import { useCallback, useState } from "react";
import {
  Alert,
  Button,
  Empty,
  Segmented,
  Spin,
  Tag,
  Tooltip,
  Tree,
} from "antd";
import {
  ArrowDownToLine,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FileCode2,
  FileText,
  Folder,
  RefreshCw,
  Search,
} from "lucide-react";
import type { AiTeamTaskFileEntry } from "../../../api/modules/octopBot";
import CodePreview from "../../../components/CodePreview";
import {
  CODE_THEME_OPTIONS,
  type CodeThemePreference,
} from "../../../components/codePreviewThemes";
import { useHorizontalResize } from "../../../hooks/useHorizontalResize";
import { useListPanelCollapsed } from "../../../hooks/useListPanelCollapsed";
import FileViewer from "../../Agent/Workspace/components/FileViewer";
import { describeHtmlEntryNotice } from "../../Agent/Workspace/components/htmlPreviewDoc";
import styles from "../AiTeamWorkspace.module.less";
import type { ToastFn } from "../TeamAndRoleModals";
import { fileBasename, formatFileSize, parseWsTreeKey } from "./taskFileProbe";
import { useTaskWorkspaceState } from "./useTaskWorkspaceState";

import { CodeReviewNotes, type CodeReviewAction } from "./CodeReviewNotes";

export interface TaskWorkspacePanelProps {
  codeReview?: CodeReviewAction;
  groupId: string;
  teamId?: string | null;
  visible: boolean;
  requestedPath?: string | null;
  requestSeq?: number;
  refreshSeq?: number;
  toast?: ToastFn;
}

const TREE_COLLAPSED_STORAGE_KEY = "octop:ai-team-ws-tree-collapsed";
const TREE_WIDTH_STORAGE_KEY = "octop:ai-team-ws-tree-width";

function entryIcon(name: string, isDir: boolean) {
  if (isDir) return <Folder size={14} />;
  if (/\.mdx?$/i.test(name)) return <FileText size={14} />;
  return <FileCode2 size={14} />;
}

export function TaskWorkspacePanel({
  codeReview,
  groupId,
  teamId,
  visible,
  requestedPath = null,
  requestSeq = 0,
  refreshSeq = 0,
  toast,
}: TaskWorkspacePanelProps) {
  const [location, setLocation] = useState<string | null>(null);
  const { collapsed: treeCollapsed, toggle: toggleTreeCollapsed } =
    useListPanelCollapsed(TREE_COLLAPSED_STORAGE_KEY, {
      defaultCollapsed: true,
    });
  const { size: treeWidth, onResizeStart } = useHorizontalResize({
    min: 160,
    max: 340,
    defaultSize: 210,
    storageKey: TREE_WIDTH_STORAGE_KEY,
    side: "right",
  });

  const renderTreeTitle = useCallback(
    (entry: AiTeamTaskFileEntry) => (
      <span className={styles.wsTreeNodeTitle} title={entry.path}>
        {entryIcon(entry.name, entry.is_dir)}
        <span className={styles.wsTreeNodeName}>{entry.name}</span>
      </span>
    ),
    [],
  );

  const renderRootTitle = useCallback(
    () => (
      <span className={styles.wsTreeNodeTitle}>
        <Folder size={14} />
        <span className={styles.wsTreeNodeName}>工作区</span>
      </span>
    ),
    [],
  );

  const ws = useTaskWorkspaceState({
    groupId,
    teamId,
    visible,
    requestedPath,
    requestSeq,
    refreshSeq,
    toast,
    renderTreeTitle,
    renderRootTitle,
  });

  return (
    <div
      className={styles.wsRoot}
      data-testid="ai-team-workspace-panel"
      style={{ display: visible ? "flex" : "none" }}
      aria-hidden={!visible}
    >
      <div className={styles.wsSplit}>
        <div
          className={`${styles.wsViewerPane} ${
            treeCollapsed ? styles.wsViewerPaneFull : ""
          }`}
        >
          <div className={styles.wsViewerHeader}>
            <nav className={styles.wsBreadcrumb} aria-label="工作区路径导航">
              {ws.breadcrumbs.map((crumb, idx) => (
                <span
                  key={`${crumb.label}:${idx}`}
                  className={styles.wsCrumbSeg}
                >
                  {idx > 0 && (
                    <span className={styles.wsCrumbSep} aria-hidden>
                      /
                    </span>
                  )}
                  {crumb.dirPath !== null ? (
                    <button
                      type="button"
                      className={styles.wsCrumbLink}
                      title={crumb.label}
                      onClick={() => ws.navigateToDir(crumb.dirPath || ".")}
                    >
                      {crumb.label}
                    </button>
                  ) : (
                    <span
                      className={styles.wsCrumbCurrent}
                      title={ws.activePath || ws.currentDir}
                    >
                      {crumb.label}
                    </span>
                  )}
                </span>
              ))}
              {ws.lineTagLabel && (
                <Tag
                  color="blue"
                  style={{ marginLeft: 6, marginInlineEnd: 0, flexShrink: 0 }}
                >
                  {ws.lineTagLabel}
                </Tag>
              )}
            </nav>

            <div className={styles.wsToolbar}>
              {ws.hasRichPreview && (
                <Segmented
                  size="small"
                  value={ws.previewMode ? "preview" : "source"}
                  options={[
                    { label: "预览", value: "preview" },
                    { label: "源码", value: "source" },
                  ]}
                  onChange={(val) => ws.setPreviewMode(val === "preview")}
                />
              )}
              {ws.useCodePreview && (
                <>
                  <select
                    className={styles.wsThemeSelect}
                    aria-label="选择代码主题"
                    value={ws.codeTheme}
                    onChange={(e) =>
                      ws.handleChangeCodeTheme(
                        e.target.value as CodeThemePreference,
                      )
                    }
                  >
                    {CODE_THEME_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <Tooltip title="查找 (Cmd/Ctrl+F)">
                    <button
                      type="button"
                      className={styles.wsToolIconBtn}
                      aria-label="查找"
                      onClick={() => ws.setSearchTrigger((n) => n + 1)}
                    >
                      <Search size={13} />
                    </button>
                  </Tooltip>
                </>
              )}
              {ws.activePath ? (
                <>
                  <Tooltip title="复制路径">
                    <button
                      type="button"
                      className={styles.wsToolIconBtn}
                      aria-label="复制路径"
                      onClick={() =>
                        ws.activePath && void ws.handleCopyPath(ws.activePath)
                      }
                    >
                      <Copy size={13} />
                    </button>
                  </Tooltip>
                  <Tooltip title="下载文件">
                    <button
                      type="button"
                      className={styles.wsToolIconBtn}
                      aria-label="下载"
                      onClick={() =>
                        ws.activePath && void ws.handleDownload(ws.activePath)
                      }
                    >
                      <ArrowDownToLine size={14} />
                    </button>
                  </Tooltip>
                </>
              ) : (
                <Tooltip title="刷新工作区目录">
                  <button
                    type="button"
                    className={styles.wsToolIconBtn}
                    aria-label="刷新目录"
                    onClick={() => ws.setLocalRefreshSeq((n) => n + 1)}
                  >
                    <RefreshCw size={13} />
                  </button>
                </Tooltip>
              )}
            </div>
          </div>

          {codeReview && (
            <CodeReviewNotes
              key={JSON.stringify([groupId, codeReview.version])}
              location={
                ws.useCodePreview && location?.startsWith(ws.activePath + "#L")
                  ? location
                  : null
              }
              onSubmit={codeReview.submit}
            />
          )}
          <div
            className={
              ws.needsFillBody ? styles.wsViewerBodyFill : styles.wsViewerBody
            }
          >
            {ws.activePath ? (
              ws.fileError ? (
                <div style={{ padding: 16 }}>
                  <Alert
                    type="error"
                    showIcon
                    message="打开文件失败"
                    description={ws.fileError}
                    action={
                      <Button
                        size="small"
                        onClick={() => ws.navigateToDir(".")}
                      >
                        返回工作区
                      </Button>
                    }
                  />
                </div>
              ) : ws.fileLoading ? (
                <div style={{ padding: "48px 0", textAlign: "center" }}>
                  <Spin tip="正在打开文件…" />
                </div>
              ) : ws.isBinaryFile ? (
                <div
                  style={{
                    padding: "56px 24px",
                    textAlign: "center",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: 12,
                  }}
                >
                  <p style={{ color: "var(--text-muted)", margin: 0 }}>
                    该文件是二进制内容，暂不支持在线文本预览，请下载后查看。
                  </p>
                  <Button
                    type="primary"
                    icon={<Download size={14} />}
                    onClick={() =>
                      ws.activePath && void ws.handleDownload(ws.activePath)
                    }
                  >
                    下载 {fileBasename(ws.activePath)}
                  </Button>
                </div>
              ) : ws.useCodePreview ? (
                <div
                  style={{
                    flex: 1,
                    minHeight: 0,
                    display: "flex",
                    flexDirection: "column",
                    overflow: "hidden",
                  }}
                >
                  {ws.htmlInspection?.autoSourceMode && (
                    <Alert
                      type="info"
                      showIcon
                      banner
                      message={describeHtmlEntryNotice(
                        ws.htmlInspection,
                        false,
                      )}
                    />
                  )}
                  <CodePreview
                    onSelectLines={codeReview ? setLocation : undefined}
                    path={ws.activePath}
                    value={ws.fileText}
                    highlightRange={ws.highlightRange}
                    height="100%"
                    borderless
                    codeTheme={ws.codeTheme}
                    searchTrigger={ws.searchTrigger}
                  />
                </div>
              ) : (
                <div
                  className={
                    ws.previewKind === "markdown" && ws.previewMode
                      ? styles.wsMdPad
                      : undefined
                  }
                  style={
                    ws.needsFillBody
                      ? {
                          flex: 1,
                          minHeight: 0,
                          display: "flex",
                          flexDirection: "column",
                        }
                      : undefined
                  }
                >
                  <FileViewer
                    path={ws.activePath}
                    fetchUrl={ws.fetchUrl}
                    editMode={false}
                    value={
                      ws.previewKind === "html" && ws.previewMode
                        ? ws.previewHtmlText || ws.fileText
                        : ws.fileText
                    }
                    onChange={() => undefined}
                    fileLoading={ws.fileLoading}
                    previewMode={ws.previewMode}
                    refreshToken={ws.effectiveRefresh}
                    onNavigateLink={ws.handlePreviewNavigateLink}
                    onSwitchToSource={() => ws.setPreviewMode(false)}
                  />
                </div>
              )
            ) : ws.dirLoading ? (
              <div style={{ padding: "48px 0", textAlign: "center" }}>
                <Spin />
              </div>
            ) : ws.dirError ? (
              <div style={{ padding: 16 }}>
                <Alert type="error" showIcon message={ws.dirError} />
              </div>
            ) : ws.dirEntries.length === 0 ? (
              <div style={{ padding: "48px 16px" }}>
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="当前任务工作区暂无可浏览的文件"
                />
              </div>
            ) : (
              <div className={styles.wsDirTable}>
                <div className={styles.wsDirHead}>
                  <span>名称</span>
                  <span>类型</span>
                  <span>大小</span>
                </div>
                {ws.dirEntries.map((entry) => (
                  <button
                    key={entry.path}
                    type="button"
                    className={styles.wsDirRow}
                    onClick={() => {
                      if (entry.is_dir) ws.navigateToDir(entry.path);
                      else ws.openEntryFile(entry.path);
                    }}
                  >
                    <span className={styles.wsDirName}>
                      {entryIcon(entry.name, entry.is_dir)}
                      <span>{entry.name}</span>
                    </span>
                    <span className={styles.wsDirMeta}>
                      {entry.is_dir ? "文件夹" : "文件"}
                    </span>
                    <span className={styles.wsDirMeta}>
                      {entry.is_dir || entry.size <= 0
                        ? "—"
                        : formatFileSize(entry.size)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div
          data-split-divider=""
          className={`${styles.wsSplitDivider} ${
            treeCollapsed ? styles.wsSplitDividerCollapsed : ""
          }`}
        >
          {!treeCollapsed && (
            <div
              className={styles.wsResizeHandle}
              role="separator"
              aria-orientation="vertical"
              aria-label="调整工作区目录宽度"
              onPointerDown={onResizeStart}
            />
          )}
          <Tooltip title={treeCollapsed ? "展开目录树" : "收起目录树"}>
            <button
              type="button"
              className={styles.wsSplitToggleBtn}
              aria-label={treeCollapsed ? "展开目录树" : "收起目录树"}
              onClick={toggleTreeCollapsed}
            >
              {treeCollapsed ? (
                <ChevronLeft size={14} strokeWidth={2} />
              ) : (
                <ChevronRight size={14} strokeWidth={2} />
              )}
            </button>
          </Tooltip>
        </div>

        {!treeCollapsed && (
          <div className={styles.wsTreePane} style={{ width: treeWidth }}>
            <div className={styles.wsTreeScroll}>
              {ws.treeLoading && ws.treeData.length === 0 ? (
                <div style={{ padding: "24px 0", textAlign: "center" }}>
                  <Spin size="small" />
                </div>
              ) : (
                <Tree
                  blockNode
                  treeData={ws.treeData}
                  loadData={ws.handleLoadTreeData}
                  selectedKeys={[ws.selectedTreeKey]}
                  expandedKeys={ws.expandedKeys}
                  onExpand={(keys) => ws.setExpandedKeys(keys.map(String))}
                  onSelect={(keys) => {
                    if (!keys.length) return;
                    const { path, isDir } = parseWsTreeKey(String(keys[0]));
                    if (isDir) ws.navigateToDir(path);
                    else ws.openEntryFile(path);
                  }}
                />
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
