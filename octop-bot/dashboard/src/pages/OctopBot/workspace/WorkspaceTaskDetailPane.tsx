import { useCallback, useEffect, useRef } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { AiTeamDeliverableVersion } from "../../../api/modules/octopBot";
import styles from "../AiTeamWorkspace.module.less";
import { DeliverableRightPanel } from "../aiTeam/DeliverableRightPanel";
import { TaskDetailMiddle } from "../aiTeam/TaskDetailMiddle";
import type { TaskDetailRuntimeController } from "./useTaskDetailRuntime";
import type { TaskLifecycleActionsController } from "./useTaskLifecycleActions";
import type { WorkspaceCollabRuleActionsController } from "./useWorkspaceCollabRuleActions";
import type { WorkspaceOverviewController } from "./useWorkspaceOverviewState";
import type { WorkspaceSplitLayoutController } from "./useWorkspaceSplitLayout";
import type { WorkspaceDialogsController } from "./WorkspaceModalsHost";
import {
  EMPTY_LIST,
  type ActiveTaskContext,
  type DeliverableViewContext,
  type WorkspacePermissions,
} from "./workspaceSelectors";

interface WorkspaceTaskDetailPaneProps {
  overview: WorkspaceOverviewController;
  layout: WorkspaceSplitLayoutController;
  dialogs: WorkspaceDialogsController;
  taskCtx: ActiveTaskContext;
  deliverable: DeliverableViewContext;
  versions: AiTeamDeliverableVersion[];
  runtime: TaskDetailRuntimeController;
  lifecycle: TaskLifecycleActionsController;
  collabRules: WorkspaceCollabRuleActionsController;
  permissions: WorkspacePermissions;
  effectiveTeamId: string | null;
  onBackToBoard: () => void;
  onOpenLlmConfig: () => void;
  onMarkReviseDiffDone: () => void;
}

