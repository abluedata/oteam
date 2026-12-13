import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Input,
  Segmented,
  Spin,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  RefreshCw,
  X,
} from "lucide-react";
import type {
  StandaloneWorkspaceFileEntry,
  StandaloneWorkspaceGitDiff,
  StandaloneWorkspaceGitFile,
  StandaloneWorkspaceGitStatus,
} from "../../api/modules/workspaces";
import CodePreview from "../../components/CodePreview";
import LazyMarkdown from "../../components/Markdown/LazyMarkdown";
import { SessionWorkspaceGitTab } from "./SessionWorkspaceGitTab";
import type { CompanionDrawerTab } from "./useSessionWorkspaceState";

interface Props {
  open: boolean;
  narrow: boolean;
  tab: CompanionDrawerTab;
  onTabChange: (tab: CompanionDrawerTab) => void;
  workspaceId: string | null;
  workspaceName: string;
  branch: string | null;
  registered: boolean;
  gitStatus: StandaloneWorkspaceGitStatus | null;
  changedCount: number;
  gitLoading: boolean;
  gitError?: string;
  dirError?: string;
  gitDiffError?: string;
  dirCache: Record<string, StandaloneWorkspaceFileEntry[]>;
  expandedDirs: Set<string>;
  loadingDirs: Set<string>;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  searchResults: StandaloneWorkspaceFileEntry[];
  searchLoading: boolean;
  activeFile: StandaloneWorkspaceFileEntry | null;
  onClearActiveFile: () => void;
  fileText: string;
  fileBinary: boolean;
  fileLoading: boolean;
  fileError: string;
  activeGitFile: StandaloneWorkspaceGitFile | null;
  onClearActiveGitFile: () => void;
  gitDiff: StandaloneWorkspaceGitDiff | null;
  gitDiffLoading: boolean;
  onToggleDir: (dirPath: string) => void;
  onSelectFile: (entry: StandaloneWorkspaceFileEntry) => void;
  onSelectGitFile: (file: StandaloneWorkspaceGitFile) => void;
  onRefresh: () => void;
  onOpenFullWorkspace: () => void;
  onClose: () => void;
}

