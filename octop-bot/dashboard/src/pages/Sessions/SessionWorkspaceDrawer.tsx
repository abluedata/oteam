import { useTranslation } from "react-i18next";
import { Button, Drawer, Empty, Tag, Tooltip, Typography, message } from "antd";
import {
  ArrowLeft,
  ExternalLink,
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
import { workspacesApi } from "../../api/modules/workspaces";
import { apiErrorMessage } from "../../utils/apiError";
import { copyText } from "../../utils/copyText";
import { saveBlobAsFile } from "../../utils/saveBlobAsFile";
import { fileBasename } from "../OctopBot/aiTeam/taskFileProbe";
import WorkspaceExplorerPane from "../Workspaces/WorkspaceExplorerPane";
import WorkspaceFileStage from "../Workspaces/WorkspaceFileStage";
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

  const workspace = workspaceId
    ? {
        id: workspaceId,
        name: workspaceName,
        branch: resolvedBranch,
        is_git_repo: gitStatus?.is_repo ?? Boolean(resolvedBranch),
        changed_count: changedCount,
        display_path: "",
        root_path: "",
      }
    : null;
  const diffFile = tab === "git" ? activeGitFile : null;
  const selectedFile = tab === "files" ? activeFile : null;
  const closePreview = diffFile ? onClearActiveGitFile : onClearActiveFile;
  const downloadFile = async (path: string) => {
    if (!workspaceId) return;
    try {
      const blob = await workspacesApi.fetchFileBlob(workspaceId, path, false);
      saveBlobAsFile(blob, fileBasename(path));
    } catch (error) {
      message.error(apiErrorMessage(error, "下载文件失败"));
    }
  };
  const preview = (diffFile || selectedFile) && (
    <>
      <div style={{ padding: "3px 8px", flexShrink: 0 }}>
        <Button
          size="small"
          type="text"
          icon={<ArrowLeft size={13} />}
          onClick={closePreview}
        >
          {diffFile
            ? t("workspaceSessions.backToChanges", "变更列表")
            : t("workspaceSessions.backToFiles", "文件树")}
        </Button>
      </div>
      <WorkspaceFileStage
        compact
        workspace={workspace}
        activeEntry={selectedFile}
        fileText={fileText}
        fileLoading={fileLoading}
        fileError={fileError}
        isBinary={fileBinary}
        gitDiff={diffFile ? gitDiff : null}
        diffPath={diffFile?.path}
        gitDiffLoading={gitDiffLoading}
        gitDiffError={gitDiffError}
        onRetryDiff={diffFile ? () => onSelectGitFile(diffFile) : undefined}
        viewKind={diffFile ? "diff" : "file"}
        onViewKindChange={() => {}}
        fullscreen={false}
        onCloseFile={closePreview}
        onCopyPath={(path) => {
          void copyText(path);
        }}
        onDownload={(path) => {
          void downloadFile(path);
        }}
        quickEntries={[]}
        onSelectFile={onSelectFile}
      />
    </>
  );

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
        <WorkspaceExplorerPane
          compact
          workspace={workspace}
          preview={preview}
          activeTab={tab}
          onTabChange={(value) => {
            if (value !== "memory") onTabChange(value);
          }}
          filterQuery={searchQuery}
          onFilterQueryChange={onSearchChange}
          searchResults={searchResults}
          searchLoading={searchLoading}
          dirCache={dirCache}
          expandedDirs={expandedDirs}
          loadingDirs={loadingDirs}
          activeFilePath={activeFile?.path ?? null}
          activeGitPath={
            activeGitFile
              ? `${activeGitFile.staged ? "s" : "w"}:${activeGitFile.path}`
              : null
          }
          gitStatus={gitStatus}
          gitLoading={gitLoading}
          gitError={gitError}
          dirError={dirError}
          onToggleDir={onToggleDir}
          onSelectFile={onSelectFile}
          onSelectGitFile={onSelectGitFile}
          onRefresh={onRefresh}
        />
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
