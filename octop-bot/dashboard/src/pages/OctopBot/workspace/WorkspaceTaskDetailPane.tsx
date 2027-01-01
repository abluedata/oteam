import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "antd";
import { AnimatePresence, motion } from "motion/react";
import type { AiTeamDeliverableVersion } from "../../../api/modules/octopBot/aiTeamTypes";
import type { SopTemplate } from "../../../api/modules/octopBot/sop";
import styles from "../AiTeamWorkspace.module.less";
import { DeliverableRightPanel } from "../aiTeam/DeliverableRightPanel";
import { SopTaskProgress } from "../aiTeam/sopCanvas/SopTaskProgress";
import { TaskSopRuntimeView } from "../aiTeam/sopCanvas/TaskSopRuntimeView";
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
  onOpenSopStudio?: (sopId: string | null) => void;
  onSopTemplatesChanged?: () => Promise<void>;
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
  onOpenSopStudio,
  onSopTemplatesChanged,
}: WorkspaceTaskDetailPaneProps) {
  const { bundle, loading, toast, updateCodeSources } = overview;
  const latestBundle = useRef(bundle);
  useEffect(() => {
    latestBundle.current = bundle;
    return () => {
      latestBundle.current = null;
    };
  }, [bundle]);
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
  const sopRun =
    current && bundle?.sop_run?.group_id === current.group_id
      ? bundle.sop_run
      : null;
  const [decisionDrafts, setDecisionDrafts] = useState<Record<string, string>>(
    {},
  );
  const [collabRunId, setCollabRunId] = useState<string | null>(null);
  const isTaskOwner = Boolean(
    current &&
      (current.creator_user_id ?? current.owner_user_id) ===
        taskCtx.currentUserId,
  );

  if (current && sopRun && collabRunId !== sopRun.run_id) {
    return (
      <div
        style={{
          gridColumn: "1 / -1",
          display: "flex",
          flexDirection: "column",
          minHeight: 0,
          overflow: "hidden",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "wrap",
            padding: "8px 14px",
            borderBottom: "1px solid var(--border-default)",
            background: "var(--bg-surface)",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              flexWrap: "wrap",
              minWidth: 0,
            }}
          >
            <Button size="small" onClick={onBackToBoard}>
              ← 返回看板
            </Button>
            <strong style={{ wordBreak: "break-word" }}>{current.name}</strong>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <Button
              size="small"
              type="primary"
              onClick={() => setCollabRunId(null)}
            >
              SOP 运行态画布
            </Button>
            <Button size="small" onClick={() => setCollabRunId(sopRun.run_id)}>
              协同对话与交付物
            </Button>
          </div>
        </div>
        <TaskSopRuntimeView
          key={sopRun.run_id}
          groupId={current.group_id}
          taskTitle={current.name}
          taskGoal={current.goal}
          decisionDrafts={decisionDrafts}
          onChangeDecisionDraft={(key, value) =>
            setDecisionDrafts((drafts) => {
              const next = { ...drafts };
              if (value) next[key] = value;
              else delete next[key];
              return next;
            })
          }
          highRisk={current.execution_plan?.has_high_risk}
          isTaskOwner={isTaskOwner}
          isTaskApprover={taskCtx.isTaskApprover}
          activeTeamId={effectiveTeamId}
          roleOptions={bundle?.available_roles ?? EMPTY_LIST}
          run={sopRun}
          onRunUpdated={overview.applySopRun}
          onEditTemplate={(sid) => onOpenSopStudio?.(sid)}
          onCapturedTemplate={(tpl: SopTemplate) => {
            const snapshot = latestBundle.current;
            if (snapshot?.sop_run?.run_id !== sopRun.run_id) return;
            overview.applyOverviewSnapshot({
              ...snapshot,
              sop_templates: [
                tpl,
                ...(snapshot.sop_templates ?? []).filter(
                  (item) => item.sop_id !== tpl.sop_id,
                ),
              ],
            });
            onOpenSopStudio?.(tpl.sop_id);
            void onSopTemplatesChanged?.();
          }}
          toast={toast}
        />
      </div>
    );
  }

  const reviewVersion = deliverable.curVer?.version;
  const codeReview =
    !current?.sop_summary &&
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
        sopProgress={
          sopRun && (
            <SopTaskProgress
              run={sopRun}
              onOpenCanvas={() => setCollabRunId(null)}
            />
          )
        }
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
        onChangeComposerMode={sopRun ? undefined : runtime.changeComposerMode}
        qaStreaming={runtime.qaStreaming}
        onAdoptQaAsRevision={
          sopRun ? undefined : lifecycle.handleAdoptQaAsRevision
        }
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
        onPauseTask={sopRun ? undefined : lifecycle.handlePauseTask}
        onResumeTask={sopRun ? undefined : lifecycle.handleResumeTask}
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
        onPauseTask={sopRun ? undefined : lifecycle.handlePauseTask}
        onResumeTask={sopRun ? undefined : lifecycle.handleResumeTask}
        onStartExecNow={lifecycle.handleStartExecNow}
        onCancelExecCountdown={() => lifecycle.handleCancelExecCountdown()}
        onEmergencyStopExec={lifecycle.handleEmergencyStopExec}
        onRollbackExec={lifecycle.handleRollbackExec}
        toast={toast}
      />
    </>
  );
}
