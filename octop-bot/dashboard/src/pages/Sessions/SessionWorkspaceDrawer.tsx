import { useCallback, useState, useEffect, useMemo } from "react";
import { PreviewTabs, type PreviewTab } from "./SessionWorkspacePreview";
import styles from "./SessionWorkspaceDrawer.module.less";
import workspaceStyles from "../Workspaces/index.module.less";
import { useTranslation } from "react-i18next";
import { Button, Drawer, Empty, Tooltip, Typography } from "antd";
import { modal } from "../../utils/antdModal";
import { message } from "../../utils/antdMessage";
import { ArrowLeft, ExternalLink, GitBranch, RefreshCw, X } from "lucide-react";
import type {
  StandaloneWorkspaceFileEntry,
  StandaloneWorkspaceMemoryEntry,
  StandaloneWorkspaceGitDiff,
  StandaloneWorkspaceGitFile,
  StandaloneWorkspaceGitStatus,
} from "../../api/modules/workspaces";
import { workspacesApi } from "../../api/modules/workspaces";
import { apiErrorMessage } from "../../utils/apiError";
import { copyText } from "../../utils/copyText";
import { saveBlobAsFile } from "../../utils/saveBlobAsFile";
import {
  localSessionMediaEndpoint,
  localSessionsApi,
} from "../../api/modules/localSessions";
import type { SessionWorkspaceLink } from "./sessionWorkspaceLinkNavigation";
import { fileBasename } from "../OctopBot/aiTeam/taskFileProbe";
import { affected, type TreeChange } from "../Workspaces/workspaceTreeChange";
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
  workspacePath?: string;
  onAttach?: (path: string) => void;
  branch: string | null;
  registered: boolean;
  canWrite?: boolean;
  fileLink?: SessionWorkspaceLink | null;
  onRevealFile?: (path: string) => void;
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
  onClearActiveFile: () => void;
  fileText: string;
  onFileSaved: (content: string) => void;
  fileBinary: boolean;
  fileLoading: boolean;
  fileError: string;
  onClearActiveGitFile: () => void;
  gitDiff: StandaloneWorkspaceGitDiff | null;
  gitDiffLoading: boolean;
  onToggleDir: (dirPath: string) => void;
  onSelectFile: (
    entry: StandaloneWorkspaceFileEntry,
    localSessionKey?: string,
  ) => void;
  onSelectGitFile: (file: StandaloneWorkspaceGitFile) => void;
  onRefresh: (change?: TreeChange) => void;
  onOpenFullWorkspace: () => void;
  onClose: () => void;
}

export function SessionWorkspaceDrawer(props: Props) {
  if (!props.open) return null;
  return (
    <WorkspaceDock
      key={
        props.registered
          ? props.workspaceId
          : props.fileLink?.sessionKey || props.workspaceId
      }
      {...props}
    />
  );
}

