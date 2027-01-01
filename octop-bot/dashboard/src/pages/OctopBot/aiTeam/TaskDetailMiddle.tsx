import { useEffect, useRef, useState } from "react";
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
import type { ToastFn } from "../TeamAndRoleModals";
import type { CodeSourceSelection } from "./CodeSourcePicker";
import { TaskBottomComposer } from "./taskDetail/TaskBottomComposer";
import { TaskMessageTimeline } from "./taskDetail/TaskMessageTimeline";
import { TaskProgressAndRolesBar } from "./taskDetail/TaskProgressAndRolesBar";
import { AiRoleAvatar } from "./taskDetail/TaskRoleAvatar";
import {
  aiRoleBadgeMeta,
  deriveTaskDetailState,
  type QaStreamingState,
  type TaskDetailOpenMenu,
} from "./taskDetail/taskDetailHelpers";
import styles from "../AiTeamWorkspace.module.less";

export { AiRoleAvatar, aiRoleBadgeMeta, type QaStreamingState };

export interface TaskDetailMiddleProps {
  sopProgress?: React.ReactNode;
  loading: boolean;
  currentUserId: number;
  currentUserDisplayName: string;
  users: AiTeamUser[];
  activeGroup: AiTeamTaskSummary | null;
  activeRoles: AiTeamPipelineRole[];
  curVer: AiTeamDeliverableVersion | null;
  streamingDraft?: string;
  canChannels: boolean;
  canManageLlm: boolean;
  rightCollapsed: boolean;
  versions: AiTeamDeliverableVersion[];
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
  onFocusDeliverable?: (version?: number) => void;
  onOpenTaskFile?: (path?: string | null) => void;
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
  activeTeamId?: string | null;
  codeSources?: AiTeamCodeSource[];
  onCodeSourcesChanged?: (items: AiTeamCodeSource[]) => void;
  onBindCodeSource?: (next: CodeSourceSelection | null) => Promise<void>;
  toast?: ToastFn;
}