export function WorkspaceTaskDetailPane({
  overview,
  layout,
  dialogs,
  taskCtx,
  deliverable,
  versions,
  runtime,
  lifecycle,
  collabRules,
  permissions,
  effectiveTeamId,
  onBackToBoard,
  onOpenLlmConfig,
  onMarkReviseDiffDone,
}: WorkspaceTaskDetailPaneProps) {
  const { bundle, loading, toast, updateCodeSources } = overview;
  const users = bundle?.users ?? EMPTY_LIST;
  const messages = bundle?.group_messages ?? EMPTY_LIST;
  const groupCitations = bundle?.group_citations ?? EMPTY_LIST;
  const requirements = bundle?.project_requirements ?? EMPTY_LIST;
  const staleReqIds = bundle?.stale_requirement_ids ?? EMPTY_LIST;
  const humanRequests = bundle?.human_requests ?? EMPTY_LIST;

  const { rightCollapsed, toggleRightCollapsed } = layout;
  const { openTaskFile, closeWorkspaceTab, setRightDockTab } = dialogs;

  const prevGroupIdRef = useRef<string | null>(taskCtx.activeGroupId);
  useEffect(() => {
    const prev = prevGroupIdRef.current;
    prevGroupIdRef.current = taskCtx.activeGroupId;
    if (prev && taskCtx.activeGroupId && prev !== taskCtx.activeGroupId) {
      closeWorkspaceTab();
    }
  }, [taskCtx.activeGroupId, closeWorkspaceTab]);

  const handleOpenTaskFile = useCallback(
    (path?: string | null) => {
      if (rightCollapsed) {
        toggleRightCollapsed(false);
      }
      openTaskFile(path);
    },
    [openTaskFile, rightCollapsed, toggleRightCollapsed],
  );

  const focusDeliverablePanel = (version?: number) => {
    if (version) runtime.selectVersion(version);
    setRightDockTab("deliverable");
    if (rightCollapsed) {
      toggleRightCollapsed(false);
    }
    window.setTimeout(() => {
      document
        .getElementById("ai-team-deliverable-view")
        ?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    }, 50);
  };

  const current = taskCtx.activeGroup;
  const reviewVersion = deliverable.curVer?.version;
  const codeReview =
    current?.pipeline_stage === "awaiting_human" &&
    current.code_source &&
    !current.archived_at &&
    !current.conflict &&
    reviewVersion &&
    reviewVersion === current.current_version &&
    deliverable.isLatestVersion &&
    taskCtx.isTaskApprover &&
    !lifecycle.approvingTask
      ? { version: reviewVersion, submit: lifecycle.handleSubmitRevision }
      : undefined;

  return (
    <>
      <TaskDetailMiddle
        loading={loading}
        currentUserId={taskCtx.currentUserId}
        currentUserDisplayName={taskCtx.currentUserName}
        users={users}
        activeGroup={taskCtx.activeGroup}
        activeRoles={deliverable.activeRoles}
        versions={versions}
        curVer={deliverable.curVer}
        streamingDraft={runtime.streamingDraft}
        canChannels={permissions.canChannels}
        canManageLlm={permissions.canManageLlm}
        rightCollapsed={layout.rightCollapsed}
        messages={messages}
        groupCitations={groupCitations}
        requirements={requirements}
        staleReqIds={staleReqIds}
        humanRequests={humanRequests}
        composerText={runtime.composerText}
        composerMode={runtime.activeComposerMode}
        onChangeComposerMode={runtime.changeComposerMode}
        qaStreaming={runtime.qaStreaming}
        onAdoptQaAsRevision={lifecycle.handleAdoptQaAsRevision}
        pendingAttach={runtime.pendingAttach}
        sendingMsg={lifecycle.sendingMsg}
        pausingTask={lifecycle.pausingTask}
        resumingTask={lifecycle.resumingTask}
        countdownLeft={runtime.countdownLeft}
        onBackToBoard={onBackToBoard}
        onExpandRightPanel={() => layout.toggleRightCollapsed(false)}
        onRenameTask={lifecycle.handleRenameTask}
        onOpenTransferApprover={() => dialogs.setTransferApproverOpen(true)}
        onArchiveToggle={lifecycle.handleArchiveToggle}
        onDeleteTask={lifecycle.handleDeleteTask}
        onOpenTaskDrawer={(drawer) => {
          if (drawer === "files") {
            handleOpenTaskFile(null);
          } else {
            dialogs.setTaskDrawer(drawer);
          }
        }}
        onFocusDeliverable={focusDeliverablePanel}
        onOpenTaskFile={handleOpenTaskFile}
        onInviteCollaborator={collabRules.handleInviteCollaborator}
        onRemoveCollaborator={collabRules.handleRemoveCollaborator}
        onDetachRequirement={(reqId) =>
          collabRules.handleManageReqRef("detach", reqId)
        }
        onSyncStaleRequirement={collabRules.handleSyncStaleRequirement}
        onResolveConflict={collabRules.handleResolveConflict}
        onReplyHumanRequest={collabRules.handleReplyHumanRequest}
        canSaveAsRule={permissions.canTeamExp}
        onCreateHumanRequest={collabRules.handleCreateHumanRequest}
        onPauseTask={lifecycle.handlePauseTask}
        onResumeTask={lifecycle.handleResumeTask}
        onRetryTask={lifecycle.handleRetryTask}
        onOpenLlmConfig={onOpenLlmConfig}
        onStartExecNow={lifecycle.handleStartExecNow}
        onCancelExecCountdown={() => lifecycle.handleCancelExecCountdown()}
        onEmergencyStopExec={lifecycle.handleEmergencyStopExec}
        onRollbackExec={lifecycle.handleRollbackExec}
        onOpenCiteDrawer={dialogs.setCiteDrawerMsgPk}
        onOpenCitePicker={() => dialogs.setCitePickerOpen(true)}
        onUpdateComposerText={runtime.updateComposerText}
        onSetPendingAttach={runtime.setPendingAttach}
        onSendMessage={(text) => void lifecycle.handleSendTaskMessage(text)}
        onOpenNewTask={dialogs.openBlankNewTask}
        activeTeamId={effectiveTeamId}
        codeSources={bundle?.code_sources}
        onCodeSourcesChanged={updateCodeSources}
        onBindCodeSource={lifecycle.handleBindTaskCodeSource}
        toast={toast}
      />

      <AnimatePresence>
        {layout.narrowViewport && !layout.rightCollapsed && (
          <motion.div
            key="mobile-right-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className={styles.mobileRightBackdrop}
            onClick={() => layout.toggleRightCollapsed(true)}
          />
        )}
      </AnimatePresence>

      <DeliverableRightPanel
        codeReview={codeReview}
        currentUserId={taskCtx.currentUserId}
        currentUserDisplayName={taskCtx.currentUserName}
        activeTeamId={effectiveTeamId}
        activeGroup={taskCtx.activeGroup}
        activeRoles={deliverable.activeRoles}
        versions={versions}
        curVer={deliverable.curVer}
        prevVer={deliverable.prevVer}
        isLatestVersion={deliverable.isLatestVersion}
        isTaskApprover={taskCtx.isTaskApprover}
        rightCollapsed={layout.rightCollapsed}
        rightDockTab={dialogs.rightDockTab}
        workspaceTabOpen={dialogs.workspaceTabOpen}
        workspaceFilePath={dialogs.taskFilePath}
        workspaceFileSeq={dialogs.taskFileSeq}
        docMode={deliverable.activeDocMode}
        onlyChanges={deliverable.activeOnlyChanges}
        resizing={layout.resizing}
        approving={lifecycle.approvingTask}
        pausingTask={lifecycle.pausingTask}
        resumingTask={lifecycle.resumingTask}
        streamingDraft={runtime.streamingDraft}
        streamingDraftRoleName={runtime.streamingDraftMeta.roleName}
        streamingDraftComplete={runtime.streamingDraftMeta.complete}
        liveActivity={runtime.liveActivity}
        countdownLeft={runtime.countdownLeft}
        groupCitations={groupCitations}
        staleReqSet={deliverable.staleReqSet}
        humanRequests={humanRequests}
        onToggleRightCollapsed={layout.toggleRightCollapsed}
        onSelectRightDockTab={dialogs.setRightDockTab}
        onCloseWorkspaceTab={dialogs.closeWorkspaceTab}
        onSelectVersion={runtime.selectVersion}
        onChangeDocMode={(mode) => {
          if (!taskCtx.activeGroupId) return;
          if (mode === "diff") onMarkReviseDiffDone();
          runtime.changeDocMode(mode);
        }}
        onToggleOnlyChanges={runtime.toggleOnlyChanges}
        onSetResizing={layout.setResizing}
        onResetWidth={layout.resetRightWidth}
        onOpenManualEdit={() => dialogs.setManualEditOpen(true)}
        onOpenCiteDrawer={dialogs.setCiteDrawerMsgPk}
        onOpenTaskFile={handleOpenTaskFile}
        onConfirmCollaborator={() =>
          taskCtx.activeGroup
            ? collabRules.handleQuickConfirmCollaborator(
                taskCtx.activeGroup.group_id,
              )
            : Promise.resolve()
        }
        onRequestApprove={() => dialogs.setApproveModalOpen(true)}
        onPauseTask={lifecycle.handlePauseTask}
        onResumeTask={lifecycle.handleResumeTask}
        onStartExecNow={lifecycle.handleStartExecNow}
        onCancelExecCountdown={() => lifecycle.handleCancelExecCountdown()}
        onEmergencyStopExec={lifecycle.handleEmergencyStopExec}
        onRollbackExec={lifecycle.handleRollbackExec}
        toast={toast}
      />
    </>
  );
}
