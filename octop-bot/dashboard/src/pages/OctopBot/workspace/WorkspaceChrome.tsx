import { useTranslation } from "react-i18next";
import { Button, Drawer, Popconfirm } from "antd";
import {
  Bot,
  ChevronDown,
  Compass,
  GitBranch,
  Menu,
  Plus,
  Search,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type {
  AiTeamTaskSummary,
  AiTeamUser,
} from "../../../api/modules/octopBot";
import { isMacPlatform } from "../../../utils/railShortcuts";
import styles from "../AiTeamWorkspace.module.less";
import { HumanAvatar } from "../aiTeam/TaskBoardView";
import { DEFAULT_ROLES, taskStatusMeta } from "../aiTeamUtils";
import type {
  TaskSubView,
  ToastMessage,
  WorkspaceNavView,
  WorkspacePermissions,
} from "./workspaceSelectors";

export function WorkspaceToastStack({
  toasts,
  onDismiss,
}: {
  toasts: ToastMessage[];
  onDismiss: (id: number) => void;
}) {
  return (
    <div className={styles.toastStack}>
      <AnimatePresence>
        {toasts.map((item) => (
          <motion.div
            key={item.id}
            initial={{ opacity: 0, y: -12, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.95 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className={`${styles.toastItem} ${
              item.action ? styles.toastItemInteractive : ""
            } ${
              item.tone === "success"
                ? styles.toastSuccess
                : item.tone === "warn"
                ? styles.toastWarn
                : item.tone === "error"
                ? styles.toastError
                : styles.toastInfo
            }`}
          >
            <span>{item.text}</span>
            {item.action && (
              <button
                type="button"
                className={styles.toastUndoBtn}
                onClick={() => {
                  item.action?.onClick();
                  onDismiss(item.id);
                }}
              >
                {item.action.label}
              </button>
            )}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

interface WorkspaceStageHeaderProps {
  directoryLayout?: boolean;
  showDirectoryButton?: boolean;
  mobile: boolean;
  activeNav: WorkspaceNavView;
  taskSubView: TaskSubView;
  teamName?: string | null;
  users: AiTeamUser[];
  availableRoleCount?: number;
  searchQuery: string;
  onChangeSearchQuery: (next: string) => void;
  onOpenSearch: () => void;
  onOpenMobileSidebar: () => void;
  onOpenTeamsModal: () => void;
  onOpenRolesDrawer: () => void;
  onOpenSopStudio?: () => void;
  tourTotalSteps: number;
  tourActive: boolean;
  safeTourIdx: number;
  onClickTour: () => void;
  permissions: WorkspacePermissions;
  demoMode?: boolean;
  onOpenCreateRequirement: () => void;
  onOpenNewTask: () => void;
  onOpenPersonalSpace?: () => void;
  onResetDemo: () => void;
}

export function WorkspaceStageHeader({
  directoryLayout,
  showDirectoryButton,
  mobile,
  activeNav,
  taskSubView,
  teamName,
  users,
  availableRoleCount,
  searchQuery,
  onChangeSearchQuery,
  onOpenSearch,
  onOpenMobileSidebar,
  onOpenTeamsModal,
  onOpenRolesDrawer,
  onOpenSopStudio,
  tourTotalSteps,
  tourActive,
  safeTourIdx,
  onClickTour,
  permissions,
  demoMode,
  onOpenCreateRequirement,
  onOpenNewTask,
  onOpenPersonalSpace,
  onResetDemo,
}: WorkspaceStageHeaderProps) {
  const { t } = useTranslation();
  const displayTeamName = teamName || "产品研发团队";
  const { canTeamExp, canTeamTasks, canManageAdmin } = permissions;

  return (
    <header className={styles.stageBar}>
      <div className={styles.stageLeft}>
        {(mobile || showDirectoryButton) && (
          <button
            type="button"
            className={styles.stageBtn}
            aria-label={
              showDirectoryButton
                ? t("teamTaskDirectory.openDirectory", "打开任务目录")
                : "打开导航菜单"
            }
            onClick={onOpenMobileSidebar}
          >
            <Menu size={15} />
          </button>
        )}

        <span className={styles.stageBrand}>
          {activeNav === "exp"
            ? "团队要求"
            : taskSubView === "detail"
            ? "任务详情"
            : directoryLayout
            ? t("teamTaskDirectory.title", "团队任务")
            : t("teamTaskDirectory.board", "组织看板")}
        </span>
        {canTeamTasks &&
          activeNav === "tasks" &&
          taskSubView === "board" &&
          onOpenPersonalSpace && (
            <button
              type="button"
              className={styles.stageBtn}
              onClick={onOpenPersonalSpace}
              aria-label={t("chat.publishTask.personal", "小o 任务")}
              style={{ flexShrink: 0 }}
            >
              <Bot size={15} />
              {!mobile && t("chat.publishTask.personal", "小o 任务")}
            </button>
          )}

        <button
          type="button"
          className={styles.stageBtn}
          aria-label={`${displayTeamName} ▾`}
          onClick={onOpenTeamsModal}
        >
          <Users size={14} />
          <span className={styles.teamBtnLabel}>{displayTeamName}</span>
          <ChevronDown
            size={13}
            aria-hidden="true"
            className={styles.stageChevron}
          />
        </button>

        {users.length > 0 && (
          <button
            type="button"
            className={`${styles.stageBtn} ${styles.stageAvatarBtn} ${styles.hideOnNarrow}`}
            title="查看团队成员职责分工"
            onClick={onOpenTeamsModal}
          >
            <span className={styles.avatarStack}>
              {users.slice(0, 4).map((u) => (
                <HumanAvatar
                  key={u.id}
                  userId={u.id}
                  name={u.display_name || u.username}
                  roleTitle={u.role_title || u.job_title}
                />
              ))}
            </span>
            <span className={styles.stageMemberMeta}>
              {users.length} 人 · {availableRoleCount || DEFAULT_ROLES.length}{" "}
              AI
            </span>
          </button>
        )}
      </div>

      <div className={styles.stageRight}>
        {!directoryLayout && (
          <div className={`${styles.searchWrap} ${styles.hideOnNarrow}`}>
            <Search size={14} className={styles.searchIcon} />
            <input
              type="text"
              className={styles.searchInput}
              placeholder={
                activeNav === "exp" ? "搜索要求或经验…" : "搜索任务或要求…"
              }
              value={searchQuery}
              onChange={(e) => onChangeSearchQuery(e.target.value)}
            />
            {searchQuery ? (
              <button
                type="button"
                className={styles.searchClear}
                aria-label="清空搜索"
                onClick={() => onChangeSearchQuery("")}
              >
                <X size={12} />
              </button>
            ) : (
              <button
                type="button"
                className={styles.stageKbdBtn}
                title={`打开全局搜索 (${isMacPlatform() ? "⌘K" : "Ctrl+K"})`}
                onClick={onOpenSearch}
              >
                {isMacPlatform() ? "⌘K" : "Ctrl+K"}
              </button>
            )}
          </div>
        )}

        {onOpenSopStudio && canTeamTasks && (
          <button
            type="button"
            className={styles.stageBtn}
            aria-label="SOP 画布"
            onClick={onOpenSopStudio}
          >
            <GitBranch size={14} />
            <span className={styles.hideOnNarrow}>SOP 画布</span>
          </button>
        )}

        <button
          type="button"
          className={styles.stageBtn}
          aria-label="AI 分工"
          onClick={onOpenRolesDrawer}
        >
          <Sparkles size={14} />
          <span className={styles.hideOnNarrow}>AI 分工</span>
        </button>

        {tourTotalSteps > 0 && (
          <button
            type="button"
            data-tour-entry="top-bar"
            className={styles.stageBtn}
            aria-label="全程引导"
            onClick={onClickTour}
          >
            <Compass size={14} />
            <span className={styles.hideOnNarrow}>
              {tourActive
                ? `全程引导 ${safeTourIdx + 1}/${tourTotalSteps}`
                : "全程引导"}
            </span>
          </button>
        )}

        {activeNav === "exp"
          ? canTeamExp && (
              <>
                <span className={styles.stageDivider} aria-hidden="true" />
                <Button
                  type="primary"
                  data-tour-target="create-rule-btn"
                  className={styles.stagePrimaryCta}
                  icon={<Plus size={14} />}
                  onClick={onOpenCreateRequirement}
                >
                  新增要求
                </Button>
              </>
            )
          : canTeamTasks && (
              <>
                <span className={styles.stageDivider} aria-hidden="true" />
                <Button
                  type="primary"
                  data-tour-target="new-task-btn"
                  className={styles.stagePrimaryCta}
                  icon={<Plus size={14} />}
                  onClick={onOpenNewTask}
                >
                  {t("controlledGoal.publishTask", "发布任务")}
                </Button>
              </>
            )}

        {demoMode && canManageAdmin && (
          <Popconfirm
            title="确认恢复初始示例数据？"
            description="将重置示例任务与团队要求（模型连接配置保留）。"
            okText="确认重置"
            cancelText="取消"
            okButtonProps={{ danger: true }}
            onConfirm={onResetDemo}
          >
            <button
              type="button"
              className={`${styles.stageBtn} ${styles.hideOnNarrow}`}
            >
              ↺ 重置
            </button>
          </Popconfirm>
        )}
      </div>
    </header>
  );
}

interface WorkspaceMobileNavDrawerProps {
  mobile: boolean;
  open: boolean;
  onClose: () => void;
  currentUserId: number;
  currentUserName: string;
  currentUserRoleTitle: string;
  teamName?: string | null;
  activeNav: WorkspaceNavView;
  taskSubView: TaskSubView;
  activeGroupId: string | null;
  tasks: AiTeamTaskSummary[];
  myPendingCount: number;
  activeRuleCount: number;
  permissions: WorkspacePermissions;
  onOpenChat?: () => void;
  onOpenNewTask: () => void;
  onSelectTasksNav: () => void;
  onSelectExpNav: () => void;
  onSelectTask: (groupId: string) => void;
}

export function WorkspaceMobileNavDrawer({
  mobile,
  open,
  onClose,
  currentUserId,
  currentUserName,
  currentUserRoleTitle,
  teamName,
  activeNav,
  taskSubView,
  activeGroupId,
  tasks,
  myPendingCount,
  activeRuleCount,
  permissions,
  onOpenChat,
  onOpenNewTask,
  onSelectTasksNav,
  onSelectExpNav,
  onSelectTask,
}: WorkspaceMobileNavDrawerProps) {
  if (!mobile) return null;
  const { canChat, canTeamTasks, canTeamExp } = permissions;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      placement="left"
      width={276}
      closable={false}
      styles={{ body: { padding: 0 } }}
    >
      <aside className={styles.sidebar}>
        <div className={styles.userHead}>
          <HumanAvatar
            userId={currentUserId}
            name={currentUserName}
            size="lg"
          />
          <div className={styles.userInfo}>
            <div className={styles.userName}>{currentUserName}</div>
            <div className={styles.userSub}>
              {currentUserRoleTitle || "团队成员"} · {teamName || "协作团队"}
            </div>
          </div>
          {canTeamTasks && (
            <button
              type="button"
              className={styles.newTaskIconBtn}
              aria-label="新建任务"
              onClick={() => {
                onOpenNewTask();
                onClose();
              }}
            >
              <Plus size={16} />
            </button>
          )}
        </div>

        <nav className={styles.navStack} aria-label="核心空间">
          {canChat && onOpenChat && (
            <button
              type="button"
              className={styles.navTile}
              onClick={() => {
                onClose();
                onOpenChat();
              }}
            >
              <span className={styles.navTileLabel}>
                <span className={`${styles.navDot} ${styles.dotPurple}`} />
                对话
              </span>
            </button>
          )}

          {canTeamTasks && (
            <button
              type="button"
              className={`${styles.navTile} ${
                activeNav === "tasks" ? styles.navTileActive : ""
              }`}
              onClick={() => {
                onSelectTasksNav();
                onClose();
              }}
            >
              <span className={styles.navTileLabel}>
                <span className={`${styles.navDot} ${styles.dotBlue}`} />
                团队任务
              </span>
              {myPendingCount > 0 && (
                <span className={`${styles.cntPill} ${styles.cntPillAmber}`}>
                  {myPendingCount}
                </span>
              )}
            </button>
          )}

          {canTeamExp && (
            <button
              type="button"
              className={`${styles.navTile} ${
                activeNav === "exp" ? styles.navTileActive : ""
              }`}
              onClick={() => {
                onSelectExpNav();
                onClose();
              }}
            >
              <span className={styles.navTileLabel}>
                <span className={`${styles.navDot} ${styles.dotGreen}`} />
                团队要求
              </span>
              <span className={styles.cntPill}>{activeRuleCount}</span>
            </button>
          )}
        </nav>

        {canTeamTasks && (
          <>
            <div className={styles.secHead}>
              <span>最近任务</span>
              <span>{tasks.length}</span>
            </div>
            <div className={styles.taskList}>
              {tasks.map((task) => {
                const active =
                  activeNav === "tasks" &&
                  taskSubView === "detail" &&
                  activeGroupId === task.group_id;
                const st = taskStatusMeta(task.pipeline_stage, task);
                const toneCls =
                  st.tone === "amber"
                    ? styles.toneAmber
                    : st.tone === "green"
                    ? styles.toneGreen
                    : st.tone === "red"
                    ? styles.toneRed
                    : styles.toneBlue;
                return (
                  <button
                    key={task.group_id}
                    type="button"
                    className={`${styles.taskRow} ${
                      active ? styles.taskRowActive : ""
                    }`}
                    onClick={() => onSelectTask(task.group_id)}
                  >
                    {active && <span className={styles.activeBar} />}
                    <span className={styles.taskName}>{task.name}</span>
                    <span className={`${styles.statusText} ${toneCls}`}>
                      {st.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </aside>
    </Drawer>
  );
}

export function WorkspaceDetailFallbackPane({
  urlTaskError,
  switchingTask,
  onReturnToBoard,
}: {
  urlTaskError: string | null;
  switchingTask: boolean;
  onReturnToBoard: () => void;
}) {
  if (urlTaskError) {
    return (
      <section className={styles.widePane}>
        <div style={{ padding: 32, maxWidth: 520, margin: "40px auto" }}>
          <div className={styles.emptyBox}>
            <div
              style={{
                fontSize: 15,
                fontWeight: 700,
                color: "var(--text-primary)",
                marginBottom: 8,
              }}
            >
              无法打开该任务
            </div>
            <div
              style={{
                fontSize: 13,
                color: "var(--text-secondary)",
                marginBottom: 16,
              }}
            >
              {urlTaskError}
            </div>
            <Button type="primary" onClick={onReturnToBoard}>
              返回团队任务看板
            </Button>
          </div>
        </div>
      </section>
    );
  }
  if (switchingTask) {
    return (
      <section className={styles.widePane}>
        <div style={{ padding: 32, maxWidth: 520, margin: "40px auto" }}>
          <div className={styles.emptyBox}>正在加载目标任务详情…</div>
        </div>
      </section>
    );
  }
  return null;
}
