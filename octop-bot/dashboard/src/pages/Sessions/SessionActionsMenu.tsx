import { useTranslation } from "react-i18next";
import { Switch } from "antd";
import {
  BarChart3,
  ChevronRight,
  Columns2,
  Crosshair,
  ExternalLink,
  FileText,
  FolderOpen,
  List,
  MessageSquare,
  OctagonX,
  Plus,
  Rows2,
  SquareTerminal,
  Terminal,
  Upload,
  Users,
} from "lucide-react";
import styles from "./SessionMoreActions.module.less";

export function SessionActionsMenu({
  sessionKey,
  workspaceId,
  narrow,
  canSplit,
  terminalMode,
  showCancel,
  cancelling,
  onNewTab,
  onToggleTerminalMode,
  onSplitRight,
  onSplitDown,
  onOpenWorkspace,
  onCancel,
  setOpen,
  setOverviewTab,
  setView,
  openWsLabel,
  creditsText,
  tokensText,
  handleShareAndExport,
  handleShareToChat,
  handleLocateInRail,
  messageCount,
  turnCount,
}: {
  sessionKey: string;
  workspaceId: string;
  narrow: boolean;
  canSplit: boolean;
  terminalMode: boolean;
  showCancel: boolean;
  cancelling: boolean;
  onNewTab: (() => void) | undefined;
  onToggleTerminalMode: (() => void) | undefined;
  onSplitRight: (() => void) | undefined;
  onSplitDown: (() => void) | undefined;
  onOpenWorkspace: (id: string) => void;
  onCancel: (() => void) | undefined;
  setOpen: (open: boolean) => void;
  setOverviewTab: (tab: "turns" | "docs") => void;
  setView: (view: "overview") => void;
  openWsLabel: string;
  creditsText: string;
  tokensText: string;
  handleShareAndExport: () => Promise<void>;
  handleShareToChat: () => Promise<void>;
  handleLocateInRail: () => void;
  messageCount: number;
  turnCount: number | string;
}) {
  const { t } = useTranslation();
  return (
    <div className={styles.menuWrap} data-testid="session-more-menu">
      <button
        type="button"
        className={styles.menuItem}
        data-testid="session-action-overview"
        disabled={!sessionKey}
        onClick={() => {
          setOverviewTab("turns");
          setView("overview");
        }}
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <List size={14} />
          </span>
          <span>{t("workspaceSessions.conversationOverview", "对话概览")}</span>
        </span>
        <span className={styles.menuBadge}>{turnCount}</span>
      </button>

      <button
        type="button"
        className={styles.menuItem}
        data-testid="session-action-export"
        disabled={messageCount === 0}
        onClick={() => void handleShareAndExport()}
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <Upload size={14} />
          </span>
          <span>{t("workspaceSessions.shareAndExport", "分享与导出")}</span>
        </span>
      </button>

      {onNewTab && (
        <button
          type="button"
          className={styles.menuItem}
          data-testid="session-action-new-tab"
          onClick={() => {
            setOpen(false);
            onNewTab();
          }}
        >
          <span className={styles.menuItemLeft}>
            <span className={styles.menuItemIcon}>
              <Plus size={14} />
            </span>
            <span>{t("workspaceSessions.newTab", "新建标签页")}</span>
          </span>
          <span className={styles.menuItemShortcut}>⇧⌘T</span>
        </button>
      )}

      {onToggleTerminalMode && (
        <button
          type="button"
          className={styles.menuItem}
          data-testid="session-action-terminal-mode"
          onClick={() => {
            setOpen(false);
            onToggleTerminalMode();
          }}
        >
          <span className={styles.menuItemLeft}>
            <span className={styles.menuItemIcon}>
              <Terminal size={14} />
            </span>
            <span>
              {terminalMode
                ? t("workspaceSessions.exitTerminalMode", "退出终端形态")
                : t("workspaceSessions.terminalMode", "终端形态")}
            </span>
          </span>
          <span className={styles.menuItemShortcut}>⌃`</span>
        </button>
      )}

      <button
        type="button"
        className={styles.menuItem}
        data-testid="session-action-locate"
        disabled={!sessionKey}
        onClick={handleLocateInRail}
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <Crosshair size={14} />
          </span>
          <span>{t("workspaceSessions.locateInRail", "在侧栏中定位")}</span>
        </span>
        <span className={styles.menuItemShortcut}>⇧⌘L</span>
      </button>

      <button
        type="button"
        className={styles.menuItem}
        data-testid="session-action-docs"
        disabled={!sessionKey && !workspaceId}
        onClick={() => {
          setOverviewTab("docs");
          setView("overview");
        }}
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <FileText size={14} />
          </span>
          <span>
            {t("workspaceSessions.viewSessionDocs", "看这个会话做出的文档")}
          </span>
        </span>
      </button>

      <div className={styles.menuDivider} />

      <div
        className={`${styles.menuItem} ${styles.menuItemDisabled}`}
        aria-disabled="true"
        data-testid="session-action-share-members"
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <Users size={14} />
          </span>
          <span>{t("workspaceSessions.shareWithMembers", "共享给成员")}</span>
        </span>
        <Switch size="small" disabled checked={false} />
      </div>

      <button
        type="button"
        className={styles.usageMenuBlock}
        data-testid="session-action-usage"
        onClick={() => {
          if (sessionKey) {
            setOverviewTab("turns");
            setView("overview");
          }
        }}
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <BarChart3 size={14} />
          </span>
          <span style={{ fontSize: 13, color: "var(--fn-text-primary)" }}>
            {t("workspaceSessions.sessionUsage", "本会话用量")}
          </span>
        </span>
        <span className={styles.usageSubline}>
          ≈ {creditsText} {t("workspaceSessions.credits")} · {tokensText} tokens
        </span>
      </button>

      <div className={styles.menuDivider} />

      <button
        type="button"
        className={styles.menuItem}
        data-testid="session-action-share-chat"
        disabled={!sessionKey}
        onClick={() => void handleShareToChat()}
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <MessageSquare size={14} />
          </span>
          <span>{t("workspaceSessions.shareToChat", "分享到聊天")}</span>
        </span>
      </button>

      <div className={styles.menuDivider} />

      <button
        type="button"
        className={styles.menuItem}
        data-testid="session-action-split-right"
        disabled={narrow || !canSplit || !onSplitRight}
        onClick={() => {
          setOpen(false);
          onSplitRight?.();
        }}
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <Columns2 size={14} />
          </span>
          <span>{t("workspaceSessions.splitRight", "向右分割")}</span>
        </span>
        <span className={styles.menuItemShortcut}>⌘D</span>
      </button>

      <button
        type="button"
        className={styles.menuItem}
        data-testid="session-action-split-down"
        disabled={narrow || !canSplit || !onSplitDown}
        onClick={() => {
          setOpen(false);
          onSplitDown?.();
        }}
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <Rows2 size={14} />
          </span>
          <span>{t("workspaceSessions.splitDown", "向下分割")}</span>
        </span>
        <span className={styles.menuItemShortcut}>⇧⌘D</span>
      </button>

      <button
        type="button"
        className={styles.menuItem}
        data-testid="session-action-move-group"
        disabled
        aria-disabled="true"
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <ExternalLink size={14} />
          </span>
          <span>{t("workspaceSessions.moveToGroup", "移到分组")}</span>
        </span>
        <ChevronRight size={14} className={styles.menuItemShortcut} />
      </button>

      <button
        type="button"
        className={styles.menuItem}
        data-testid="session-action-open-terminal"
        disabled
        aria-disabled="true"
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <SquareTerminal size={14} />
          </span>
          <span>{t("workspaceSessions.openTerminal", "打开终端")}</span>
        </span>
        <span className={styles.menuItemShortcut}>⌃⇧`</span>
      </button>

      {workspaceId && (
        <button
          type="button"
          className={styles.menuItem}
          onClick={() => {
            setOpen(false);
            onOpenWorkspace(workspaceId);
          }}
        >
          <span className={styles.menuItemLeft}>
            <span className={styles.menuItemIcon}>
              <FolderOpen size={14} />
            </span>
            <span>{openWsLabel}</span>
          </span>
        </button>
      )}

      {showCancel && onCancel && (
        <>
          <div className={styles.menuDivider} />
          <button
            type="button"
            className={`${styles.menuItem} ${styles.menuItemDanger}`}
            disabled={cancelling}
            onClick={() => {
              setOpen(false);
              onCancel();
            }}
          >
            <span className={styles.menuItemLeft}>
              <OctagonX size={14} />
              <span>
                {cancelling
                  ? t("workspaceSessions.cancellingTurn", "正在中断…")
                  : t("workspaceSessions.cancelTurn", "中断本次输出")}
              </span>
            </span>
          </button>
        </>
      )}
    </div>
  );
}
