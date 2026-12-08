import { useEffect, useState } from "react";
import { Tooltip } from "antd";
import {
  Archive,
  ArrowLeft,
  FolderOpen,
  MoreHorizontal,
  PanelRightOpen,
  Pencil,
  Radio,
  Repeat,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import type {
  AiTeamCodeSource,
  AiTeamDeliverableVersion,
  AiTeamGroupCitation,
  AiTeamPipelineRole,
  AiTeamTaskSummary,
  AiTeamUser,
} from "../../../../api/modules/octopBot";
import type { ToastFn } from "../../TeamAndRoleModals";
import type { CodeSourceSelection } from "../CodeSourcePicker";
import { HumanAvatar } from "../TaskBoardView";
import { TaskCollaboratorStrip } from "./TaskCollaboratorStrip";
import {
  deriveFinalPipeStepMeta,
  deriveRolePipeStepState,
  type DerivedTaskDetailState,
  type TaskDetailOpenMenu,
} from "./taskDetailHelpers";
import {
  TaskContextAndStaleBanners,
  TaskExecutionGuardBanners,
} from "./TaskTimelineCards";
import styles from "../../AiTeamWorkspace.module.less";

export interface TaskProgressAndRolesBarProps {
  loading: boolean;
  users: AiTeamUser[];
  activeGroup: AiTeamTaskSummary | null;
  activeRoles: AiTeamPipelineRole[];
  curVer: AiTeamDeliverableVersion | null;
  canChannels: boolean;
  rightCollapsed: boolean;
  countdownLeft: number;
  groupCitations: AiTeamGroupCitation[];
  derived: DerivedTaskDetailState;
  openMenu: TaskDetailOpenMenu;
  onToggleMenu: (menu: Exclude<TaskDetailOpenMenu, null>) => void;
  onCloseMenu: () => void;
  onBackToBoard: () => void;
  onExpandRightPanel: () => void;
  onRenameTask: (newName: string) => Promise<void>;
  onOpenTransferApprover: () => void;
  onArchiveToggle: (archived: boolean) => Promise<void>;
  onDeleteTask: () => Promise<void>;
  onOpenTaskDrawer: (drawer: "files" | "channels") => void;
  onInviteCollaborator: (userId: number) => Promise<void>;
  onRemoveCollaborator: (userId: number) => Promise<void>;
  onDetachRequirement: (reqId: string) => Promise<void>;
  onSyncStaleRequirement: (reqId: string) => Promise<void>;
  onStartExecNow: () => Promise<void>;
  onCancelExecCountdown: () => Promise<void>;
  onEmergencyStopExec: () => Promise<void>;
  onRollbackExec: () => Promise<void>;
  onOpenCiteDrawer: (msgPk: number) => void;
  onOpenEditTaskRoles?: () => void;
  activeTeamId?: string | null;
  codeSources?: AiTeamCodeSource[];
  onCodeSourcesChanged?: (items: AiTeamCodeSource[]) => void;
  onBindCodeSource?: (next: CodeSourceSelection | null) => Promise<void>;
  toast?: ToastFn;
}

export function TaskProgressAndRolesBar({
  loading,
  users,
  activeGroup,
  activeRoles,
  curVer,
  canChannels,
  rightCollapsed,
  countdownLeft,
  groupCitations,
  derived,
  openMenu,
  onToggleMenu,
  onCloseMenu,
  onBackToBoard,
  onExpandRightPanel,
  onRenameTask,
  onOpenTransferApprover,
  onArchiveToggle,
  onDeleteTask,
  onOpenTaskDrawer,
  onInviteCollaborator,
  onRemoveCollaborator,
  onDetachRequirement,
  onSyncStaleRequirement,
  onStartExecNow,
  onCancelExecCountdown,
  onEmergencyStopExec,
  onRollbackExec,
  onOpenCiteDrawer,
  onOpenEditTaskRoles,
  activeTeamId,
  codeSources,
  onCodeSourcesChanged,
  onBindCodeSource,
  toast,
}: TaskProgressAndRolesBarProps) {
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");

  useEffect(() => {
    setEditingTitle(false);
  }, [activeGroup?.group_id]);

  const {
    stage,
    isWorking,
    activePillCls,
    statusPillLabel,
    creatorId,
    creatorName,
    approverId,
    approverName,
    canManage,
    collabs,
    canEditRoles,
    canEditCodeBinding,
    boundCodeValue,
    confirmedCnt,
    inviteCandidates,
    taskPendingReqs,
    staleReqs,
  } = derived;

  const commitTitle = () => {
    const trimmed = titleDraft.trim();
    setEditingTitle(false);
    if (trimmed && activeGroup && trimmed !== activeGroup.name) {
      void onRenameTask(trimmed);
    }
  };

  const finalPipeStep = deriveFinalPipeStepMeta({
    stage,
    hasConflict: Boolean(activeGroup?.conflict),
    isWorking,
    approverName,
    pendingTargetUserName: taskPendingReqs[0]?.target_user_name,
  });

  return (
    <>
      <div className={`${styles.colHeader} ${styles.detailHeader}`}>
        <div className={styles.colTitleRow}>
          <button
            type="button"
            className={styles.iconChipBtn}
            onClick={onBackToBoard}
            title="返回团队任务总览"
          >
            <ArrowLeft size={13} />
            <span>看板</span>
          </button>

          {editingTitle && activeGroup ? (
            <input
              type="text"
              autoFocus
              className={styles.renameInput}
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitTitle();
                } else if (e.key === "Escape") {
                  setEditingTitle(false);
                }
              }}
            />
          ) : (
            <>
              <span
                className={`${styles.colTitle} ${
                  canManage && activeGroup ? styles.colTitleEditable : ""
                }`}
                onClick={() => {
                  if (canManage && activeGroup) {
                    setTitleDraft(activeGroup.name);
                    setEditingTitle(true);
                  }
                }}
              >
                {activeGroup?.name || (loading ? "加载中…" : "尚未选择任务")}
              </span>
              {canManage && activeGroup && (
                <button
                  type="button"
                  className={`${styles.iconChipBtn} ${styles.iconSqBtn}`}
                  aria-label="修改任务标题"
                  onClick={() => {
                    setTitleDraft(activeGroup.name);
                    setEditingTitle(true);
                  }}
                >
                  <Pencil size={12} />
                </button>
              )}
            </>
          )}

          {activeGroup && (
            <span className={`${styles.statusPill} ${activePillCls}`}>
              {statusPillLabel}
            </span>
          )}
        </div>

        {activeGroup && (
          <div className={styles.taskActionIcons}>
            <div
              className={styles.hideOnNarrow}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                fontSize: 12,
                color: "var(--text-secondary)",
                marginRight: 4,
              }}
            >
              {creatorId === approverId ? (
                <>
                  <span>发起/最终确认</span>
                  <HumanAvatar userId={approverId} name={approverName} />
                  <strong style={{ color: "var(--text-primary)" }}>
                    {approverName}
                  </strong>
                </>
              ) : (
                <>
                  <span>发起</span>
                  <HumanAvatar userId={creatorId} name={creatorName} />
                  <strong style={{ color: "var(--text-primary)" }}>
                    {creatorName}
                  </strong>
                  <span style={{ color: "var(--text-muted)" }}>·</span>
                  <span>最终确认</span>
                  <HumanAvatar userId={approverId} name={approverName} />
                  <strong style={{ color: "var(--text-primary)" }}>
                    {approverName}
                  </strong>
                </>
              )}
            </div>

            {canManage && stage !== "approved" && users.length > 1 && (
              <button
                type="button"
                className={styles.iconChipBtn}
                onClick={onOpenTransferApprover}
              >
                <Repeat size={13} />
                <span>换人确认</span>
              </button>
            )}

            <Tooltip title="任务文件">
              <button
                type="button"
                className={`${styles.iconChipBtn} ${styles.iconSqBtn}`}
                aria-label="任务文件"
                onClick={() => onOpenTaskDrawer("files")}
              >
                <FolderOpen size={14} />
              </button>
            </Tooltip>

            {canChannels && (
              <Tooltip title="外部渠道">
                <button
                  type="button"
                  className={`${styles.iconChipBtn} ${styles.iconSqBtn}`}
                  aria-label="外部渠道"
                  onClick={() => onOpenTaskDrawer("channels")}
                >
                  <Radio size={14} />
                </button>
              </Tooltip>
            )}

            <div style={{ position: "relative" }}>
              <button
                type="button"
                className={`${styles.iconChipBtn} ${styles.iconSqBtn}`}
                aria-label="更多操作"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleMenu("overflow");
                }}
              >
                <MoreHorizontal size={14} />
              </button>
              {openMenu === "overflow" && (
                <div
                  className={styles.popoverMenu}
                  style={{ top: "calc(100% + 6px)", right: 0, width: 150 }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className={styles.dropdownItem}
                    onClick={() => {
                      onCloseMenu();
                      void onArchiveToggle(!activeGroup.archived_at);
                    }}
                  >
                    <Archive size={13} />
                    <span>
                      {activeGroup.archived_at ? "取消归档" : "归档任务"}
                    </span>
                  </button>
                  {canManage && (
                    <button
                      type="button"
                      className={`${styles.dropdownItem} ${styles.dropdownDanger}`}
                      onClick={() => {
                        onCloseMenu();
                        void onDeleteTask();
                      }}
                    >
                      <Trash2 size={13} />
                      <span>删除任务</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {rightCollapsed && (
              <button
                type="button"
                className={styles.iconChipBtn}
                style={{
                  borderColor: "var(--accent-blue)",
                  color: "var(--accent-blue)",
                  fontWeight: 600,
                }}
                onClick={onExpandRightPanel}
              >
                <PanelRightOpen size={14} />
                <span>
                  展开成果{curVer ? ` · 第 ${curVer.version} 版` : ""}
                </span>
              </button>
            )}
          </div>
        )}
      </div>

      {activeGroup && (
        <div className={styles.pipelineBar}>
          <span className={styles.stripLabel}>协同进度：</span>
          <span className={`${styles.pipeStep} ${styles.pipeDone}`}>
            <span className={styles.pipeCheck}>✓</span>
            <span>{creatorName}提出</span>
          </span>
          <span className={styles.pipeArrow}>›</span>
          {activeRoles.map((role, idx) => {
            const { isActive, isDone } = deriveRolePipeStepState(
              stage,
              idx,
              activeRoles.length,
              activeGroup.current_version,
              isWorking,
            );
            return (
              <span
                key={role.agent_id}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                <span
                  className={`${styles.pipeStep} ${
                    isActive ? styles.pipeActive : isDone ? styles.pipeDone : ""
                  }`}
                >
                  {isDone && !isActive && (
                    <span className={styles.pipeCheck}>✓</span>
                  )}
                  <span>{role.name}</span>
                </span>
                <span className={styles.pipeArrow}>›</span>
              </span>
            );
          })}

          {stage === "paused" && (
            <>
              <span className={`${styles.pipeStep} ${styles.pipeWarn}`}>
                {curVer ? "本轮改稿已暂停" : "AI 起草已暂停"}
              </span>
              <span className={styles.pipeArrow}>›</span>
            </>
          )}

          {collabs.length > 0 && (
            <>
              <span
                className={`${styles.pipeStep} ${
                  confirmedCnt === collabs.length
                    ? styles.pipeDone
                    : !isWorking && stage !== "paused"
                    ? styles.pipeWarn
                    : ""
                }`}
              >
                {confirmedCnt === collabs.length && (
                  <span className={styles.pipeCheck}>✓</span>
                )}
                <span>
                  团队确认 ({confirmedCnt}/{collabs.length})
                </span>
              </span>
              <span className={styles.pipeArrow}>›</span>
            </>
          )}

          <span className={`${styles.pipeStep} ${finalPipeStep.stepCls}`}>
            {finalPipeStep.isApproved ? (
              <>
                <span className={styles.pipeCheck}>✓</span>
                <span>{finalPipeStep.label}</span>
              </>
            ) : (
              finalPipeStep.label
            )}
          </span>

          {canEditRoles && (
            <button
              type="button"
              className={styles.pipeEditBtn}
              onClick={onOpenEditTaskRoles}
            >
              <SlidersHorizontal size={12} />
              <span>调整分工</span>
            </button>
          )}
        </div>
      )}

      <TaskExecutionGuardBanners
        activeGroup={activeGroup}
        stage={stage}
        countdownLeft={countdownLeft}
        onStartExecNow={onStartExecNow}
        onCancelExecCountdown={onCancelExecCountdown}
        onEmergencyStopExec={onEmergencyStopExec}
        onRollbackExec={onRollbackExec}
      />

      <TaskCollaboratorStrip
        activeGroup={activeGroup}
        stage={stage}
        canManage={canManage}
        collabs={collabs}
        inviteCandidates={inviteCandidates}
        boundCodeValue={boundCodeValue}
        canEditCodeBinding={canEditCodeBinding}
        openMenu={openMenu}
        onToggleMenu={onToggleMenu}
        onCloseMenu={onCloseMenu}
        onInviteCollaborator={onInviteCollaborator}
        onRemoveCollaborator={onRemoveCollaborator}
        activeTeamId={activeTeamId}
        codeSources={codeSources}
        onCodeSourcesChanged={onCodeSourcesChanged}
        onBindCodeSource={onBindCodeSource}
        toast={toast}
      />

      <TaskContextAndStaleBanners
        activeGroup={activeGroup}
        stage={stage}
        groupCitations={groupCitations}
        staleReqs={staleReqs}
        onOpenCiteDrawer={onOpenCiteDrawer}
        onDetachRequirement={onDetachRequirement}
        onSyncStaleRequirement={onSyncStaleRequirement}
      />
    </>
  );
}
