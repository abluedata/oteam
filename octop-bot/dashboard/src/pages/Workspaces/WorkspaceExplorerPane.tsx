import type { ReactNode } from "react";
import { Alert, Button, Dropdown, Spin, Tooltip } from "antd";
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  Files,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Plus,
  RefreshCw,
  Search,
} from "lucide-react";
import type {
  StandaloneWorkspaceFileEntry,
  StandaloneWorkspaceGitFile,
  StandaloneWorkspaceGitStatus,
  StandaloneWorkspaceItem,
  StandaloneWorkspaceMemoryEntry,
} from "../../api/modules/workspaces";
import { useTranslation } from "react-i18next";
import { useAgent } from "../../context/AgentContext";
import { useWorkspaceMenu } from "./useWorkspaceMenu";
import type { TreeChange } from "./workspaceTreeChange";
import WorkspaceFileIcon from "./WorkspaceFileIcon";
import styles from "./index.module.less";

export type ExplorerTabKey = "files" | "git" | "memory";

interface WorkspaceExplorerPaneProps {
  width?: number;
  compact?: boolean;
  embedded?: boolean;
  preview?: ReactNode;
  workspace: Pick<
    StandaloneWorkspaceItem,
    "id" | "name" | "root_path" | "branch" | "is_git_repo" | "changed_count"
  > | null;
  activeTab: ExplorerTabKey;
  onTabChange: (tab: ExplorerTabKey) => void;
  filterQuery: string;
  onFilterQueryChange: (q: string) => void;
  searchResults: StandaloneWorkspaceFileEntry[];
  searchLoading: boolean;
  dirCache: Record<string, StandaloneWorkspaceFileEntry[]>;
  expandedDirs: Set<string>;
  loadingDirs: Set<string>;
  activeFilePath: string | null;
  revealFilePath?: string | null;
  activeGitPath: string | null;
  gitStatus: StandaloneWorkspaceGitStatus | null;
  gitLoading: boolean;
  gitError?: string;
  dirError?: string;
  memories?: StandaloneWorkspaceMemoryEntry[];
  memoriesLoading?: boolean;
  onToggleDir: (dirPath: string) => void;
  onSelectFile: (entry: StandaloneWorkspaceFileEntry) => void;
  onSelectGitFile: (file: StandaloneWorkspaceGitFile) => void;
  onRefresh: () => void;
  canWrite?: boolean;
  dirtyPaths?: Set<string>;
  onChange: (change: TreeChange) => void;
  onDownload: (path: string) => void;
  onAttach?: (path: string) => void;
}

function highlightMatch(text: string, query: string) {
  const start = text.toLowerCase().indexOf(query.toLowerCase());
  if (start < 0) return text;
  return (
    <>
      {text.slice(0, start)}
      <mark>{text.slice(start, start + query.length)}</mark>
      {text.slice(start + query.length)}
    </>
  );
}

function fileIcon(name: string, isDir: boolean, expanded = false): ReactNode {
  if (isDir) {
    return expanded ? <FolderOpen size={14} /> : <Folder size={14} />;
  }
  return <WorkspaceFileIcon path={name} />;
}

function gitStatusLetter(status: string): string {
  switch (status) {
    case "modified":
      return "M";
    case "added":
      return "A";
    case "deleted":
      return "D";
    case "renamed":
      return "R";
    case "untracked":
      return "U";
    default:
      return "•";
  }
}

