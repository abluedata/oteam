import { useTranslation } from "react-i18next";
import { Tooltip } from "antd";
import { ArrowLeft, Folder, Maximize2, PanelRight, X } from "lucide-react";
import type {
  LocalSessionMessage,
  LocalSessionSummary,
  LocalSessionWorkspaceGroup,
} from "../../api/modules/localSessions";
import { SessionMoreActionsPopover } from "./SessionMoreActionsPopover";
import styles from "./Sessions.module.less";

interface Props {
  mode: "new" | "session";
  session?: LocalSessionSummary | null;
  messages?: LocalSessionMessage[];
  workspaces?: LocalSessionWorkspaceGroup[];
  title: string;
  workspaceId: string;
  workspaceName: string;
  directWorkspace: boolean;
  isRunning: boolean;
  showCancel: boolean;
  cancelling: boolean;
  narrow: boolean;
  paneCount: number;
  isActivePane: boolean;
  isLastPane: boolean;
  canSplit: boolean;
  terminalMode?: boolean;
  changedCount?: number;
  drawerOpen?: boolean;
  onBack: () => void;
  onCancel: () => void;
  onOpenWorkspace: (workspaceId: string) => void;
  onToggleDrawer?: (tab?: "files" | "git") => void;
  onMaximizePane?: () => void;
  onSplitNew?: () => void;
  onSplitDown?: () => void;
  onNewTab?: () => void;
  onToggleTerminalMode?: () => void;
  onClosePane?: () => void;
}

/**
 * Multi-pane split column header (Image 1):
 * Active column receives a soft brand-tinted surface; inactive columns stay
 * neutral. Right-edge controls follow Mira's compact triad: Maximize, More, Close.
 */
export function ExternalSessionHeader({
  mode,
  session = null,
  messages,
  workspaces,
  title,
  workspaceId,
  workspaceName,
  directWorkspace,
  isRunning,
  showCancel,
  cancelling,
  narrow,
  paneCount,
  isActivePane,
  canSplit,
  terminalMode = false,
  changedCount = 0,
  drawerOpen = false,
  onBack,
  onCancel,
  onOpenWorkspace,
  onToggleDrawer,
  onMaximizePane,
  onSplitNew,
  onSplitDown,
  onNewTab,
  onToggleTerminalMode,
  onClosePane,
}: Props) {
  const { t } = useTranslation();
  const isSplit = paneCount > 1;

  const resolvedTitle =
    mode === "new"
      ? t("workspaceSessions.newSession", "新建会话")
      : title || t("workspaceSessions.untitledSession", "未命名会话");

  return (
    <header
      data-testid="session-pane-header"
      className={`${styles.paneHeader} ${
        isSplit && isActivePane ? styles.paneHeaderActive : ""
      }`}
    >
      <div className={styles.paneHeaderLeft}>
        {narrow && (
          <button
            type="button"
            className={styles.iconBtn}
            aria-label={t("workspaceSessions.backToList", "返回会话")}
            onClick={onBack}
          >
            <ArrowLeft size={14} />
          </button>
        )}
        {workspaceName && (
          <>
            <Folder size={12} className={styles.wsIcon} />
            <span className={styles.paneHeaderWs} title={workspaceName}>
              {workspaceName}
            </span>
            <span className={styles.paneHeaderSep}>/</span>
          </>
        )}
        <span className={styles.paneHeaderTitle} title={resolvedTitle}>
          {resolvedTitle}
        </span>
        {isRunning && (
          <span
            className={styles.sessionRowRunningDot}
            aria-label={t("workspaceSessions.statusRunning", "运行中")}
          />
        )}
      </div>

      <div className={styles.paneHeaderActions}>
        {workspaceId && onToggleDrawer && (
          <Tooltip
            title={
              changedCount > 0
                ? t("workspaceSessions.toggleDrawerWithChanges", {
                    count: changedCount,
                    defaultValue: `在会话旁查看文件与 ${changedCount} 处 Git 改动`,
                  })
                : t(
                    "workspaceSessions.toggleDrawer",
                    "在会话旁展开文件树与 Git 改动",
                  )
            }
          >
            <button
              type="button"
              className={styles.iconBtn}
              data-testid="toggle-workspace-drawer-btn"
              aria-pressed={drawerOpen && isActivePane}
              aria-label={t(
                "workspaceSessions.toggleDrawer",
                "在会话旁展开文件树与 Git 改动",
              )}
              style={
                drawerOpen && isActivePane
                  ? {
                      color: "var(--fn-color-brand)",
                      background: "var(--fn-bg-hover)",
                    }
                  : undefined
              }
              onClick={() => onToggleDrawer(changedCount > 0 ? "git" : "files")}
            >
              <PanelRight size={13} />
            </button>
          </Tooltip>
        )}
        {isSplit && onMaximizePane && (
          <Tooltip
            title={t("workspaceSessions.maximizePane", "单独查看此会话")}
          >
            <button
              type="button"
              className={styles.iconBtn}
              data-testid="pane-maximize-btn"
              aria-label={t("workspaceSessions.maximizePane", "单独查看此会话")}
              onClick={onMaximizePane}
            >
              <Maximize2 size={13} />
            </button>
          </Tooltip>
        )}
        <SessionMoreActionsPopover
          session={mode === "session" ? session : null}
          messages={messages}
          workspaceId={workspaceId}
          directWorkspace={directWorkspace}
          workspaces={workspaces}
          narrow={narrow}
          canSplit={canSplit}
          terminalMode={terminalMode}
          showCancel={showCancel}
          cancelling={cancelling}
          iconSize={13}
          onNewTab={onNewTab}
          onToggleTerminalMode={onToggleTerminalMode}
          onSplitRight={onSplitNew}
          onSplitDown={onSplitDown}
          onToggleDrawer={onToggleDrawer}
          onOpenWorkspace={onOpenWorkspace}
          onCancel={onCancel}
        />
        {isSplit && onClosePane && (
          <Tooltip title={t("workspaceSessions.closePane", "关闭此栏")}>
            <button
              type="button"
              className={styles.iconBtn}
              data-testid="pane-close-btn"
              aria-label={t("workspaceSessions.closePane", "关闭此栏")}
              onClick={onClosePane}
            >
              <X size={13} />
            </button>
          </Tooltip>
        )}
      </div>
    </header>
  );
}
