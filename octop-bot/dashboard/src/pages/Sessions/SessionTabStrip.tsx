import { MobileAppButton } from "./SessionApps";
import { useState } from "react";
import { SessionAssistantButton } from "./SessionAssistantDock";
import { TabContextMenu } from "./TabContextMenu";
import { revealSessionInRail } from "./SessionMoreActionsPopover";
import { Crosshair, Pencil, Users, FolderInput } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Tooltip, Modal, Input, message, Switch } from "antd";
import { ArrowLeft, Columns2, File, OctagonX, Plus, X } from "lucide-react";
import type {
  LocalSessionSummary,
  LocalSessionWorkspaceGroup,
} from "../../api/modules/localSessions";
import { SessionMoreActionsPopover } from "./SessionMoreActionsPopover";
import styles from "./Sessions.module.less";

export interface SessionTabDescriptor {
  paneId: string;
  sessionKey: string | null;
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
  activeSession?: LocalSessionSummary | null;
  workspaces?: LocalSessionWorkspaceGroup[];
  terminalMode?: boolean;
  activeCanCancel?: boolean;
  changedCount?: number;
  drawerOpen?: boolean;
  onBack: () => void;
  onSelectTab: (paneId: string) => void;
  onCloseTab: (paneId: string | string[]) => void;
  onNewTab: () => void;
  onSwitchToSplit: () => void;
  onSplitDown?: () => void;
  onToggleTerminalMode?: () => void;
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
  activeSession = null,
  workspaces = [],
  terminalMode = false,
  activeCanCancel = false,
  changedCount = 0,
  drawerOpen = false,
  onBack,
  onSelectTab,
  onCloseTab,
  onNewTab,
  onSwitchToSplit,
  onSplitDown,
  onToggleTerminalMode,
  onToggleDrawer,
  onOpenWorkspace,
  onCancelActive,
}: Props) {
  const { t } = useTranslation();

  const [aliases, setAliases] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<{ key: string; value: string } | null>(
    null,
  );
  const renameLabel = t("workspaceSessions.tabRename", "重命名标签页");
  const splitTitle =
    tabs.length >= 2
      ? t("workspaceSessions.switchToSplit", "并排查看")
      : t("workspaceSessions.splitNewPane", "在右侧新建会话");

  return (
    <div
      className={styles.tabStrip}
      data-testid="session-tab-strip"
      role="tablist"
    >
      <Modal
        open={!!editing}
        title={renameLabel}
        onCancel={() => setEditing(null)}
        okButtonProps={{ disabled: !editing?.value.trim() }}
        onOk={() => {
          if (!editing?.value.trim()) return;
          setAliases((prev) => ({
            ...prev,
            [editing.key]: editing.value.trim(),
          }));
          setEditing(null);
        }}
      >
        <Input
          autoFocus
          value={editing?.value ?? ""}
          onChange={(e) =>
            editing && setEditing({ ...editing, value: e.target.value })
          }
        />
      </Modal>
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
          const key = JSON.stringify([tab.paneId, tab.sessionKey]);
          const title = aliases[key] || tab.title;
          const rename = () => setEditing({ key, value: title });
          const closeLabel = t("workspaceSessions.closeNamedTab", {
            title: title,
            defaultValue: `关闭「${title}」`,
          });
          return (
            <TabContextMenu
              key={tab.paneId}
              tabs={tabs}
              target={tab}
              onClose={(items) => onCloseTab(items.map((item) => item.paneId))}
              copies={[
                [
                  t("workspaceSessions.tabCopyTitle", "复制会话标题"),
                  tab.title,
                ],
                [
                  t("workspaceSessions.copySessionId", "复制 Session ID"),
                  tab.sessionKey || "",
                ],
              ]}
              actions={[
                {
                  key: "locate",
                  label: t("workspaceSessions.locateInRail", "在侧栏中定位"),
                  icon: <Crosshair size={15} />,
                  disabled: !tab.sessionKey,
                  onClick: () => {
                    if (!revealSessionInRail(tab.sessionKey))
                      message.info(
                        t(
                          "workspaceSessions.locateInRailUnavailable",
                          "当前侧栏筛选下未找到该会话",
                        ),
                      );
                  },
                },
                {
                  key: "share",
                  label: t("workspaceSessions.shareWithMembers", "共享给成员"),
                  icon: <Users size={15} />,
                  extra: <Switch size="small" disabled />,
                  disabled: true,
                },
                {
                  key: "group",
                  label: t("workspaceSessions.moveToGroup", "移到分组"),
                  icon: <FolderInput size={15} />,
                  disabled: true,
                },
                { type: "divider" },
                {
                  key: "rename",
                  label: renameLabel,
                  icon: <Pencil size={15} />,
                  extra: "F2",
                  onClick: rename,
                },
              ]}
            >
              <div
                role="tab"
                tabIndex={active ? 0 : -1}
                aria-selected={active}
                data-testid={`session-tab-${tab.paneId}`}
                className={`${styles.tabItem} ${
                  active ? styles.tabItemActive : ""
                }`}
                onClick={() => onSelectTab(tab.paneId)}
                onKeyDown={(e) => {
                  if (e.key === "F2") {
                    e.preventDefault();
                    rename();
                  } else if (e.key === "ArrowRight" && tabs.length > 1) {
                    e.preventDefault();
                    onSelectTab(tabs[(tabIdx + 1) % tabs.length].paneId);
                  } else if (e.key === "ArrowLeft" && tabs.length > 1) {
                    e.preventDefault();
                    onSelectTab(
                      tabs[(tabIdx - 1 + tabs.length) % tabs.length].paneId,
                    );
                  }
                }}
                title={title}
              >
                {tab.isRunning && (
                  <span
                    className={styles.sessionRowRunningDot}
                    aria-hidden="true"
                  />
                )}
                <span className={styles.tabTitle}>{title}</span>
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
            </TabContextMenu>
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
        <MobileAppButton />
        {!narrow && <SessionAssistantButton />}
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
              <File size={14} />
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
        <SessionMoreActionsPopover
          session={activeSession}
          workspaceId={activeWorkspaceId}
          directWorkspace={activeDirectWorkspace}
          workspaces={workspaces}
          narrow={narrow}
          canSplit={tabs.length >= 2 || canSplit}
          terminalMode={terminalMode}
          showCancel={activeCanCancel}
          iconSize={14}
          onNewTab={onNewTab}
          onToggleTerminalMode={onToggleTerminalMode}
          onSplitRight={onSwitchToSplit}
          onSplitDown={onSplitDown}
          onToggleDrawer={onToggleDrawer}
          onOpenWorkspace={onOpenWorkspace}
          onCancel={onCancelActive}
        />
      </div>
    </div>
  );
}
