import type { ReactNode } from "react";
import type {
  LocalSessionSummary,
  LocalSessionWorkspaceGroup,
} from "../../api/modules/localSessions";
import { SessionTabStrip, type SessionTabDescriptor } from "./SessionTabStrip";
import type { SessionPane } from "./useSessionPanes";
import styles from "./Sessions.module.less";

interface Props {
  tabs: SessionTabDescriptor[];
  activePane: SessionPane;
  narrow: boolean;
  canSplit: boolean;
  activeWorkspaceId: string;
  activeDirectWorkspace: boolean;
  activeResolved: LocalSessionSummary | null;
  workspaces: LocalSessionWorkspaceGroup[];
  terminalMode: boolean;
  changedCount: number;
  drawerOpen: boolean;
  onBack: () => void;
  onSelectTab: (paneId: string) => void;
  onCloseTab: (paneId: string | string[]) => void;
  onNewTab: () => void;
  onSwitchToSplit: () => void;
  onSplitDown: () => void;
  onToggleTerminalMode: () => void;
  onToggleDrawer: (tab?: "files" | "git") => void;
  onOpenWorkspace: (workspaceId: string) => void;
  paneContent: ReactNode;
}

export function SessionSinglePaneView({
  tabs,
  activePane,
  narrow,
  canSplit,
  activeWorkspaceId,
  activeDirectWorkspace,
  activeResolved,
  workspaces,
  terminalMode,
  changedCount,
  drawerOpen,
  onBack,
  onSelectTab,
  onCloseTab,
  onNewTab,
  onSwitchToSplit,
  onSplitDown,
  onToggleTerminalMode,
  onToggleDrawer,
  onOpenWorkspace,
  paneContent,
}: Props) {
  return (
    <>
      <div data-testid="session-pane-header">
        <SessionTabStrip
          tabs={tabs}
          activePaneId={activePane.id}
          narrow={narrow}
          canSplit={canSplit}
          activeWorkspaceId={activeWorkspaceId}
          activeDirectWorkspace={activeDirectWorkspace}
          activeSession={activePane.mode === "new" ? null : activeResolved}
          workspaces={workspaces}
          terminalMode={terminalMode}
          changedCount={changedCount}
          drawerOpen={drawerOpen}
          onBack={onBack}
          onSelectTab={onSelectTab}
          onCloseTab={onCloseTab}
          onNewTab={onNewTab}
          onSwitchToSplit={onSwitchToSplit}
          onSplitDown={onSplitDown}
          onToggleTerminalMode={onToggleTerminalMode}
          onToggleDrawer={onToggleDrawer}
          onOpenWorkspace={onOpenWorkspace}
        />
      </div>
      <div
        key={activePane.id}
        data-testid={`session-pane-${activePane.id}`}
        className={styles.singlePaneHost}
      >
        {paneContent}
      </div>
    </>
  );
}
