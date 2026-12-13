import { useEffect } from "react";
import type {
  LocalSessionSummary,
  LocalSessionWorkspaceGroup,
} from "../../api/modules/localSessions";
import { SessionQuickSwitcherModal } from "./SessionQuickSwitcherModal";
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
  activeBranch: string | null;
  drawerWorkspace: ReturnType<typeof useSessionWorkspaceState>;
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
  activeBranch,
  drawerWorkspace,
  allSessions,
  workspaces,
  onSelectSession,
  onCreateInWorkspace,
  onOpenFullWorkspace,
}: Props) {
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
        activeFile={drawerWorkspace.activeFile}
        onClearActiveFile={drawerWorkspace.clearActiveFile}
        fileText={drawerWorkspace.fileText}
        fileBinary={drawerWorkspace.fileBinary}
        fileLoading={drawerWorkspace.fileLoading}
        fileError={drawerWorkspace.fileError}
        activeGitFile={drawerWorkspace.activeGitFile}
        onClearActiveGitFile={drawerWorkspace.clearActiveGitFile}
        gitDiff={drawerWorkspace.gitDiff}
        gitDiffLoading={drawerWorkspace.gitDiffLoading}
        onToggleDir={drawerWorkspace.toggleDir}
        onSelectFile={(entry) => void drawerWorkspace.selectFile(entry)}
        onSelectGitFile={(file) => void drawerWorkspace.selectGitFile(file)}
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