function WorkspaceDock({
  open,
  narrow,
  tab,
  onTabChange,
  workspaceId,
  workspaceName,
  workspacePath,
  onAttach,
  branch,
  registered,
  canWrite,
  fileLink,
  onRevealFile,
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
  onClearActiveFile,
  fileText,
  onFileSaved,
  fileBinary,
  fileLoading,
  fileError,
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
  const [tabs, setTabs] = useState<PreviewTab[]>([]);
  const openPaths = useMemo(
    () =>
      new Set(
        tabs
          .filter((item) => item.kind === "file")
          .map((item) => item.entry.path),
      ),
    [tabs],
  );
  const [dirtyPaths, setDirtyPaths] = useState<Set<string>>(new Set());
  const onDirtyChange = (path: string, dirty: boolean) => {
    setDirtyPaths((old) => {
      const next = new Set(old);
      if (dirty) next.add(path);
      else next.delete(path);
      return next;
    });
  };
  const confirmDiscard = (items: PreviewTab[], proceed: () => void) => {
    if (
      !items.some(
        (item) => item.kind === "file" && dirtyPaths.has(item.entry.path),
      )
    ) {
      proceed();
      return;
    }
    modal.confirm({
      title: t("workspace.discardEdits"),
      okText: t("workspace.discardDraft"),
      cancelText: t("common.cancel"),
      onOk: proceed,
    });
  };
  const closeDrawer = () => confirmDiscard(tabs, onClose);
  const [active, setActive] = useState<PreviewTab | null>(null);
  const [memories, setMemories] = useState<StandaloneWorkspaceMemoryEntry[]>(
    [],
  );
  const [loadingMemory, setLoadingMemory] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!workspaceId || !registered || tab !== "memory") return;
    let cancelled = false;
    setLoadingMemory(true);
    workspacesApi
      .listMemories(workspaceId)
      .then(
        (result) => {
          if (!cancelled) setMemories(result.items);
        },
        (error) => {
          if (!cancelled) message.error(apiErrorMessage(error, "加载记忆失败"));
        },
      )
      .finally(() => {
        if (!cancelled) setLoadingMemory(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, registered, tab, revision]);

  useEffect(() => {
    if (!fullscreen) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFullscreen(false);
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [fullscreen]);

  const select = useCallback(
    (item: PreviewTab, localSessionKey?: string) => {
      setTabs((prev) =>
        prev.some((t) => t.key === item.key)
          ? prev.map((t) => (t.key === item.key ? item : t))
          : [...prev, item],
      );
      setActive(item);
      if (item.kind === "diff") onSelectGitFile(item.entry);
      else if (localSessionKey) onSelectFile(item.entry, localSessionKey);
      else onSelectFile(item.entry);
    },
    [onSelectFile, onSelectGitFile],
  );
  const [openedLink, setOpenedLink] = useState<SessionWorkspaceLink | null>(
    null,
  );
  useEffect(() => {
    if (!fileLink) return;
    const frame = window.requestAnimationFrame(() => {
      const entry = {
        path: fileLink.path,
        name: fileBasename(fileLink.path),
        is_dir: false,
        size: 0,
        modified_ms: 0,
      };
      setOpenedLink(fileLink);
      onRevealFile?.(fileLink.path);
      select(
        { key: "file:" + entry.path, kind: "file", entry },
        registered ? undefined : fileLink.sessionKey,
      );
    });
    return () => window.cancelAnimationFrame(frame);
  }, [fileLink, onRevealFile, registered, select]);
  const close = (items: PreviewTab[]) => {
    const remaining = narrow
      ? []
      : tabs.filter((t) => !items.some((item) => item.key === t.key));
    setTabs(remaining);
    setDirtyPaths(
      (old) =>
        new Set(
          remaining
            .filter((item) => item.kind === "file" && old.has(item.entry.path))
            .map((item) => item.entry.path),
        ),
    );
    if (!active || remaining.some((t) => t.key === active.key)) return;
    const next =
      remaining[
        Math.min(
          tabs.findIndex((t) => t.key === active.key),
          remaining.length - 1,
        )
      ];
    if (next) select(next);
    else {
      setActive(null);
      setFullscreen(false);
      onClearActiveFile();
      onClearActiveGitFile();
    }
  };

  const resolvedBranch = gitStatus?.branch || branch;

  const workspace = workspaceId
    ? {
        id: workspaceId,
        name: workspaceName,
        branch: resolvedBranch,
        is_git_repo: gitStatus?.is_repo ?? Boolean(resolvedBranch),
        changed_count: changedCount,
        display_path: "",
        root_path: workspacePath ?? "",
      }
    : null;
  const diffFile = active?.kind === "diff" ? active.entry : null;
  const selectedFile = active?.kind === "file" ? active.entry : null;
  const activeLink =
    openedLink?.path === selectedFile?.path ? openedLink : null;
  const localSessionKey = !registered ? activeLink?.sessionKey : undefined;
  const closePreview = () => {
    if (active) confirmDiscard(narrow ? tabs : [active], () => close([active]));
  };
  const downloadFile = async (path: string) => {
    if (!workspaceId) return;
    try {
      const blob = localSessionKey
        ? await localSessionsApi.fetchMediaBlob(localSessionKey, path)
        : await workspacesApi.fetchFileBlob(workspaceId, path, false);
      saveBlobAsFile(blob, fileBasename(path));
    } catch (error) {
      message.error(apiErrorMessage(error, "下载文件失败"));
    }
  };
  const preview = active && (
    <>
      {narrow ? (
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
      ) : (
        <PreviewTabs
          root={workspacePath}
          tabs={tabs}
          active={active}
          onSelect={select}
          dirtyPaths={dirtyPaths}
          onClose={(items) => confirmDiscard(items, () => close(items))}
        />
      )}
      <WorkspaceFileStage
        compact
        canWrite={registered && canWrite}
        highlightRange={activeLink?.highlightRange}
        fetchUrlOverride={
          localSessionKey && selectedFile
            ? localSessionMediaEndpoint(localSessionKey, selectedFile.path)
            : undefined
        }
        workspace={workspace}
        activeEntry={selectedFile}
        fileText={fileText}
        onFileSaved={onFileSaved}
        onDirtyChange={onDirtyChange}
        openPaths={openPaths}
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
        fullscreen={fullscreen}
        onToggleFullscreen={
          narrow ? undefined : () => setFullscreen((value) => !value)
        }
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
        className={styles.header}
        style={{
          padding: "10px 12px",
          paddingTop: "calc(10px + var(--octop-caption-top, 0px))",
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
          <div className={styles.identity}>
            <Typography.Text strong ellipsis style={{ fontSize: 14 }}>
              {workspaceName || t("nav.workspaces", "工作区")}
            </Typography.Text>
            {resolvedBranch && (
              <span title={resolvedBranch}>
                <GitBranch size={11} /> {resolvedBranch}
              </span>
            )}
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
          {registered && (
            <Tooltip title={t("common.refresh", "刷新")}>
              <Button
                size="small"
                type="text"
                icon={<RefreshCw size={13} />}
                onClick={() => {
                  onRefresh();
                  setRevision((v) => v + 1);
                }}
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
              onClick={closeDrawer}
              aria-label={t("common.close", "关闭")}
            />
          </Tooltip>
        </div>
      </div>

      {!registered && narrow && preview ? (
        preview
      ) : !registered || !workspaceId ? (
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
          embedded={!narrow || tab === "memory"}
          preview={narrow ? preview : null}
          memories={memories}
          memoriesLoading={loadingMemory}
          canWrite={canWrite}
          dirtyPaths={dirtyPaths}
          onChange={(change) => {
            if (change.removed)
              close(
                tabs.filter((item) =>
                  affected(item.entry.path, change.removed),
                ),
              );
            onRefresh(change);
            setRevision((value) => value + 1);
          }}
          onAttach={onAttach}
          onDownload={downloadFile}
          activeTab={tab}
          onTabChange={(value) => {
            if (!narrow) return onTabChange(value);
            confirmDiscard(tabs, () => {
              close(tabs);
              onTabChange(value);
            });
          }}
          filterQuery={searchQuery}
          onFilterQueryChange={onSearchChange}
          searchResults={searchResults}
          searchLoading={searchLoading}
          dirCache={dirCache}
          expandedDirs={expandedDirs}
          loadingDirs={loadingDirs}
          activeFilePath={selectedFile?.path ?? null}
          revealFilePath={activeLink?.path ?? null}
          activeGitPath={
            diffFile ? `${diffFile.staged ? "s" : "w"}:${diffFile.path}` : null
          }
          gitStatus={gitStatus}
          gitLoading={gitLoading}
          gitError={gitError}
          dirError={dirError}
          onToggleDir={onToggleDir}
          onSelectFile={(entry) =>
            select({ key: "file:" + entry.path, kind: "file", entry })
          }
          onSelectGitFile={(entry) =>
            select({
              key: (entry.staged ? "staged:" : "diff:") + entry.path,
              kind: "diff",
              entry,
            })
          }
          onRefresh={() => onRefresh()}
        />
      )}
    </div>
  );

  if (narrow) {
    return (
      <Drawer
        open={open}
        onClose={closeDrawer}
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
    <aside className={styles.dock} data-preview={Boolean(preview)}>
      {preview && (
        <section
          data-testid="session-workspace-preview"
          data-fullscreen={fullscreen}
          className={styles.preview + " " + workspaceStyles.compactExplorer}
        >
          {preview}
        </section>
      )}
      <div className={styles.explorer}>{panelContent}</div>
    </aside>
  );
}
