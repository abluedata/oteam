import { Modal } from "antd";
import { useTranslation } from "react-i18next";
import { SessionInitPanel } from "./SessionInitPanel";
import { useEffect } from "react";
import type {
  LocalSessionSummary,
  LocalSessionWorkspaceGroup,
} from "../../api/modules/localSessions";
import { SessionQuickSwitcherModal } from "./SessionQuickSwitcherModal";
import type { SessionWorkspaceLink } from "./sessionWorkspaceLinkNavigation";
import { SessionWorkspaceDrawer } from "./SessionWorkspaceDrawer";
import type {
  CompanionDrawerTab,
  useSessionWorkspaceState,
} from "./useSessionWorkspaceState";

interface Props {
  narrow: boolean;
  canSplit: boolean;
  drawerOpen: boolean;
  drawerTab: CompanionDrawerTab;
  onDrawerTabChange: (tab: CompanionDrawerTab) => void;
  onCloseDrawer: () => void;
  quickOpen: boolean;
  onQuickOpenChange: (next: boolean | ((prev: boolean) => boolean)) => void;
  activeWorkspaceId: string | null;
  activeWorkspaceName: string;
  onAttach?: (path: string) => void;
  activeBranch: string | null;
  drawerWorkspace: ReturnType<typeof useSessionWorkspaceState>;
  fileLink?: SessionWorkspaceLink | null;
  allSessions: LocalSessionSummary[];
  workspaces: LocalSessionWorkspaceGroup[];
  onSelectSession: (
    session: LocalSessionSummary,
    options?: { split?: boolean },
  ) => void;
  onCreateInWorkspace: (
    workspaceId: string,
    options?: { split?: boolean },
  ) => void;
  onOpenFullWorkspace: () => void;
}

export function SessionsWorkbenchOverlays({
  narrow,
  canSplit,
  drawerOpen,
  drawerTab,
  onDrawerTabChange,
  onCloseDrawer,
  quickOpen,
  onQuickOpenChange,
  activeWorkspaceId,
  activeWorkspaceName,
  onAttach,
  activeBranch,
  drawerWorkspace,
  fileLink,
  allSessions,
  workspaces,
  onSelectSession,
  onCreateInWorkspace,
  onOpenFullWorkspace,
}: Props) {
  const workspace = workspaces.find(
    (item) => item.workspace_id === activeWorkspaceId,
  );
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        onQuickOpenChange((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onQuickOpenChange]);

  return (
    <>
      <SessionWorkspaceDrawer
        open={drawerOpen}
        narrow={narrow}
        tab={drawerTab}
        onTabChange={onDrawerTabChange}
        workspaceId={activeWorkspaceId}
        workspaceName={activeWorkspaceName}
        branch={activeBranch}
        registered={drawerWorkspace.registered}
        fileLink={
          drawerOpen && fileLink?.workspaceId === activeWorkspaceId
            ? fileLink
            : null
        }
        onRevealFile={drawerWorkspace.revealFile}
        canWrite={workspace?.can_write}
        workspacePath={workspace?.workspace_path}
        onAttach={onAttach}
        gitStatus={drawerWorkspace.gitStatus}
        changedCount={drawerWorkspace.changedCount}
        gitLoading={drawerWorkspace.gitLoading}
        gitError={drawerWorkspace.gitError}
        dirError={drawerWorkspace.dirError}
        gitDiffError={drawerWorkspace.gitDiffError}
        dirCache={drawerWorkspace.dirCache}
        expandedDirs={drawerWorkspace.expandedDirs}
        loadingDirs={drawerWorkspace.loadingDirs}
        searchQuery={drawerWorkspace.searchQuery}
        onSearchChange={drawerWorkspace.setSearchQuery}
        searchResults={drawerWorkspace.searchResults}
        searchLoading={drawerWorkspace.searchLoading}
        onClearActiveFile={drawerWorkspace.clearActiveFile}
        fileText={drawerWorkspace.fileText}
        onFileSaved={drawerWorkspace.setFileText}
        fileBinary={drawerWorkspace.fileBinary}
        fileLoading={drawerWorkspace.fileLoading}
        fileError={drawerWorkspace.fileError}
        onClearActiveGitFile={drawerWorkspace.clearActiveGitFile}
        gitDiff={drawerWorkspace.gitDiff}
        gitDiffLoading={drawerWorkspace.gitDiffLoading}
        onToggleDir={drawerWorkspace.toggleDir}
        onSelectFile={drawerWorkspace.selectFile}
        onSelectGitFile={drawerWorkspace.selectGitFile}
        onRefresh={drawerWorkspace.refresh}
        onOpenFullWorkspace={onOpenFullWorkspace}
        onClose={onCloseDrawer}
      />

      <SessionQuickSwitcherModal
        open={quickOpen}
        sessions={allSessions}
        workspaces={workspaces}
        canSplit={canSplit}
        onClose={() => onQuickOpenChange(false)}
        onSelectSession={onSelectSession}
        onCreateInWorkspace={onCreateInWorkspace}
      />
    </>
  );
}

export function SessionScopeModal({
  open,
  onClose,
  onReload,
}: {
  open: boolean;
  onClose: () => void;
  onReload: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={680}
      destroyOnHidden
      title={t(
        "workspaceSessions.initModalTitle",
        "初始化 / 调整工作区会话范围",
      )}
    >
      {open ? (
        <SessionInitPanel
          isModal
          onCompleted={() => {
            onClose();
            onReload();
          }}
          onCancel={onClose}
        />
      ) : null}
    </Modal>
  );
}