export default function WorkspaceExplorerPane({
  width,
  compact = false,
  embedded = false,
  preview,
  workspace,
  activeTab,
  onTabChange,
  filterQuery,
  onFilterQueryChange,
  searchResults,
  searchLoading,
  dirCache,
  expandedDirs,
  loadingDirs,
  activeFilePath,
  revealFilePath,
  activeGitPath,
  gitStatus,
  gitLoading,
  gitError,
  dirError,
  memories = [],
  memoriesLoading = false,
  onToggleDir,
  onSelectFile,
  onSelectGitFile,
  onRefresh,
  canWrite,
  dirtyPaths,
  onChange,
  onDownload,
  onAttach,
}: WorkspaceExplorerPaneProps) {
  const { t } = useTranslation();
  const { agents } = useAgent();
  const revealFolder = (revealDir: string) => onChange({ revealDir });
  const menu = useWorkspaceMenu({
    workspaceId: workspace?.id,
    root: workspace?.root_path,
    writable: canWrite,
    dirtyPaths,
    expanded: filterQuery.trim() ? new Set() : expandedDirs,
    onOpen: onSelectFile,
    onToggle: filterQuery.trim() ? revealFolder : onToggleDir,
    onChange,
    onDownload,
    onAttach,
    onRefresh,
  });
  const searchLabel = t(
    "workspaceSessions.drawerSearchFiles",
    "搜索文件名或内容",
  );
  const selectedPath = menu.target ?? activeFilePath;

  const rootEntries = dirCache["."] ?? [];
  const rootLoading = loadingDirs.has(".");
  const gitCount = gitStatus?.files.length ?? workspace?.changed_count ?? 0;
  const branchName = gitStatus?.branch ?? workspace?.branch ?? null;
  const isGitRepo = gitStatus?.is_repo ?? workspace?.is_git_repo ?? false;

  const retryAlert = (error: string) => (
    <div className={styles.explorerError}>
      <Alert
        type="error"
        showIcon
        message={error}
        action={
          <Button size="small" onClick={onRefresh}>
            {t("common.retry", "重试")}
          </Button>
        }
      />
    </div>
  );

  const renderTreeNodes = (
    entries: StandaloneWorkspaceFileEntry[],
    depth: number,
  ): ReactNode =>
    entries.map((entry) => {
      const isExpanded = entry.is_dir && expandedDirs.has(entry.path);
      const isLoadingDir = entry.is_dir && loadingDirs.has(entry.path);
      const isSelected = selectedPath === entry.path;
      const children = entry.is_dir ? dirCache[entry.path] ?? [] : [];

      const matchedAgent =
        workspace?.id === "default" && depth === 0 && entry.is_dir
          ? agents.find((a) => a.agent_id === entry.name)
          : undefined;
      const displayLabel = matchedAgent?.name?.trim() || entry.name;

      return (
        <div key={entry.path}>
          <button
            type="button"
            className={`${styles.treeRow} ${
              isSelected ? styles.treeRowActive : ""
            }`}
            onContextMenu={() => menu.setEntry(entry)}
            style={{ paddingLeft: 8 + depth * 14 }}
            data-testid={compact ? `companion-tree-${entry.path}` : undefined}
            ref={
              entry.path === revealFilePath
                ? (node) => node?.scrollIntoView?.({ block: "nearest" })
                : undefined
            }
            title={
              matchedAgent ? `${displayLabel} (${entry.path})` : entry.path
            }
            onClick={() =>
              entry.is_dir ? onToggleDir(entry.path) : onSelectFile(entry)
            }
          >
            <span className={styles.treeChevron} aria-hidden>
              {entry.is_dir ? (
                isExpanded ? (
                  <ChevronDown size={13} />
                ) : (
                  <ChevronRight size={13} />
                )
              ) : null}
            </span>
            <span className={styles.treeIcon} aria-hidden>
              {fileIcon(entry.name, entry.is_dir, isExpanded)}
            </span>
            <span className={styles.treeLabel}>{displayLabel}</span>
          </button>
          {entry.is_dir && isExpanded && (
            <div>
              {isLoadingDir ? (
                <div
                  style={{
                    paddingLeft: 28 + depth * 14,
                    paddingTop: 4,
                    paddingBottom: 4,
                    fontSize: 11,
                    color: "var(--ws-ink-3)",
                  }}
                >
                  加载中…
                </div>
              ) : children.length > 0 ? (
                renderTreeNodes(children, depth + 1)
              ) : (
                <div
                  style={{
                    paddingLeft: 28 + depth * 14,
                    paddingTop: 3,
                    paddingBottom: 3,
                    fontSize: 11,
                    color: "var(--ws-ink-3)",
                  }}
                >
                  空文件夹
                </div>
              )}
            </div>
          )}
        </div>
      );
    });

  return (
    <section
      className={`${styles.explorerPane} ${
        compact ? styles.compactExplorer : ""
      }`}
      style={{ width }}
      aria-label="工作区文件浏览器"
      data-testid="workspaces-explorer-pane"
    >
      {!compact && (
        <div className={styles.explorerHeader}>
          <div className={styles.explorerTitleBox}>
            <span
              className={styles.explorerName}
              title={workspace?.name || "工作区"}
            >
              {workspace?.name || "工作区"}
            </span>
            {isGitRepo && (
              <div className={styles.explorerBranchRow}>
                <span className={styles.branchBadge}>
                  <GitBranch size={11} />
                  <span>{branchName || "HEAD"}</span>
                </span>
                {gitCount === 0 ? (
                  <Check size={11} style={{ color: "var(--ws-ok)" }} />
                ) : (
                  <span>{gitCount} 变更</span>
                )}
              </div>
            )}
          </div>
          <div className={styles.headerActions}>
            <Tooltip title="新建文件夹">
              <button
                type="button"
                className={styles.iconBtn}
                aria-label="新建文件夹"
                onClick={menu.newFolder}
                disabled={!workspace || !canWrite}
              >
                <Plus size={14} />
              </button>
            </Tooltip>
            <Tooltip title="刷新当前工作区">
              <button
                type="button"
                className={styles.iconBtn}
                aria-label="刷新文件树"
                onClick={onRefresh}
                disabled={!workspace}
              >
                <RefreshCw size={13} />
              </button>
            </Tooltip>
          </div>
        </div>
      )}

      <div className={styles.explorerTabs} role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "files"}
          className={`${styles.explorerTab} ${
            activeTab === "files" ? styles.explorerTabActive : ""
          }`}
          onClick={() => onTabChange("files")}
        >
          <Files size={13} />
          <span>{t("workspaceSessions.drawerFilesTab", "文件")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "git"}
          className={`${styles.explorerTab} ${
            activeTab === "git" ? styles.explorerTabActive : ""
          }`}
          onClick={() => onTabChange("git")}
        >
          <GitBranch size={13} />
          <span>
            {embedded ? "Git" : t("workspaceSessions.drawerGitTab", "Git 变更")}
          </span>
          {gitCount > 0 && <span className={styles.tabBadge}>{gitCount}</span>}
        </button>
        {(!compact || embedded) && (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "memory"}
            className={`${styles.explorerTab} ${
              activeTab === "memory" ? styles.explorerTabActive : ""
            }`}
            onClick={() => onTabChange("memory")}
          >
            <BookOpen size={13} />
            <span>记忆</span>
            {memories.length > 0 && (
              <span className={styles.tabBadge}>{memories.length}</span>
            )}
          </button>
        )}
      </div>

      {preview}
      {!preview && activeTab === "files" && (
        <>
          <div className={styles.searchWrap} style={{ paddingTop: 8 }}>
            <label className={styles.searchInput}>
              <Search size={13} aria-hidden />
              <input
                type="text"
                value={filterQuery}
                onChange={(e) => onFilterQueryChange(e.target.value)}
                placeholder={searchLabel}
                aria-label={searchLabel}
              />
            </label>
          </div>
          <Dropdown {...menu.dropdown}>
            <div
              className={styles.explorerScroll}
              data-testid="workspace-tree-body"
              onContextMenuCapture={() => menu.setEntry(null)}
            >
              {filterQuery.trim() ? (
                searchLoading ? (
                  <div style={{ padding: 24, textAlign: "center" }}>
                    <Spin size="small" />
                  </div>
                ) : searchResults.length === 0 ? (
                  <div
                    style={{
                      padding: "24px 12px",
                      textAlign: "center",
                      fontSize: 12,
                      color: "var(--ws-ink-3)",
                    }}
                  >
                    未找到匹配文件
                  </div>
                ) : (
                  searchResults.map((entry) => (
                    <button
                      key={entry.path}
                      type="button"
                      className={`${styles.treeRow} ${
                        selectedPath === entry.path ? styles.treeRowActive : ""
                      }`}
                      onContextMenu={() => menu.setEntry(entry)}
                      title={entry.path}
                      onClick={() =>
                        entry.is_dir
                          ? revealFolder(entry.path)
                          : onSelectFile(entry)
                      }
                    >
                      <span className={styles.treeIcon} aria-hidden>
                        {fileIcon(entry.name, entry.is_dir)}
                      </span>
                      <span className={styles.searchResult}>
                        <span className={styles.treeLabel}>{entry.name}</span>
                        {entry.path !== entry.name && (
                          <span className={styles.treeSubPath}>
                            {entry.path}
                          </span>
                        )}
                        {entry.content_match && (
                          <span
                            className={styles.contentMatch}
                            title={entry.content_match.preview}
                          >
                            <span>{entry.content_match.line}</span>
                            {highlightMatch(
                              entry.content_match.preview,
                              filterQuery.trim(),
                            )}
                          </span>
                        )}
                      </span>
                    </button>
                  ))
                )
              ) : dirError && rootEntries.length === 0 ? (
                retryAlert(dirError)
              ) : rootLoading && rootEntries.length === 0 ? (
                <div style={{ padding: 28, textAlign: "center" }}>
                  <Spin size="small" />
                </div>
              ) : rootEntries.length === 0 ? (
                <div
                  style={{
                    padding: "24px 12px",
                    textAlign: "center",
                    fontSize: 12,
                    color: "var(--ws-ink-3)",
                  }}
                >
                  当前目录为空
                </div>
              ) : (
                renderTreeNodes(rootEntries, 0)
              )}
            </div>
          </Dropdown>
          {(!compact || embedded) && (
            <div className={styles.explorerFooter}>
              <button
                type="button"
                className={styles.footerActionBtn}
                onClick={menu.newFolder}
                disabled={!workspace || !canWrite}
              >
                <FolderPlus size={14} />
                <span>添加文件夹</span>
              </button>
            </div>
          )}
        </>
      )}

      {!preview && activeTab === "git" && (
        <div className={styles.explorerScroll}>
          {gitLoading ? (
            <div style={{ padding: 28, textAlign: "center" }}>
              <Spin size="small" />
            </div>
          ) : gitError && !gitStatus ? (
            retryAlert(gitError)
          ) : !gitStatus?.is_repo ? (
            <div
              style={{
                padding: "28px 14px",
                textAlign: "center",
                fontSize: 12,
                color: "var(--ws-ink-3)",
              }}
            >
              当前工作区不是 Git 仓库
            </div>
          ) : gitStatus.files.length === 0 ? (
            <div
              style={{
                padding: "28px 14px",
                textAlign: "center",
                fontSize: 12,
                color: "var(--ws-ink-3)",
              }}
            >
              工作区干净，暂无未提交改动
            </div>
          ) : (
            gitStatus.files.map((item) => {
              const key = `${item.staged ? "s" : "w"}:${item.path}`;
              const selected = activeGitPath === key;
              return (
                <button
                  key={key}
                  type="button"
                  className={`${styles.treeRow} ${
                    selected ? styles.treeRowActive : ""
                  }`}
                  data-testid={
                    compact ? `companion-git-file-${item.path}` : undefined
                  }
                  title={item.path}
                  onClick={() => onSelectGitFile(item)}
                >
                  <span
                    className={`${styles.gitStatusChar} ${
                      styles[`gitStatus_${item.status}`] ?? ""
                    }`}
                  >
                    {gitStatusLetter(item.status)}
                  </span>
                  <span className={styles.treeLabel}>{item.path}</span>
                </button>
              );
            })
          )}
        </div>
      )}

      {!preview && (!compact || embedded) && activeTab === "memory" && (
        <div className={styles.explorerScroll}>
          {memoriesLoading ? (
            <div style={{ padding: 28, textAlign: "center" }}>
              <Spin size="small" />
            </div>
          ) : memories.length === 0 ? (
            <div
              style={{
                padding: "28px 14px",
                textAlign: "center",
                fontSize: 12,
                color: "var(--ws-ink-3)",
              }}
            >
              未发现工作区说明或记忆文件（如 AGENTS.md / MEMORY.md / README.md）
            </div>
          ) : (
            memories.map((entry) => (
              <button
                key={entry.path}
                type="button"
                className={`${styles.treeRow} ${
                  activeFilePath === entry.path ? styles.treeRowActive : ""
                }`}
                title={entry.path}
                onClick={() => onSelectFile(entry)}
              >
                <span className={styles.treeIcon} aria-hidden>
                  <FileText size={14} />
                </span>
                <span className={styles.treeLabel}>{entry.path}</span>
              </button>
            ))
          )}
        </div>
      )}

      {menu.dialog}
    </section>
  );
}
