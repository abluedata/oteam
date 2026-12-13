import { useTranslation } from "react-i18next";
import { Dropdown, Tooltip, type MenuProps } from "antd";
import {
  ArrowLeft,
  Columns2,
  FolderOpen,
  MoreHorizontal,
  OctagonX,
  PanelRight,
  Plus,
  X,
} from "lucide-react";
import styles from "./Sessions.module.less";

export interface SessionTabDescriptor {
  paneId: string;
  title: string;
  isNew: boolean;
  isRunning: boolean;
}

interface Props {
  tabs: SessionTabDescriptor[];
  activePaneId: string;
  narrow: boolean;
  canSplit: boolean;
  activeWorkspaceId: string;
  activeDirectWorkspace: boolean;
  activeCanCancel?: boolean;
  changedCount?: number;
  drawerOpen?: boolean;
  onBack: () => void;
  onSelectTab: (paneId: string) => void;
  onCloseTab: (paneId: string) => void;
  onNewTab: () => void;
  onSwitchToSplit: () => void;
  onToggleDrawer?: (tab?: "files" | "git") => void;
  onOpenWorkspace: (workspaceId: string) => void;
  onCancelActive?: () => void;
}

/**
 * Single-session maximized tab bar (Image 2 & 3):
 * Displays all open sessions as clean elevated tabs with a `+` button to add a
 * new session tab, and a right-hand split toggle to switch back to side-by-side
 * multi-session columns in one click.
 */
export function SessionTabStrip({
  tabs,
  activePaneId,
  narrow,
  canSplit,
  activeWorkspaceId,
  activeDirectWorkspace,
  activeCanCancel = false,
  changedCount = 0,
  drawerOpen = false,
  onBack,
  onSelectTab,
  onCloseTab,
  onNewTab,
  onSwitchToSplit,
  onToggleDrawer,
  onOpenWorkspace,
  onCancelActive,
}: Props) {
  const { t } = useTranslation();
  const openWsLabel = activeDirectWorkspace
    ? t("workspaceSessions.openWorkspace", "打开工作区")
    : t("workspaceSessions.openWorkspaceList", "查看工作区列表");

  const splitTitle =
    tabs.length >= 2
      ? t("workspaceSessions.switchToSplit", "并排查看")
      : t("workspaceSessions.splitNewPane", "在右侧新建会话");

  const moreItems: MenuProps["items"] = [];
  if (activeWorkspaceId) {
    moreItems.push({
      key: "open-ws",
      icon: <FolderOpen size={13} />,
      label: openWsLabel,
      onClick: () => onOpenWorkspace(activeWorkspaceId),
    });
  }
  if (!narrow && (tabs.length >= 2 || canSplit)) {
    moreItems.push({
      key: "split",
      icon: <Columns2 size={13} />,
      label: splitTitle,
      onClick: onSwitchToSplit,
    });
  }
  if (activeCanCancel && onCancelActive) {
    moreItems.push({
      key: "cancel",
      icon: <OctagonX size={13} />,
      danger: true,
      label: t("workspaceSessions.cancelTurn", "中断本次输出"),
      onClick: onCancelActive,
    });
  }

  return (
    <div
      className={styles.tabStrip}
      data-testid="session-tab-strip"
      role="tablist"
    >
      <div className={styles.tabList}>
        {narrow && (
          <Tooltip title={t("workspaceSessions.backToList", "返回会话")}>
            <button
              type="button"
              className={styles.tabAddBtn}
              aria-label={t("workspaceSessions.backToList", "返回会话")}
              onClick={onBack}
            >
              <ArrowLeft size={14} />
            </button>
          </Tooltip>
        )}

        {tabs.map((tab, tabIdx) => {
          const active = tab.paneId === activePaneId;
          const closeLabel = t("workspaceSessions.closeNamedTab", {
            title: tab.title,
            defaultValue: `关闭「${tab.title}」`,
          });
          return (
            <div
              key={tab.paneId}
              role="tab"
              tabIndex={active ? 0 : -1}
              aria-selected={active}
              data-testid={`session-tab-${tab.paneId}`}
              className={`${styles.tabItem} ${
                active ? styles.tabItemActive : ""
              }`}
              onClick={() => onSelectTab(tab.paneId)}
              onKeyDown={(e) => {
                if (e.key === "ArrowRight" && tabs.length > 1) {
                  e.preventDefault();
                  onSelectTab(tabs[(tabIdx + 1) % tabs.length].paneId);
                } else if (e.key === "ArrowLeft" && tabs.length > 1) {
                  e.preventDefault();
                  onSelectTab(
                    tabs[(tabIdx - 1 + tabs.length) % tabs.length].paneId,
                  );
                }
              }}
              title={tab.title}
            >
              {tab.isRunning && (
                <span
                  className={styles.sessionRowRunningDot}
                  aria-hidden="true"
                />
              )}
              <span className={styles.tabTitle}>{tab.title}</span>
              {tabs.length > 1 && (
                <Tooltip title={closeLabel}>
                  <button
                    type="button"
                    className={styles.tabCloseBtn}
                    data-testid={`session-tab-close-${tab.paneId}`}
                    aria-label={closeLabel}
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tab.paneId);
                    }}
                  >
                    <X size={12} />
                  </button>
                </Tooltip>
              )}
            </div>
          );
        })}

        <Tooltip title={t("workspaceSessions.newSession", "新建会话")}>
          <button
            type="button"
            className={styles.tabAddBtn}
            data-testid="session-tab-add-btn"
            aria-label={t("workspaceSessions.newSession", "新建会话")}
            onClick={onNewTab}
          >
            <Plus size={14} />
          </button>
        </Tooltip>
      </div>

      <div className={styles.tabRightActions}>
        {activeWorkspaceId && onToggleDrawer && (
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
              aria-pressed={drawerOpen}
              aria-label={t(
                "workspaceSessions.toggleDrawer",
                "在会话旁展开文件树与 Git 改动",
              )}
              style={
                drawerOpen
                  ? {
                      color: "var(--fn-color-brand)",
                      background: "var(--fn-bg-hover)",
                    }
                  : undefined
              }
              onClick={() => onToggleDrawer(changedCount > 0 ? "git" : "files")}
            >
              <PanelRight size={14} />
            </button>
          </Tooltip>
        )}
        {activeCanCancel && onCancelActive && (
          <Tooltip title={t("workspaceSessions.cancelTurn", "中断本次输出")}>
            <button
              type="button"
              className={styles.iconBtn}
              aria-label={t("workspaceSessions.cancelTurn", "中断本次输出")}
              onClick={onCancelActive}
            >
              <OctagonX size={14} />
            </button>
          </Tooltip>
        )}
        {!narrow && (tabs.length >= 2 || canSplit) && (
          <Tooltip title={splitTitle}>
            <button
              type="button"
              className={styles.iconBtn}
              data-testid="stage-toggle-split-btn"
              aria-label={splitTitle}
              onClick={onSwitchToSplit}
            >
              <Columns2 size={14} />
            </button>
          </Tooltip>
        )}
        {moreItems.length > 0 && (
          <Dropdown
            menu={{ items: moreItems }}
            trigger={["click"]}
            placement="bottomRight"
          >
            <button
              type="button"
              className={styles.iconBtn}
              aria-label={t("common.more", "更多")}
            >
              <MoreHorizontal size={14} />
            </button>
          </Dropdown>
        )}
      </div>
    </div>
  );
}
