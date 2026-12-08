import { Fragment, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "antd";
import {
  AlertCircle,
  Archive,
  ArrowLeft,
  AtSign,
  FolderOpen,
  MessageCircle,
  MoreHorizontal,
  PanelRightOpen,
  Paperclip,
  Pause,
  Pencil,
  Play,
  Radio,
  RefreshCw,
  Repeat,
  Send,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Users,
  X,
} from "lucide-react";
import type {
  AiTeamCodeSource,
  AiTeamDeliverableVersion,
  AiTeamGroupCitation,
  AiTeamGroupMessage,
  AiTeamHumanRequest,
  AiTeamPipelineRole,
  AiTeamRequirement,
  AiTeamTaskSummary,
  AiTeamUser,
} from "../../../api/modules/octopBot";
import { publicUrl } from "../../../utils/publicUrl";
import { taskStatusMeta } from "../aiTeamUtils";
import {
  parseUploadedTaskFile,
  TASK_FILE_ACCEPT,
  type ToastFn,
} from "../TeamAndRoleModals";
import { CodeSourcePicker, type CodeSourceSelection } from "./CodeSourcePicker";
import { DeliverableMarkdown } from "./DeliverableMarkdown";
import { DecisionRequestCard, HumanAvatar } from "./TaskBoardView";
import styles from "../AiTeamWorkspace.module.less";

export interface QaStreamingState {
  agentId: string;
  roleName: string;
  text: string;
  progress?: string;
}

export interface TaskDetailMiddleProps {
  loading: boolean;
  currentUserId: number;
  currentUserDisplayName: string;
  users: AiTeamUser[];
  activeGroup: AiTeamTaskSummary | null;
  activeRoles: AiTeamPipelineRole[];
  curVer: AiTeamDeliverableVersion | null;
  canChannels: boolean;
  canManageLlm: boolean;
  rightCollapsed: boolean;
  messages: AiTeamGroupMessage[];
  groupCitations: AiTeamGroupCitation[];
  requirements: AiTeamRequirement[];
  staleReqIds: string[];
  humanRequests: AiTeamHumanRequest[];
  composerText: string;
  composerMode?: "ask" | "revise";
  onChangeComposerMode?: (mode: "ask" | "revise") => void;
  qaStreaming?: QaStreamingState | null;
  onAdoptQaAsRevision?: (answerText: string) => void;
  pendingAttach: { name: string; content: string } | null;
  sendingMsg: boolean;
  pausingTask?: boolean;
  resumingTask?: boolean;
  countdownLeft: number;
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
  onResolveConflict: (chosenOption: string) => Promise<void>;
  onReplyHumanRequest: (
    requestId: string,
    answer: string,
    saveAsRule: boolean,
  ) => Promise<void>;
  canSaveAsRule?: boolean;
  onCreateHumanRequest: (
    targetUserId: number,
    question: string,
  ) => Promise<void>;
  onPauseTask?: () => Promise<void>;
  onResumeTask?: () => Promise<void>;
  onRetryTask: () => Promise<void>;
  onOpenLlmConfig: () => void;
  onStartExecNow: () => Promise<void>;
  onCancelExecCountdown: () => Promise<void>;
  onEmergencyStopExec: () => Promise<void>;
  onRollbackExec: () => Promise<void>;
  onOpenCiteDrawer: (msgPk: number) => void;
  onOpenCitePicker: () => void;
  onUpdateComposerText: (next: string) => void;
  onSetPendingAttach: (next: { name: string; content: string } | null) => void;
  onSendMessage: (overrideText?: string) => void;
  onOpenNewTask?: () => void;
  onOpenEditTaskRoles?: () => void;
  activeTeamId?: string | null;
  codeSources?: AiTeamCodeSource[];
  onCodeSourcesChanged?: (items: AiTeamCodeSource[]) => void;
  onBindCodeSource?: (next: CodeSourceSelection | null) => Promise<void>;
  toast?: ToastFn;
}

const NEED_INFO_QUICK_ANSWERS = [
  "给老客户做积分兑换激励，产出用于产研评审的产品方案",
  "给前后端联调用，需要接口字段和异常保护说明",
];

function AiRoleAvatar({
  agentId,
  senderName,
}: {
  agentId: string;
  senderName: string;
}) {
  const lower = `${agentId} ${senderName}`.toLowerCase();
  if (lower.includes("plan") || senderName.includes("规划")) {
    return (
      <img
        src={publicUrl("assets/svg/avatar-ai-planner.svg")}
        alt=""
        className={styles.aiRoleAvatar}
      />
    );
  }
  if (lower.includes("check") || senderName.includes("检查")) {
    return (
      <img
        src={publicUrl("assets/svg/avatar-ai-checker.svg")}
        alt=""
        className={styles.aiRoleAvatar}
      />
    );
  }
  return (
    <img
      src={publicUrl("assets/svg/avatar-ai-executor.svg")}
      alt=""
      className={styles.aiRoleAvatar}
    />
  );
}

function aiRoleBadgeMeta(
  agentId: string,
  senderName: string,
): { label: string; cls: string } {
  const lower = `${agentId} ${senderName}`.toLowerCase();
  if (lower.includes("plan") || senderName.includes("规划")) {
    return { label: "星轨拆解", cls: styles.aiRoleTagPlan };
  }
  if (lower.includes("check") || senderName.includes("检查")) {
    return { label: "翠绿核验", cls: styles.aiRoleTagCheck };
  }
  return { label: "靛紫智核", cls: styles.aiRoleTagExec };
}

export function TaskDetailMiddle({
  loading,
  currentUserId,
  currentUserDisplayName,
  users,
  activeGroup,
  activeRoles,
  curVer,
  canChannels,
  canManageLlm,
  rightCollapsed,
  messages,
  groupCitations,
  requirements,
  staleReqIds,
  humanRequests,
  composerText,
  composerMode = "ask",
  onChangeComposerMode,
  qaStreaming = null,
  onAdoptQaAsRevision,
  pendingAttach,
  sendingMsg,
  pausingTask = false,
  resumingTask = false,
  countdownLeft,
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
  onResolveConflict,
  onReplyHumanRequest,
  canSaveAsRule = true,
  onCreateHumanRequest,
  onPauseTask,
  onResumeTask,
  onRetryTask,
  onOpenLlmConfig,
  onStartExecNow,
  onCancelExecCountdown,
  onEmergencyStopExec,
  onRollbackExec,
  onOpenCiteDrawer,
  onOpenCitePicker,
  onUpdateComposerText,
  onSetPendingAttach,
  onSendMessage,
  onOpenNewTask,
  onOpenEditTaskRoles,
  activeTeamId,
  codeSources,
  onCodeSourcesChanged,
  onBindCodeSource,
  toast,
}: TaskDetailMiddleProps) {
  const { t } = useTranslation();
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [parsingAttach, setParsingAttach] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [openMenu, setOpenMenu] = useState<
    null | "overflow" | "invite" | "ask"
  >(null);
  const [askTargetId, setAskTargetId] = useState<number>(0);
  const [askQuestion, setAskQuestion] = useState("");

  useEffect(() => {
    setEditingTitle(false);
    setOpenMenu(null);
  }, [activeGroup?.group_id]);

  const otherMembers = users.filter((u) => u.id !== currentUserId);
  useEffect(() => {
    if (
      otherMembers.length > 0 &&
      !otherMembers.some((u) => u.id === askTargetId)
    ) {
      setAskTargetId(otherMembers[0].id);
    }
  }, [otherMembers, askTargetId]);

  const stage = activeGroup?.pipeline_stage;
  const isWorking =
    stage === "planning" || stage === "executing" || stage === "checking";
  const isExecStage =
    stage === "exec_countdown" ||
    stage === "executing_actions" ||
    stage === "exec_stopped";
  const canToggleQaMode =
    Boolean(curVer) &&
    stage !== "need_info" &&
    !isExecStage &&
    !activeGroup?.archived_at;
  const isQaMode = canToggleQaMode && composerMode === "ask";
  const isQaBusy = Boolean(qaStreaming);
  const composerLocked = isWorking || pausingTask || resumingTask || isQaBusy;

  useEffect(() => {
    if (isWorking && openMenu === "ask") {
      setOpenMenu(null);
    }
  }, [isWorking, openMenu]);

  const activeStageMeta = taskStatusMeta(stage, activeGroup);
  const activePillCls =
    activeStageMeta.tone === "amber"
      ? styles.pillAmber
      : activeStageMeta.tone === "green"
      ? styles.pillGreen
      : activeStageMeta.tone === "red"
      ? styles.pillRed
      : styles.pillBlue;

  const creatorId =
    activeGroup?.creator_user_id ?? activeGroup?.owner_user_id ?? 0;
  const creatorName =
    activeGroup?.creator_name || activeGroup?.owner_name || "发起人";
  const approverId =
    activeGroup?.approver_user_id ?? activeGroup?.owner_user_id ?? 0;
  const approverName =
    activeGroup?.approver_name || activeGroup?.owner_name || "负责人";
  const canManage = currentUserId === approverId || currentUserId === creatorId;
  const collabs = activeGroup?.collaborators ?? [];
  const canEditRoles = Boolean(
    activeGroup &&
      onOpenEditTaskRoles &&
      canManage &&
      !activeGroup.archived_at &&
      stage !== "approved" &&
      stage !== "exec_countdown" &&
      stage !== "executing_actions" &&
      stage !== "exec_stopped",
  );
  const canEditCodeBinding = Boolean(
    activeGroup &&
      onBindCodeSource &&
      !activeGroup.archived_at &&
      stage !== "approved" &&
      stage !== "exec_countdown" &&
      stage !== "executing_actions" &&
      stage !== "exec_stopped" &&
      (canManage || collabs.some((c) => c.user_id === currentUserId)),
  );
  const boundCodeValue: CodeSourceSelection | null = activeGroup?.code_source
    ?.source_id
    ? {
        source_id: activeGroup.code_source.source_id,
        branch: activeGroup.code_source.branch || "",
        subdirectory: activeGroup.code_source.subdirectory || "",
      }
    : null;
  const confirmedCnt = collabs.filter((c) => c.status === "confirmed").length;
  const inviteCandidates = users.filter(
    (u) => u.id !== approverId && !collabs.some((c) => c.user_id === u.id),
  );
  const taskPendingReqs = humanRequests.filter(
    (r) => r.group_id === activeGroup?.group_id && r.status === "pending",
  );

  const staleReqs = staleReqIds
    .map((id) => requirements.find((r) => r.req_id === id))
    .filter((r): r is AiTeamRequirement => Boolean(r));

  const commitTitle = () => {
    const trimmed = titleDraft.trim();
    setEditingTitle(false);
    if (trimmed && activeGroup && trimmed !== activeGroup.name) {
      void onRenameTask(trimmed);
    }
  };

  const renderModelConfigText = (text: string) => {
    if (!canManageLlm || !text.includes("检查模型配置")) {
      return text;
    }
    const parts = text.split("检查模型配置");
    return parts.map((part, idx) => (
      <Fragment key={idx}>
        {part}
        {idx < parts.length - 1 && (
          <button
            type="button"
            className={styles.linkInlineBtn}
            style={{
              display: "inline",
              padding: 0,
              margin: "0 1px",
              textDecoration: "underline",
              fontWeight: 600,
            }}
            onClick={onOpenLlmConfig}
          >
            检查模型配置
          </button>
        )}
      </Fragment>
    ));
  };

  return (
    <section
      className={`${styles.midCol} ${styles.viewEnter}`}
      onClick={() => {
        if (openMenu) setOpenMenu(null);
      }}
    >
      {/* Header */}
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
              {stage === "exec_countdown"
                ? `⏳ ${countdownLeft} 秒后执行`
                : stage === "paused"
                ? "已暂停"
                : activeStageMeta.label}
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
                  setOpenMenu((cur) =>
                    cur === "overflow" ? null : "overflow",
                  );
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
                      setOpenMenu(null);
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
                        setOpenMenu(null);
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

      {/* Human + AI Relay Bar */}
      {activeGroup && (
        <div className={styles.pipelineBar}>
          <span className={styles.stripLabel}>协同进度：</span>
          <span className={`${styles.pipeStep} ${styles.pipeDone}`}>
            <span className={styles.pipeCheck}>✓</span>
            <span>{creatorName}提出</span>
          </span>
          <span className={styles.pipeArrow}>›</span>
          {activeRoles.map((role, idx) => {
            const hasDraft = (activeGroup.current_version || 0) > 0;
            const isActive =
              (stage === "planning" && idx === 0) ||
              (stage === "executing" &&
                idx === Math.min(1, activeRoles.length - 1)) ||
              (stage === "checking" && idx === activeRoles.length - 1) ||
              (stage === "need_info" && idx === 0);
            const isDone =
              (!isWorking && hasDraft) ||
              (stage === "executing" && idx === 0) ||
              (stage === "checking" && idx < activeRoles.length - 1);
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

          <span
            className={`${styles.pipeStep} ${
              stage === "approved"
                ? styles.pipeDone
                : stage === "exec_stopped" ||
                  stage === "error" ||
                  activeGroup.conflict
                ? styles.pipeRed
                : stage === "executing_actions"
                ? styles.pipeActive
                : (!isWorking && stage !== "paused") ||
                  taskPendingReqs.length > 0
                ? styles.pipeWarn
                : ""
            }`}
          >
            {stage === "approved" ? (
              <>
                <span className={styles.pipeCheck}>✓</span>
                <span>{approverName}已完成</span>
              </>
            ) : stage === "exec_countdown" ? (
              "8 秒内可撤回"
            ) : stage === "executing_actions" ? (
              "AI 执行中"
            ) : stage === "exec_stopped" ? (
              "已紧急停止"
            ) : taskPendingReqs.length > 0 ? (
              `⏳ 等${taskPendingReqs[0].target_user_name}确认`
            ) : (
              `待${approverName}确认`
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

      {/* 3-Layer Post-Approval Execution Interception Banners */}
      {activeGroup && stage === "exec_countdown" && (
        <div className={styles.execGuardBanner}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className={styles.countdownPill}>
              {Math.max(0, countdownLeft)}
            </span>
            <span>
              {countdownLeft > 0 ? (
                <>
                  <strong>秒后 AI 开始执行已批准的操作</strong>
                  （点错可随时撤销，不会改动任何外部数据）
                </>
              ) : (
                <strong>倒计时结束，正在确认执行状态…</strong>
              )}
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button
              type="button"
              disabled={countdownLeft <= 0}
              className={`${styles.btnSecondary} ${styles.btnSm}`}
              onClick={() => void onStartExecNow()}
            >
              立即开始
            </button>
            <button
              type="button"
              disabled={countdownLeft <= 0}
              className={`${styles.btnDanger} ${styles.btnSm}`}
              onClick={() => void onCancelExecCountdown()}
            >
              撤销审批
            </button>
          </div>
        </div>
      )}

      {activeGroup &&
        stage === "executing_actions" &&
        activeGroup.execution && (
          <div
            className={`${styles.execGuardBanner} ${styles.execGuardRunning}`}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className={`${styles.statusPill} ${styles.pillBlue}`}>
                执行中{" "}
                {Math.min(
                  (activeGroup.execution.current_step_idx ?? 0) + 1,
                  activeGroup.execution.steps.length,
                )}
                /{activeGroup.execution.steps.length}
              </span>
              <span>
                {activeGroup.execution.steps[
                  activeGroup.execution.current_step_idx ?? 0
                ]?.label
                  ? `正在执行「${
                      activeGroup.execution.steps[
                        activeGroup.execution.current_step_idx ?? 0
                      ].label
                    }」，发现问题可随时紧急叫停`
                  : "AI 正在按清单分步执行，发现问题可随时紧急叫停"}
              </span>
            </div>
            <button
              type="button"
              className={`${styles.btnDanger} ${styles.btnSm}`}
              onClick={() => void onEmergencyStopExec()}
            >
              紧急停止
            </button>
          </div>
        )}

      {activeGroup && stage === "exec_stopped" && activeGroup.execution && (
        <div className={`${styles.execGuardBanner} ${styles.execGuardStopped}`}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <AlertCircle size={15} color="var(--accent-red)" />
            <span>
              <strong>
                已由 {activeGroup.execution.stopped_by_name || "成员"} 紧急停止
              </strong>
              {activeGroup.execution.steps.some(
                (s) => s.status === "done" && !s.reversible,
              )
                ? "，后续步骤已拦截，含需手动处理的已完成项"
                : "，未执行步骤已全部拦截"}
            </span>
          </div>
          <button
            type="button"
            className={`${styles.btnPrimary} ${styles.btnSm}`}
            onClick={() => void onRollbackExec()}
          >
            {activeGroup.execution.steps.some(
              (s) => s.status === "done" && !s.reversible,
            )
              ? "撤回可恢复操作并退回修改"
              : "撤回已做操作并退回修改"}
          </button>
        </div>
      )}

      {/* Collaborator Strip */}
      {activeGroup && (
        <div className={styles.collabStrip}>
          <span className={styles.stripLabel}>
            <Users size={13} />
            <span>参与人：</span>
          </span>

          {collabs.length === 0 && (
            <span style={{ color: "var(--text-muted)" }}>
              暂未添加参与人，可邀请同事一起看方案和提修改意见
            </span>
          )}

          {collabs.map((c) => {
            const chipCls =
              c.status === "confirmed"
                ? styles.collabConfirmed
                : c.status === "revised"
                ? styles.collabRevised
                : styles.collabPending;
            const stText =
              c.status === "confirmed"
                ? "已确认 ✓"
                : c.status === "revised"
                ? "已提意见 · 待核对"
                : "待确认";
            return (
              <div
                key={c.user_id}
                className={`${styles.collabChip} ${chipCls}`}
                title={c.focus}
              >
                <HumanAvatar
                  userId={c.user_id}
                  name={c.user_name}
                  roleTitle={c.role_title}
                />
                <span>
                  <strong>{c.user_name}</strong> · {stText}
                </span>
                {canManage && stage !== "approved" && (
                  <button
                    type="button"
                    className={styles.chipCloseBtn}
                    title="移出参与人"
                    onClick={() => void onRemoveCollaborator(c.user_id)}
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            );
          })}

          {canManage && stage !== "approved" && inviteCandidates.length > 0 && (
            <div style={{ position: "relative" }}>
              <button
                type="button"
                className={styles.miniBtn}
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenMenu((cur) => (cur === "invite" ? null : "invite"));
                }}
              >
                + 邀请同事
              </button>
              {openMenu === "invite" && (
                <div
                  className={styles.popoverMenu}
                  style={{ top: "calc(100% + 6px)", left: 0, width: 240 }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: "var(--text-muted)",
                      padding: "4px 8px",
                    }}
                  >
                    邀请同事一起看方案和提修改意见
                  </div>
                  {inviteCandidates.map((cand) => (
                    <button
                      key={cand.id}
                      type="button"
                      className={styles.dropdownItem}
                      onClick={() => {
                        setOpenMenu(null);
                        void onInviteCollaborator(cand.id);
                      }}
                    >
                      <HumanAvatar
                        userId={cand.id}
                        name={cand.display_name || cand.username}
                      />
                      <span style={{ flex: 1 }}>
                        <strong>{cand.display_name || cand.username}</strong> ·{" "}
                        {cand.role_title || cand.job_title}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {(boundCodeValue || canEditCodeBinding) && (
            <div
              style={{
                marginLeft: "auto",
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                maxWidth: "100%",
              }}
            >
              <CodeSourcePicker
                compact
                confirmUnbind
                allowQuickClear={false}
                activeTeamId={activeTeamId}
                value={boundCodeValue}
                boundSummary={activeGroup.code_source ?? null}
                sources={codeSources}
                onSourcesChanged={onCodeSourcesChanged}
                onChange={(next) => {
                  if (onBindCodeSource) {
                    return onBindCodeSource(next);
                  }
                  return undefined;
                }}
                disabled={!canEditCodeBinding}
                placeholderLabel="关联代码"
                toast={toast ?? (() => {})}
              />
              {activeGroup.code_source?.subdirectory && (
                <span
                  style={{
                    fontSize: 11.5,
                    color: "var(--text-muted)",
                    whiteSpace: "nowrap",
                  }}
                >
                  /{activeGroup.code_source.subdirectory}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Referenced Team Rules Strip */}
      {activeGroup && groupCitations.length > 0 && (
        <div className={styles.contextStrip}>
          <span className={styles.stripLabel}>
            <Shield size={13} />
            <span>已自动参考：</span>
          </span>
          {groupCitations.map((c) => (
            <div key={c.msg_pk} className={styles.provChip}>
              <button
                type="button"
                className={styles.provChipInner}
                onClick={() => onOpenCiteDrawer(c.msg_pk)}
              >
                <HumanAvatar name={c.owner_name} />
                <span>
                  {c.owner_name}：{c.quote_excerpt.slice(0, 22)}
                  {c.quote_excerpt.length > 22 ? "…" : ""}
                </span>
              </button>
              {c.requirement_id && (
                <button
                  type="button"
                  className={styles.chipCloseBtn}
                  title="本次任务不再参考这条要求"
                  onClick={() => void onDetachRequirement(c.requirement_id)}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Stale Requirement Sync Banner */}
      {activeGroup &&
        stage !== "approved" &&
        staleReqs.map((req) => (
          <div key={req.req_id} className={styles.staleSyncBanner}>
            <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
              <HumanAvatar
                userId={req.confirmed_by}
                name={req.confirmed_by_name}
              />
              <span>
                <strong>{req.confirmed_by_name}</strong> 刚刚更新了团队要求「
                {req.title}」：{req.statement}
              </span>
            </div>
            <button
              type="button"
              className={styles.btnAmber}
              onClick={() => void onSyncStaleRequirement(req.req_id)}
            >
              按新要求自动改一版
            </button>
          </div>
        ))}

      {/* Conversation Feed */}
      <div className={styles.feed}>
        {!activeGroup ? (
          loading ? (
            <div className={styles.emptyBox}>正在加载任务协作内容…</div>
          ) : (
            <div className={styles.emptyBox}>
              <div style={{ marginBottom: onOpenNewTask ? 10 : 0 }}>
                还没有选择任务，可以先从看板打开或新建一个团队任务。
              </div>
              {onOpenNewTask && (
                <button
                  type="button"
                  className={`${styles.btnPrimary} ${styles.btnSm}`}
                  onClick={onOpenNewTask}
                >
                  新建任务
                </button>
              )}
            </div>
          )
        ) : (
          <>
            {messages.map((msg) => {
              const isHuman = msg.role === "user";
              const isErrorMsg =
                msg.slot.startsWith("system:llm_error") ||
                msg.slot.startsWith("system:pipeline_error") ||
                msg.slot.startsWith("system:qa_error");
              const isQaQuestion = msg.slot === "human:question";
              const isReviseMsg = msg.slot === "human:reject";
              const isQaAnswer = msg.slot === "qa:answer";
              const isMe =
                isHuman &&
                (msg.sender_user_id === currentUserId ||
                  msg.sender_name === currentUserDisplayName);
              const isNeedInfoPrompt =
                !isHuman &&
                stage === "need_info" &&
                msg.message_id === messages[messages.length - 1]?.message_id;

              const roleTag = !isHuman
                ? aiRoleBadgeMeta(msg.agent_id, msg.sender_name)
                : null;

              return (
                <div
                  key={msg.message_id}
                  className={`${styles.msgItem} ${styles.msgHangRow} ${styles.msgEnter}`}
                >
                  <div className={styles.msgAvatarCol}>
                    {isHuman ? (
                      <HumanAvatar
                        userId={msg.sender_user_id}
                        name={msg.sender_name}
                        roleTitle={msg.sender_role_title}
                        size="md"
                      />
                    ) : (
                      <AiRoleAvatar
                        agentId={msg.agent_id}
                        senderName={msg.sender_name}
                      />
                    )}
                  </div>

                  <div className={styles.msgBodyCol}>
                    <div className={styles.msgMeta}>
                      <span className={styles.msgSender}>
                        {msg.sender_name}
                        {isHuman && msg.sender_role_title
                          ? ` · ${msg.sender_role_title}`
                          : ""}
                      </span>
                      {roleTag && (
                        <span
                          aria-hidden="true"
                          className={`${styles.aiRoleTag} ${roleTag.cls}`}
                        >
                          {roleTag.label}
                        </span>
                      )}
                      {isQaQuestion && (
                        <span className={styles.msgSlotTagQa}>提问</span>
                      )}
                      {isReviseMsg && (
                        <span className={styles.msgSlotTagRevise}>
                          修改意见
                        </span>
                      )}
                      {isQaAnswer && (
                        <span className={styles.msgSlotTagQa}>
                          只读答疑 · 未改报告
                        </span>
                      )}
                      <span className={styles.msgTime}>{msg.time_label}</span>
                    </div>

                    <div
                      className={`${styles.bubble} ${
                        isErrorMsg
                          ? styles.bubbleHalt
                          : isHuman
                          ? isMe
                            ? styles.bubbleHuman
                            : styles.bubbleColleague
                          : styles.bubbleMarkdown
                      }`}
                    >
                      {isErrorMsg ? (
                        renderModelConfigText(msg.text)
                      ) : isHuman ? (
                        msg.text
                      ) : (
                        <>
                          <DeliverableMarkdown
                            contentMd={msg.text}
                            groupCitations={groupCitations}
                            onOpenCiteDrawer={onOpenCiteDrawer}
                          />
                          {isQaAnswer &&
                            canToggleQaMode &&
                            !isWorking &&
                            !isQaBusy && (
                              <div className={styles.qaActionBar}>
                                {onAdoptQaAsRevision && (
                                  <button
                                    type="button"
                                    className={styles.qaAdoptBtn}
                                    disabled={sendingMsg}
                                    onClick={() =>
                                      onAdoptQaAsRevision(msg.text)
                                    }
                                  >
                                    <Sparkles size={12} />
                                    <span>按此修改报告</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className={styles.miniBtn}
                                  onClick={() => {
                                    onChangeComposerMode?.("ask");
                                    composerInputRef.current?.focus();
                                  }}
                                >
                                  继续追问
                                </button>
                              </div>
                            )}
                        </>
                      )}
                    </div>

                    {isNeedInfoPrompt && (
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: 6,
                          marginTop: 2,
                        }}
                      >
                        {NEED_INFO_QUICK_ANSWERS.map((ans) => (
                          <button
                            key={ans}
                            type="button"
                            className={styles.miniBtn}
                            onClick={() => onUpdateComposerText(ans)}
                          >
                            一键填入：{ans}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {qaStreaming && (
              <div
                className={`${styles.msgItem} ${styles.msgHangRow} ${styles.msgEnter}`}
              >
                <div className={styles.msgAvatarCol}>
                  <AiRoleAvatar
                    agentId={qaStreaming.agentId}
                    senderName={qaStreaming.roleName}
                  />
                </div>
                <div className={styles.msgBodyCol}>
                  <div className={styles.msgMeta}>
                    <span className={styles.msgSender}>
                      {qaStreaming.roleName}
                    </span>
                    <span className={styles.msgSlotTagQa}>只读答疑中…</span>
                  </div>
                  <div className={`${styles.bubble} ${styles.bubbleMarkdown}`}>
                    {qaStreaming.progress && (
                      <div className={styles.qaProgressLine}>
                        {qaStreaming.progress}
                      </div>
                    )}
                    {qaStreaming.text ? (
                      <DeliverableMarkdown
                        contentMd={qaStreaming.text}
                        groupCitations={groupCitations}
                        onOpenCiteDrawer={onOpenCiteDrawer}
                      />
                    ) : (
                      <span style={{ color: "var(--text-muted)", fontSize: 13 }}>
                        正在结合当前报告核对并组织回答…
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Opinion Conflict Resolution Card */}
            {activeGroup.conflict && (
              <div className={styles.conflictCard}>
                <div className={styles.conflictCardAccent} />
                <div className={styles.boardCardBody}>
                  <div className={styles.boardCardHead}>
                    <span
                      className={styles.boardCardTitle}
                      style={{
                        color: "var(--accent-red)",
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <AlertCircle size={15} />
                      <span>
                        意见不一致，需要统一：{activeGroup.conflict.topic}
                      </span>
                    </span>
                    <span className={`${styles.statusPill} ${styles.pillRed}`}>
                      先统一再改
                    </span>
                  </div>

                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns:
                        "repeat(auto-fit, minmax(220px, 1fr))",
                      gap: 8,
                    }}
                  >
                    {activeGroup.conflict.sides.map((side, idx) => (
                      <div key={idx} className={styles.conflictSide}>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 6,
                            marginBottom: 4,
                            fontWeight: 700,
                          }}
                        >
                          <HumanAvatar
                            userId={side.user_id}
                            name={side.user_name}
                          />
                          <span>
                            {side.user_name}
                            {side.role_title ? `（${side.role_title}）` : ""}
                          </span>
                        </div>
                        <div style={{ color: "var(--text-secondary)" }}>
                          {side.stance}
                        </div>
                      </div>
                    ))}
                  </div>

                  {activeGroup.conflict.ai_suggestion && (
                    <div
                      style={{
                        fontSize: 12.5,
                        color: "var(--text-secondary)",
                        padding: "6px 10px",
                        borderRadius: 8,
                        background: "var(--accent-amber-bg)",
                      }}
                    >
                      <strong style={{ color: "var(--accent-amber)" }}>
                        AI 折中建议：
                      </strong>
                      {activeGroup.conflict.ai_suggestion}
                    </div>
                  )}

                  <div className={styles.decisionOpts}>
                    {activeGroup.conflict.options.map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        className={styles.decisionOptBtn}
                        onClick={() => void onResolveConflict(opt)}
                      >
                        <span>{opt}</span>
                        <span
                          style={{
                            fontSize: 11.5,
                            color: "var(--accent-blue)",
                            fontWeight: 600,
                          }}
                        >
                          按这个方案改
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Pending Cross-Role Human Requests */}
            {taskPendingReqs.map((req) =>
              req.target_user_id === currentUserId ? (
                <DecisionRequestCard
                  key={req.request_id}
                  req={req}
                  inFeed
                  canSaveAsRule={canSaveAsRule}
                  onReply={onReplyHumanRequest}
                />
              ) : (
                <div
                  key={req.request_id}
                  className={styles.boardCardStatic}
                  style={{ maxWidth: 640 }}
                >
                  <div
                    className={`${styles.boardCardAccent} ${styles.boardCardAccentAmber}`}
                  />
                  <div className={styles.boardCardBody}>
                    <div className={styles.boardCardHead}>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 7,
                          fontSize: 12.5,
                          color: "var(--text-secondary)",
                        }}
                      >
                        <HumanAvatar
                          userId={req.target_user_id}
                          name={req.target_user_name}
                        />
                        <span>
                          等待{" "}
                          <strong style={{ color: "var(--text-primary)" }}>
                            {req.target_user_name}
                            {req.target_role_title
                              ? `（${req.target_role_title}）`
                              : ""}
                          </strong>{" "}
                          确认
                        </span>
                      </div>
                    </div>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                      {req.question}
                    </div>
                  </div>
                </div>
              ),
            )}

            {/* Paused Task Recovery Card (when right panel is expanded, middle feed shows guidance; when collapsed, composer bar pins the action) */}
            {stage === "paused" && !rightCollapsed && (
              <div
                className={`${styles.bubble} ${styles.bubblePaused}`}
                style={{ maxWidth: 640 }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    color: "var(--accent-amber)",
                    fontWeight: 600,
                  }}
                >
                  <Pause size={15} />
                  <span>任务已暂停</span>
                </div>
                <div
                  style={{
                    fontSize: 12.5,
                    color: "var(--text-secondary)",
                    marginTop: 6,
                  }}
                >
                  {curVer
                    ? `当前仍显示第 ${curVer.version} 版。继续任务将按原要求重新生成新版；也可以补充修改意见后再生成。`
                    : "继续任务将按原要求重新生成；也可以在下方补充说明后再生成。"}
                </div>
              </div>
            )}

            {/* Explicit Model Error Recovery Card */}
            {stage === "error" && (
              <div
                className={`${styles.bubble} ${styles.bubbleHalt}`}
                style={{ maxWidth: 640 }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    color: "var(--accent-red)",
                    fontWeight: 600,
                  }}
                >
                  <AlertCircle size={15} />
                  <span>
                    AI 没能完成：
                    {activeGroup.error_message ||
                      "模型执行失败，请检查模型配置后重试"}
                  </span>
                </div>
                {!canManageLlm && (
                  <div
                    style={{
                      fontSize: 12.5,
                      color: "var(--text-secondary)",
                      marginTop: 6,
                    }}
                  >
                    {canManage
                      ? "请联系管理员检查模型配置，完成后点「重试」"
                      : "请联系管理员检查模型配置，完成后请任务创建人或验收人重试"}
                  </div>
                )}
                {(canManage || canManageLlm) && (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      marginTop: 8,
                    }}
                  >
                    {canManageLlm && (
                      <button
                        type="button"
                        className={`${styles.btnSecondary} ${styles.btnSm}`}
                        onClick={onOpenLlmConfig}
                      >
                        检查模型配置
                      </button>
                    )}
                    {canManage && (
                      <button
                        type="button"
                        className={`${styles.btnSecondary} ${styles.btnSm}`}
                        style={{
                          borderColor: "var(--accent-red)",
                          color: "var(--accent-red)",
                        }}
                        onClick={() => void onRetryTask()}
                      >
                        <RefreshCw size={13} />
                        <span>重试</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Composer */}
      {activeGroup && (
        <div
          className={`${styles.composer} ${
            stage === "need_info" ? styles.composerNeedInfo : ""
          }`}
        >
          {stage === "need_info" && (
            <div
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: "var(--accent-amber)",
              }}
            >
              直接回答上面的问题，AI 会接着完成初稿
            </div>
          )}

          {stage === "paused" && rightCollapsed && (
            <div className={styles.pausedComposerBar}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  minWidth: 0,
                  flex: 1,
                }}
              >
                <Pause
                  size={14}
                  style={{ color: "var(--accent-amber)", flexShrink: 0 }}
                />
                <span style={{ fontSize: 12.5, color: "var(--text-primary)" }}>
                  <strong>任务已暂停</strong>
                  <span style={{ color: "var(--text-secondary)" }}>
                    {curVer
                      ? ` · 当前第 ${curVer.version} 版，可继续或下方补充意见`
                      : " · 可直接继续或下方补充说明"}
                  </span>
                </span>
              </div>
              {onResumeTask && (
                <button
                  type="button"
                  disabled={resumingTask}
                  className={`${styles.btnPrimary} ${styles.btnSm}`}
                  onClick={() => void onResumeTask()}
                >
                  <Play size={13} />
                  <span>{resumingTask ? "正在继续…" : "继续任务"}</span>
                </button>
              )}
            </div>
          )}

          {openMenu === "ask" && otherMembers.length > 0 && (
            <div
              className={styles.popoverMenu}
              style={{
                bottom: "calc(100% + 6px)",
                left: 16,
                right: 16,
                padding: 14,
                gap: 10,
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <strong style={{ fontSize: 13 }}>
                  问同事一个需要确认的问题
                </strong>
                <button
                  type="button"
                  className={styles.iconChipBtn}
                  onClick={() => setOpenMenu(null)}
                >
                  <X size={13} />
                </button>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <label style={{ fontSize: 12, fontWeight: 600 }}>
                  问哪位同事？
                </label>
                <select
                  className={styles.textInputInline}
                  value={askTargetId}
                  onChange={(e) => setAskTargetId(Number(e.target.value))}
                >
                  {otherMembers.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.display_name || m.username} ·{" "}
                      {m.role_title || m.job_title}
                      {m.responsibility ? `（${m.responsibility}）` : ""}
                    </option>
                  ))}
                </select>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <label style={{ fontSize: 12, fontWeight: 600 }}>
                  具体问题（1 句话）
                </label>
                <input
                  type="text"
                  className={styles.textInputInline}
                  placeholder="例如：高并发兑换超出库存时，前端展示排队还是直接提示抢光？"
                  value={askQuestion}
                  onChange={(e) => setAskQuestion(e.target.value)}
                />
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button
                  type="button"
                  disabled={!askQuestion.trim()}
                  className={`${styles.btnPrimary} ${styles.btnSm}`}
                  onClick={() => {
                    const q = askQuestion.trim();
                    if (!q || !askTargetId) return;
                    setAskQuestion("");
                    setOpenMenu(null);
                    void onCreateHumanRequest(askTargetId, q);
                  }}
                >
                  发给同事
                </button>
              </div>
            </div>
          )}

          <div className={styles.composerPod}>
            {stage !== "need_info" && (
              <div className={styles.composerToolbar}>
                <div className={styles.composerLeftBtns}>
                  {canToggleQaMode && onChangeComposerMode && (
                    <div
                      className={styles.composerModeSwitch}
                      role="group"
                      aria-label="发送模式"
                    >
                      <button
                        type="button"
                        disabled={composerLocked}
                        aria-pressed={isQaMode}
                        className={`${styles.composerModeBtn} ${
                          isQaMode ? styles.composerModeBtnActive : ""
                        }`}
                        onClick={() => onChangeComposerMode("ask")}
                      >
                        <MessageCircle size={12} />
                        <span>向 AI 提问</span>
                      </button>
                      <button
                        type="button"
                        data-tour-target="revise-btn"
                        disabled={composerLocked}
                        aria-pressed={!isQaMode}
                        className={`${styles.composerModeBtn} ${
                          !isQaMode ? styles.composerModeBtnActive : ""
                        }`}
                        onClick={() => onChangeComposerMode("revise")}
                      >
                        <Pencil size={12} />
                        <span>提修改意见</span>
                      </button>
                    </div>
                  )}

                  <label
                    className={`${styles.miniBtn} ${
                      isWorking || isQaBusy || parsingAttach
                        ? styles.miniBtnDisabled
                        : ""
                    }`}
                    title={
                      isWorking
                        ? "AI 生成中，如需调整请先暂停任务"
                        : isQaBusy
                        ? "AI 正在回答提问，请稍候"
                        : undefined
                    }
                  >
                    <Paperclip size={13} />
                    <span>{parsingAttach ? "正在解析…" : "补充资料"}</span>
                    <input
                      type="file"
                      accept={TASK_FILE_ACCEPT}
                      disabled={isWorking || isQaBusy || parsingAttach}
                      style={{ display: "none" }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (!f) return;
                        setParsingAttach(true);
                        void parseUploadedTaskFile(f, t)
                          .then((doc) => {
                            onSetPendingAttach({
                              name: doc.name,
                              content: doc.content,
                            });
                          })
                          .catch((err) => {
                            toast?.(
                              err instanceof Error
                                ? err.message
                                : `解析「${f.name}」失败`,
                              "error",
                            );
                          })
                          .finally(() => setParsingAttach(false));
                      }}
                    />
                  </label>

                  <button
                    type="button"
                    disabled={isWorking || isQaBusy}
                    title={
                      isWorking
                        ? "AI 生成中，如需调整请先暂停任务"
                        : isQaBusy
                        ? "AI 正在回答提问，请稍候"
                        : undefined
                    }
                    className={styles.miniBtn}
                    onClick={onOpenCitePicker}
                  >
                    <Shield size={13} />
                    <span>引用团队要求</span>
                  </button>

                  {otherMembers.length > 0 && (
                    <button
                      type="button"
                      disabled={isWorking || isQaBusy}
                      title={
                        isWorking
                          ? "AI 生成中，如需调整请先暂停任务"
                          : isQaBusy
                          ? "AI 正在回答提问，请稍候"
                          : undefined
                      }
                      className={styles.miniBtn}
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpenMenu((cur) => (cur === "ask" ? null : "ask"));
                      }}
                    >
                      <AtSign size={13} />
                      <span>找同事确认</span>
                    </button>
                  )}
                </div>

                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    fontSize: 11.5,
                    color: "var(--text-muted)",
                  }}
                >
                  {canToggleQaMode && !isWorking && (
                    <span
                      className={
                        isQaMode
                          ? styles.composerModeHintAsk
                          : styles.composerModeHintRevise
                      }
                    >
                      {isQaMode
                        ? "只读答疑 · 不重写报告"
                        : `将生成第 ${(curVer?.version ?? 0) + 1} 版`}
                    </span>
                  )}
                  {pendingAttach && (
                    <span className={styles.provChip}>
                      <span>📎 {pendingAttach.name}</span>
                      <button
                        type="button"
                        className={styles.chipCloseBtn}
                        onClick={() => onSetPendingAttach(null)}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  )}
                  <span>以 {currentUserDisplayName} 身份参与</span>
                </div>
              </div>
            )}

            <div className={styles.composerInputRow}>
              <textarea
                ref={composerInputRef}
                className={styles.composerTextarea}
                rows={1}
                disabled={composerLocked}
                placeholder={
                  isWorking
                    ? rightCollapsed
                      ? "AI 正在生成，如需调整请先点击暂停任务…"
                      : "AI 正在生成，如需调整请先点右侧「暂停任务」…"
                    : isQaBusy
                    ? "AI 正在回答提问，请稍候…"
                    : stage === "need_info"
                    ? "回答上面的问题，AI 会接着完成初稿…"
                    : isQaMode
                    ? `围绕第 ${curVer?.version ?? 1} 版报告向 AI 提问，不会重写报告（Enter 发送，Shift+Enter 换行）…`
                    : stage === "paused"
                    ? curVer
                      ? "补充修改意见后发送，AI 将重新生成新版…"
                      : "补充说明后发送，AI 将重新生成…"
                    : "写明需要修改或补充的内容，发送后将生成新版报告（Enter 发送，Shift+Enter 换行）…"
                }
                value={composerText}
                onChange={(e) => onUpdateComposerText(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing &&
                    e.keyCode !== 229
                  ) {
                    e.preventDefault();
                    if (
                      sendingMsg ||
                      composerLocked ||
                      (!composerText.trim() && !pendingAttach)
                    ) {
                      return;
                    }
                    onSendMessage();
                  }
                }}
              />
              {isWorking && rightCollapsed && onPauseTask ? (
                <button
                  type="button"
                  className={`${styles.btnAmber} ${styles.composerSendBtn}`}
                  disabled={pausingTask}
                  onClick={() => void onPauseTask()}
                >
                  <Pause size={13} />
                  <span>{pausingTask ? "正在暂停…" : "暂停任务"}</span>
                </button>
              ) : (
                <button
                  type="button"
                  className={`${styles.btnPrimary} ${styles.composerSendBtn}`}
                  disabled={
                    sendingMsg ||
                    composerLocked ||
                    (!composerText.trim() && !pendingAttach)
                  }
                  onClick={() => onSendMessage()}
                >
                  <Send size={13} />
                  <span>
                    {sendingMsg
                      ? "发送中…"
                      : isQaBusy
                      ? "回答中…"
                      : stage === "need_info"
                      ? "发送并继续"
                      : isQaMode
                      ? "提问"
                      : stage === "paused"
                      ? curVer
                        ? "发送并生成新版"
                        : "发送并生成"
                      : canToggleQaMode
                      ? "提交意见并改稿"
                      : "发送"}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