export function SessionWorkspaceDrawer({
  open,
  narrow,
  tab,
  onTabChange,
  workspaceId,
  workspaceName,
  branch,
  registered,
  gitStatus,
  changedCount,
  gitLoading,
  gitError = "",
  dirError = "",
  gitDiffError = "",
  dirCache,
  expandedDirs,
  loadingDirs,
  searchQuery,
  onSearchChange,
  searchResults,
  searchLoading,
  activeFile,
  onClearActiveFile,
  fileText,
  fileBinary,
  fileLoading,
  fileError,
  activeGitFile,
  onClearActiveGitFile,
  gitDiff,
  gitDiffLoading,
  onToggleDir,
  onSelectFile,
  onSelectGitFile,
  onRefresh,
  onOpenFullWorkspace,
  onClose,
}: Props) {
  const { t } = useTranslation();
  if (!open) return null;

  const resolvedBranch = gitStatus?.branch || branch;

  const renderTree = (
    entries: StandaloneWorkspaceFileEntry[],
    depth: number,
  ): ReactNode =>
    entries.map((entry) => {
      const expanded = entry.is_dir && expandedDirs.has(entry.path);
      const loading = entry.is_dir && loadingDirs.has(entry.path);
      const children = entry.is_dir ? dirCache[entry.path] ?? [] : [];
      const isMd = /\.(md|markdown)$/i.test(entry.name);
      return (
        <div key={entry.path}>
          <button
            type="button"
            data-testid={`companion-tree-${entry.path}`}
            onClick={() =>
              entry.is_dir ? onToggleDir(entry.path) : onSelectFile(entry)
            }
            style={{
              width: "100%",
              border: "none",
              background: "transparent",
              padding: "5px 8px",
              paddingInlineStart: 8 + depth * 14,
              display: "flex",
              alignItems: "center",
              gap: 6,
              cursor: "pointer",
              color: "inherit",
              textAlign: "left",
              fontSize: 12.5,
              borderRadius: 6,
            }}
          >
            <span
              style={{
                width: 12,
                display: "inline-flex",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              {entry.is_dir ? (
                expanded ? (
                  <ChevronDown size={12} />
                ) : (
                  <ChevronRight size={12} />
                )
              ) : null}
            </span>
            <span
              style={{ display: "inline-flex", flexShrink: 0, opacity: 0.7 }}
            >
              {entry.is_dir ? (
                expanded ? (
                  <FolderOpen size={13} />
                ) : (
                  <Folder size={13} />
                )
              ) : isMd ? (
                <FileText size={13} />
              ) : (
                <FileCode2 size={13} />
              )}
            </span>
            <Typography.Text ellipsis style={{ flex: 1, fontSize: 12.5 }}>
              {entry.name}
            </Typography.Text>
            {loading && <Spin size="small" />}
          </button>
          {expanded && children.length > 0 && renderTree(children, depth + 1)}
        </div>
      );
    });

  const panelContent = (
    <div
      data-testid="session-workspace-drawer"
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        background: "var(--fn-bg-primary)",
      }}
    >
      <div
        style={{
          padding: "7px 12px",
          borderBottom: "1px solid var(--fn-border-primary)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          minHeight: 40,
          boxSizing: "border-box",
          flexShrink: 0,
        }}
      >
        <div
          style={{
            minWidth: 0,
            flex: 1,
            display: "flex",
            alignItems: "center",
            gap: 6,
            overflow: "hidden",
          }}
        >
          <FolderOpen size={14} style={{ flexShrink: 0, opacity: 0.75 }} />
          <Typography.Text strong ellipsis style={{ fontSize: 13 }}>
            {workspaceName || t("nav.workspaces", "工作区")}
          </Typography.Text>
          {resolvedBranch && (
            <Tag
              style={{
                marginInlineEnd: 0,
                fontSize: 11,
                display: "inline-flex",
                alignItems: "center",
                gap: 3,
              }}
            >
              <GitBranch size={10} />
              <span>{resolvedBranch}</span>
            </Tag>
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
          {registered && (
            <Tooltip title={t("common.refresh", "刷新")}>
              <Button
                size="small"
                type="text"
                icon={<RefreshCw size={13} />}
                onClick={onRefresh}
                aria-label={t("common.refresh", "刷新")}
              />
            </Tooltip>
          )}
          <Tooltip
            title={t("workspaceSessions.openFullWorkspace", "在工作区页打开")}
          >
            <Button
              size="small"
              type="text"
              icon={<ExternalLink size={13} />}
              onClick={onOpenFullWorkspace}
              aria-label={t(
                "workspaceSessions.openFullWorkspace",
                "在工作区页打开",
              )}
            />
          </Tooltip>
          <Tooltip title={t("common.close", "关闭")}>
            <Button
              size="small"
              type="text"
              icon={<X size={14} />}
              data-testid="close-workspace-drawer-btn"
              onClick={onClose}
              aria-label={t("common.close", "关闭")}
            />
          </Tooltip>
        </div>
      </div>

      {!registered || !workspaceId ? (
        <div
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
          }}
        >
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t(
              "workspaceSessions.drawerUnregistered",
              "该目录尚未加入工作区，前往「工作区」登记后即可在会话旁浏览文件与改动。",
            )}
          >
            <Button size="small" type="primary" onClick={onOpenFullWorkspace}>
              {t("workspaceSessions.manageWorkspaces", "管理工作区")}
            </Button>
          </Empty>
        </div>
      ) : (
        <>
          <div style={{ padding: "8px 12px 6px", flexShrink: 0 }}>
            <Segmented
              block
              size="small"
              value={tab}
              onChange={(val) => onTabChange(val as CompanionDrawerTab)}
              options={[
                {
                  value: "files",
                  label: t("workspaceSessions.drawerFilesTab", "文件"),
                },
                {
                  value: "git",
                  label: `${t(
                    "workspaceSessions.drawerGitTab",
                    "Git 变更",
                  )} (${changedCount})`,
                },
              ]}
            />
          </div>

          {tab === "files" ? (
            activeFile ? (
              <div
                style={{
                  flex: 1,
                  minHeight: 0,
                  display: "flex",
                  flexDirection: "column",
                }}
              >
                <div
                  style={{
                    padding: "4px 10px",
                    borderBottom: "1px solid var(--fn-border-primary)",
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    flexShrink: 0,
                  }}
                >
                  <Button
                    size="small"
                    type="text"
                    icon={<ArrowLeft size={13} />}
                    onClick={onClearActiveFile}
                  >
                    {t("workspaceSessions.backToFiles", "文件树")}
                  </Button>
                  <Typography.Text
                    ellipsis
                    type="secondary"
                    style={{ fontSize: 12, flex: 1 }}
                  >
                    {activeFile.path}
                  </Typography.Text>
                </div>
                <div
                  style={{
                    flex: 1,
                    minHeight: 0,
                    overflow: "auto",
                    padding: /\.(md|markdown)$/i.test(activeFile.name)
                      ? "10px 14px"
                      : 0,
                  }}
                >
                  {fileLoading ? (
                    <div style={{ padding: 24, textAlign: "center" }}>
                      <Spin size="small" />
                    </div>
                  ) : fileError ? (
                    <div style={{ padding: 12 }}>
                      <Alert type="error" showIcon message={fileError} />
                    </div>
                  ) : fileBinary ? (
                    <div style={{ padding: 16 }}>
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description={t(
                          "workspaceSessions.drawerBinaryHint",
                          "二进制文件请在完整工作区页查看",
                        )}
                      />
                    </div>
                  ) : /\.(md|markdown)$/i.test(activeFile.name) ? (
                    <LazyMarkdown content={fileText} />
                  ) : (
                    <CodePreview
                      path={activeFile.path}
                      value={fileText}
                      height="100%"
                      borderless
                    />
                  )}
                </div>
              </div>
            ) : (
              <div
                style={{
                  flex: 1,
                  minHeight: 0,
                  display: "flex",
                  flexDirection: "column",
                }}
              >
                <div style={{ padding: "0 12px 8px", flexShrink: 0 }}>
                  <Input.Search
                    size="small"
                    allowClear
                    value={searchQuery}
                    onChange={(e) => onSearchChange(e.target.value)}
                    placeholder={t(
                      "workspaceSessions.drawerSearchFiles",
                      "搜索工作区文件",
                    )}
                  />
                </div>
                <div
                  style={{
                    flex: 1,
                    minHeight: 0,
                    overflowY: "auto",
                    padding: "0 6px 12px",
                  }}
                >
                  {searchQuery.trim() ? (
                    searchLoading ? (
                      <div style={{ padding: 20, textAlign: "center" }}>
                        <Spin size="small" />
                      </div>
                    ) : searchResults.length === 0 ? (
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description={t(
                          "workspaceSessions.drawerNoFiles",
                          "没有匹配的文件",
                        )}
                      />
                    ) : (
                      renderTree(searchResults, 0)
                    )
                  ) : dirError && !(dirCache["."]?.length > 0) ? (
                    <div style={{ padding: 8 }}>
                      <Alert
                        type="error"
                        showIcon
                        message={dirError}
                        action={
                          <Button size="small" onClick={onRefresh}>
                            {t("common.retry", "重试")}
                          </Button>
                        }
                      />
                    </div>
                  ) : loadingDirs.has(".") && !(dirCache["."]?.length > 0) ? (
                    <div style={{ padding: 20, textAlign: "center" }}>
                      <Spin size="small" />
                    </div>
                  ) : (dirCache["."] ?? []).length === 0 ? (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={t(
                        "workspaceSessions.drawerEmptyDir",
                        "目录为空",
                      )}
                    />
                  ) : (
                    renderTree(dirCache["."] ?? [], 0)
                  )}
                </div>
              </div>
            )
          ) : (
            <SessionWorkspaceGitTab
              gitStatus={gitStatus}
              gitLoading={gitLoading}
              gitError={gitError}
              activeGitFile={activeGitFile}
              gitDiff={gitDiff}
              gitDiffLoading={gitDiffLoading}
              gitDiffError={gitDiffError}
              onSelectGitFile={onSelectGitFile}
              onClearActiveGitFile={onClearActiveGitFile}
              onRefresh={onRefresh}
            />
          )}
        </>
      )}
    </div>
  );

  if (narrow) {
    return (
      <Drawer
        open={open}
        onClose={onClose}
        placement="right"
        width="100%"
        closable={false}
        styles={{ body: { padding: 0 } }}
      >
        {panelContent}
      </Drawer>
    );
  }

  return (
    <aside
      style={{
        flex: "0 0 388px",
        width: 388,
        minWidth: 340,
        maxWidth: 420,
        height: "100%",
        borderInlineStart: "1px solid var(--fn-border-primary)",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {panelContent}
    </aside>
  );
}