export function TaskDetailMiddle({
  sopProgress,
  loading,
  currentUserId,
  currentUserDisplayName,
  users,
  activeGroup,
  activeRoles,
  curVer,
  streamingDraft = "",
  canChannels,
  canManageLlm,
  rightCollapsed,
  versions,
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
  onFocusDeliverable,
  onOpenTaskFile,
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
  activeTeamId,
  codeSources,
  onCodeSourcesChanged,
  onBindCodeSource,
  toast,
}: TaskDetailMiddleProps) {
  const composerInputRef = useRef<HTMLTextAreaElement>(null);
  const [openMenu, setOpenMenu] = useState<TaskDetailOpenMenu>(null);

  useEffect(() => {
    setOpenMenu(null);
  }, [activeGroup?.group_id]);

  const derived = deriveTaskDetailState({
    currentUserId,
    users,
    activeGroup,
    curVer,
    composerMode,
    qaStreaming,
    pausingTask,
    resumingTask,
    countdownLeft,
    requirements,
    staleReqIds,
    humanRequests,
    hasBindCodeSourceHandler: Boolean(onBindCodeSource),
  });

  useEffect(() => {
    if (derived.isWorking && openMenu === "ask") {
      setOpenMenu(null);
    }
  }, [derived.isWorking, openMenu]);

  const handleToggleMenu = (menu: Exclude<TaskDetailOpenMenu, null>) => {
    setOpenMenu((cur) => (cur === menu ? null : menu));
  };

  const handleCloseMenu = () => {
    setOpenMenu(null);
  };

  return (
    <section
      className={`${styles.midCol} ${styles.viewEnter}`}
      onClick={() => {
        if (openMenu) setOpenMenu(null);
      }}
    >
      <TaskProgressAndRolesBar
        sopProgress={sopProgress}
        loading={loading}
        users={users}
        activeGroup={activeGroup}
        activeRoles={activeRoles}
        curVer={curVer}
        canChannels={canChannels}
        rightCollapsed={rightCollapsed}
        countdownLeft={countdownLeft}
        groupCitations={groupCitations}
        derived={derived}
        openMenu={openMenu}
        onToggleMenu={handleToggleMenu}
        onCloseMenu={handleCloseMenu}
        onBackToBoard={onBackToBoard}
        onExpandRightPanel={onExpandRightPanel}
        onRenameTask={onRenameTask}
        onOpenTransferApprover={onOpenTransferApprover}
        onArchiveToggle={onArchiveToggle}
        onDeleteTask={onDeleteTask}
        onOpenTaskDrawer={onOpenTaskDrawer}
        onInviteCollaborator={onInviteCollaborator}
        onRemoveCollaborator={onRemoveCollaborator}
        onDetachRequirement={onDetachRequirement}
        onSyncStaleRequirement={onSyncStaleRequirement}
        onStartExecNow={onStartExecNow}
        onCancelExecCountdown={onCancelExecCountdown}
        onEmergencyStopExec={onEmergencyStopExec}
        onRollbackExec={onRollbackExec}
        onOpenCiteDrawer={onOpenCiteDrawer}
        activeTeamId={activeTeamId}
        codeSources={codeSources}
        onCodeSourcesChanged={onCodeSourcesChanged}
        onBindCodeSource={onBindCodeSource}
        toast={toast}
      />

      <TaskMessageTimeline
        loading={loading}
        currentUserId={currentUserId}
        currentUserDisplayName={currentUserDisplayName}
        activeGroup={activeGroup}
        curVer={curVer}
        streamingDraft={streamingDraft}
        stage={derived.stage}
        isWorking={derived.isWorking}
        isQaBusy={derived.isQaBusy}
        canToggleQaMode={derived.canToggleQaMode}
        canManage={derived.canManage}
        canManageLlm={canManageLlm}
        canSaveAsRule={canSaveAsRule}
        rightCollapsed={rightCollapsed}
        sendingMsg={sendingMsg}
        versions={versions}
        messages={messages}
        groupCitations={groupCitations}
        taskPendingReqs={derived.taskPendingReqs}
        qaStreaming={qaStreaming}
        onOpenNewTask={onOpenNewTask}
        onOpenCiteDrawer={onOpenCiteDrawer}
        onFocusDeliverable={onFocusDeliverable}
        onOpenTaskFile={onOpenTaskFile}
        onAdoptQaAsRevision={onAdoptQaAsRevision}
        onChangeComposerMode={onChangeComposerMode}
        onFocusComposer={() => composerInputRef.current?.focus()}
        onUpdateComposerText={onUpdateComposerText}
        onResolveConflict={onResolveConflict}
        onReplyHumanRequest={onReplyHumanRequest}
        onOpenLlmConfig={onOpenLlmConfig}
        onRetryTask={onRetryTask}
      />

      <TaskBottomComposer
        activeGroup={activeGroup}
        curVer={curVer}
        currentUserDisplayName={currentUserDisplayName}
        otherMembers={derived.otherMembers}
        stage={derived.stage}
        isWorking={derived.isWorking}
        isQaBusy={derived.isQaBusy}
        isQaMode={derived.isQaMode}
        canToggleQaMode={derived.canToggleQaMode}
        composerLocked={derived.composerLocked}
        rightCollapsed={rightCollapsed}
        composerText={composerText}
        pendingAttach={pendingAttach}
        sendingMsg={sendingMsg}
        pausingTask={pausingTask}
        resumingTask={resumingTask}
        openMenu={openMenu}
        composerInputRef={composerInputRef}
        onToggleMenu={handleToggleMenu}
        onCloseMenu={handleCloseMenu}
        onChangeComposerMode={onChangeComposerMode}
        onPauseTask={onPauseTask}
        onResumeTask={onResumeTask}
        onCreateHumanRequest={onCreateHumanRequest}
        onOpenCitePicker={onOpenCitePicker}
        onUpdateComposerText={onUpdateComposerText}
        onSetPendingAttach={onSetPendingAttach}
        onSendMessage={onSendMessage}
        toast={toast}
      />
    </section>
  );
}
