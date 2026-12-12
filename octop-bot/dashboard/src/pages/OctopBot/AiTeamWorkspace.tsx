import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { ControlledGoalDetail } from "./workspace/ControlledGoalDetail";
import { NewGoalModal } from "./workspace/NewGoalModal";
import { useTranslation } from "react-i18next";
import { useListPanelCollapsed } from "../../hooks/useListPanelCollapsed";
import { TeamTaskDirectory } from "./workspace/TeamTaskDirectory";
import { MotionConfig } from "motion/react";
import type { AiTeamOverview } from "../../api/modules/octopBot";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useIsMobile } from "../../hooks/useIsMobile";
import { ExperienceLibraryView } from "./aiTeam/ExperienceLibraryView";
import { TaskBoardView } from "./aiTeam/TaskBoardView";
import styles from "./AiTeamWorkspace.module.less";
import { useTaskDetailRuntime } from "./workspace/useTaskDetailRuntime";
import { useTaskLifecycleActions } from "./workspace/useTaskLifecycleActions";
import { useWorkspaceCollabRuleActions } from "./workspace/useWorkspaceCollabRuleActions";
import { useWorkspaceOverviewState } from "./workspace/useWorkspaceOverviewState";
import { useWorkspaceSplitLayout } from "./workspace/useWorkspaceSplitLayout";
import { useWorkspaceTourController } from "./workspace/useWorkspaceTourController";
import {
  WorkspaceDetailFallbackPane,
  WorkspaceMobileNavDrawer,
  WorkspaceStageHeader,
  WorkspaceToastStack,
} from "./workspace/WorkspaceChrome";
import {
  useWorkspaceDialogs,
  WorkspaceModalsHost,
} from "./workspace/WorkspaceModalsHost";
import {
  deriveActiveTaskContext,
  deriveDeliverableViewContext,
  deriveWorkspaceCounts,
  deriveWorkspacePermissions,
  EMPTY_LIST,
  type AiTeamWorkspaceProps,
  type ReqModalTargetPayload,
  type ToastMessage,
  type WorkspaceNavView,
} from "./workspace/workspaceSelectors";
import { WorkspaceTaskDetailPane } from "./workspace/WorkspaceTaskDetailPane";

export type {
  AiTeamWorkspaceProps,
  ReqModalTargetPayload,
  ToastMessage,
  WorkspaceNavView,
};

export default function AiTeamWorkspace({
  activeNav,
  taskDirectory = false,
  onOpenBoard,
  onChangeNav,
  onOpenChat,
  urlGroupId,
  onSelectTaskUrl,
  bots,
  onOpenSearch,
  onOpenCreateBot,
  onOpenCreateManaged,
  onOpenBotSettings,
  onRefreshNativeWorkspace,
  onSyncSearchItems,
}: AiTeamWorkspaceProps) {
  const authUser = useCurrentUser();
  const mobile = useIsMobile();
  const { t } = useTranslation();
  const directoryLayout = taskDirectory && activeNav === "tasks";
  const directoryCollapse = useListPanelCollapsed(
    "oteam.teamTasks.directory.collapsed",
  );
  const permissions = useMemo(
    () => deriveWorkspacePermissions(authUser),
    [authUser],
  );

  const [params, setParams] = useSearchParams();
  const canCreateGoal = activeNav === "tasks" && permissions.canTeamTasks;
  const creatingGoal = canCreateGoal && params.get("new") === "controlled";
  const toggleGoal = (open: boolean) => {
    const next = new URLSearchParams(params);
    if (open) next.set("new", "controlled");
    else next.delete("new");
    setParams(next, { replace: !open });
  };
  const openGoal = canCreateGoal ? () => toggleGoal(true) : undefined;

  const overview = useWorkspaceOverviewState({
    authUserId: authUser?.id ?? null,
    activeNav,
    urlGroupId,
    selectFirstTask: directoryLayout && !mobile,
    refreshDirectory: directoryLayout && !creatingGoal,
    onChangeNav,
    onSelectTaskUrl,
    onSyncSearchItems,
  });
  const {
    bundle,
    tasks,
    loading,
    activeTeamId,
    selectedGroupId,
    taskSubView,
    urlTaskError,
    toast,
    loadBundle,
    navigateToTaskDetail,
    returnToBoard,
  } = overview;

  const layout = useWorkspaceSplitLayout({
    activeNav,
    taskSubView,
    mobile,
    toast,
  });
  const { toggleRightCollapsed } = layout;

  const dialogs = useWorkspaceDialogs({
    activeTeamId,
    botsCount: bots.length,
    onRolesLoaded: overview.patchAvailableRoles,
  });
  const { closeMobileSidebar, openBlankNewTask } = dialogs;

  const taskCtx = useMemo(
    () =>
      deriveActiveTaskContext({
        bundle,
        taskSubView,
        urlGroupId,
        selectedGroupId,
        activeNav,
        urlTaskError,
        authUser,
      }),
    [
      bundle,
      taskSubView,
      urlGroupId,
      selectedGroupId,
      activeNav,
      urlTaskError,
      authUser,
    ],
  );

  const versions = useMemo(
    () => bundle?.deliverable_versions ?? EMPTY_LIST,
    [bundle?.deliverable_versions],
  );
  const groupCitations = bundle?.group_citations ?? EMPTY_LIST;
  const staleReqIds = bundle?.stale_requirement_ids ?? EMPTY_LIST;
  const humanRequests = bundle?.human_requests ?? EMPTY_LIST;
  const pendingCollaborations = bundle?.pending_collaborations ?? EMPTY_LIST;
  const projectRequirements = bundle?.project_requirements ?? EMPTY_LIST;
  const teamExperiences = bundle?.team_experiences ?? EMPTY_LIST;
  const users = bundle?.users ?? EMPTY_LIST;

  const runtime = useTaskDetailRuntime({
    activeNav,
    taskSubView,
    activeGroup: taskCtx.activeGroup,
    activeGroupId: taskCtx.activeGroupId,
    activeTeamId,
    draftUserId: taskCtx.draftUserId,
    currentUserId: taskCtx.currentUserId,
    deliverableVersions: versions,
    liveDraft: bundle?.live_draft ?? null,
    canManageLlm: permissions.canManageLlm,
    canTeamExp: permissions.canTeamExp,
    toast,
    onApplyLiveTaskDetail: overview.applyLiveTaskDetail,
    onPromptRememberExperience: dialogs.promptRememberExperience,
  });
  const { resetSelectedVersion, setPendingAttach } = runtime;

  const deliverable = useMemo(
    () =>
      deriveDeliverableViewContext({
        versions,
        activeGroup: taskCtx.activeGroup,
        activeGroupId: taskCtx.activeGroupId,
        selectedVersion: runtime.selectedVersion,
        docModeByTask: runtime.docModeByTask,
        onlyChangesByTask: runtime.onlyChangesByTask,
        groupCitations,
        staleReqIds,
      }),
    [
      versions,
      taskCtx.activeGroup,
      taskCtx.activeGroupId,
      runtime.selectedVersion,
      runtime.docModeByTask,
      runtime.onlyChangesByTask,
      groupCitations,
      staleReqIds,
    ],
  );

  const counts = useMemo(
    () =>
      deriveWorkspaceCounts({
        tasks,
        humanRequests,
        pendingCollaborations,
        currentUserId: taskCtx.currentUserId,
        projectRequirements,
        teamExperiences,
      }),
    [
      tasks,
      humanRequests,
      pendingCollaborations,
      taskCtx.currentUserId,
      projectRequirements,
      teamExperiences,
    ],
  );

  const openTaskDetail = useCallback(
    (gid: string, preloaded?: AiTeamOverview) => {
      resetSelectedVersion();
      closeMobileSidebar();
      navigateToTaskDetail(gid, preloaded);
    },
    [closeMobileSidebar, navigateToTaskDetail, resetSelectedVersion],
  );
  const selectTask = useCallback(
    (gid: string) => openTaskDetail(gid),
    [openTaskDetail],
  );
  const handleBackToBoard = useCallback(
    () => (onOpenBoard ? onOpenBoard() : returnToBoard(true)),
    [onOpenBoard, returnToBoard],
  );
  const expandRightPanel = useCallback(
    () => toggleRightCollapsed(false),
    [toggleRightCollapsed],
  );
  const clearPendingAttach = useCallback(
    () => setPendingAttach(null),
    [setPendingAttach],
  );

  const tour = useWorkspaceTourController({
    tourUserId: authUser?.id ?? bundle?.current_user?.id ?? null,
    loading,
    urlGroupId,
    activeNav,
    taskSubView,
    tasks,
    activeGroup: taskCtx.activeGroup,
    activeGroupId: taskCtx.activeGroupId,
    mobile,
    narrowViewport: layout.narrowViewport,
    rightCollapsed: layout.rightCollapsed,
    tourAnyModalOpen: dialogs.anyDialogOpen || creatingGoal,
    canChatWithCallback: permissions.canChat && Boolean(onOpenChat),
    canTeamTasks: permissions.canTeamTasks,
    canTeamExp: permissions.canTeamExp,
    onOpenChat,
    onChangeNav,
    onOpenTaskDetail: selectTask,
    onReturnToBoard: handleBackToBoard,
    onResetSelectedVersion: resetSelectedVersion,
    onExpandRightPanel: expandRightPanel,
    onOpenBlankNewTask: openBlankNewTask,
  });

  const lifecycle = useTaskLifecycleActions({
    activeGroup: taskCtx.activeGroup,
    activeRoles: deliverable.activeRoles,
    versions,
    curVer: deliverable.curVer,
    urlGroupId,
    showArchived: overview.showArchived,
    composerText: runtime.composerText,
    activeComposerMode: runtime.activeComposerMode,
    pendingAttach: runtime.pendingAttach,
    qaStreaming: runtime.qaStreaming,
    toast,
    loadBundle,
    applyOverviewSnapshot: overview.applyOverviewSnapshot,
    applyPausedTaskDetail: overview.applyPausedTaskDetail,
    applyCodeSourceTaskDetail: overview.applyCodeSourceTaskDetail,
    returnToBoard,
    onUpdateComposerText: runtime.updateComposerText,
    onClearPendingAttach: clearPendingAttach,
    onStartOptimisticQaStream: runtime.startOptimisticQaStream,
    onClearQaStreaming: runtime.clearQaStreaming,
    onClearStreamingDraft: runtime.clearStreamingDraft,
    onCloseApproveModal: dialogs.closeApproveModal,
    markTourStepDone: tour.markTourStepDone,
  });

  const collabRules = useWorkspaceCollabRuleActions({
    activeGroup: taskCtx.activeGroup,
    activeTeamId,
    currentUserName: taskCtx.currentUserName,
    toast,
    loadBundle,
    applyOverviewSnapshot: overview.applyOverviewSnapshot,
    returnToBoard,
    onSelectTask: selectTask,
    onCloseTransferApproverModal: dialogs.closeTransferApproverModal,
    markTourStepDone: tour.markTourStepDone,
  });

  const effectiveTeamId = activeTeamId ?? bundle?.active_team_id ?? null;
  const showDetailPanels =
    activeNav === "tasks" &&
    taskSubView === "detail" &&
    !urlTaskError &&
    !taskCtx.switchingTask;

  const showDirectory =
    directoryLayout &&
    (mobile
      ? !urlGroupId || dialogs.mobileSidebarOpen
      : !directoryCollapse.collapsed);

  return (
    <MotionConfig reducedMotion="user">
      <div
        ref={layout.rootRef}
        className={`${styles.root} ${
          showDirectory ? styles.directoryLayout : ""
        } ${layout.resizing ? styles.resizing : ""}`}
        data-mobile-directory={(mobile && showDirectory) || undefined}
        style={layout.rootStyle}
      >
        <WorkspaceToastStack
          toasts={overview.toasts}
          onDismiss={overview.dismissToast}
        />

        {directoryLayout && (
          <TeamTaskDirectory
            visible={showDirectory}
            loading={loading}
            pageMode={mobile}
            tasks={tasks}
            selectedId={taskSubView === "detail" ? selectedGroupId : null}
            showArchived={overview.showArchived}
            onShowArchived={overview.toggleShowArchived}
            onSelect={selectTask}
            onNewGoal={openGoal}
            onNew={
              permissions.canTeamTasks
                ? (project) =>
                    project
                      ? dialogs.openProjectNewTask(project)
                      : openBlankNewTask()
                : undefined
            }
            onCollapse={
              mobile
                ? urlGroupId
                  ? closeMobileSidebar
                  : undefined
                : directoryCollapse.toggle
            }
          />
        )}
        <WorkspaceStageHeader
          directoryLayout={directoryLayout}
          showDirectoryButton={directoryLayout && !showDirectory}
          mobile={mobile}
          activeNav={activeNav}
          taskSubView={taskSubView}
          teamName={bundle?.current_user?.team_name}
          users={users}
          availableRoleCount={bundle?.available_roles?.length}
          searchQuery={overview.searchQuery}
          onChangeSearchQuery={overview.setSearchQuery}
          onOpenSearch={onOpenSearch}
          onOpenMobileSidebar={() =>
            directoryLayout && !mobile
              ? directoryCollapse.toggle()
              : dialogs.setMobileSidebarOpen(true)
          }
          onOpenTeamsModal={() => dialogs.setTeamsModalOpen(true)}
          onOpenRolesDrawer={() => dialogs.setAiRolesModalOpen(true)}
          tourTotalSteps={tour.availableTourSteps.length}
          tourActive={tour.tourActive}
          safeTourIdx={tour.safeTourIdx}
          onClickTour={tour.handleTopBarTourClick}
          permissions={permissions}
          demoMode={bundle?.demo_mode}
          onNewGoal={showDirectory ? undefined : openGoal}
          onOpenCreateRequirement={dialogs.openCreateRequirement}
          onOpenNewTask={openBlankNewTask}
          onResetDemo={collabRules.handleResetDemo}
        />

        <div ref={layout.appWindowRef} className={layout.windowClass}>
          <WorkspaceMobileNavDrawer
            mobile={mobile && !directoryLayout}
            open={dialogs.mobileSidebarOpen}
            onClose={closeMobileSidebar}
            currentUserId={taskCtx.currentUserId}
            currentUserName={taskCtx.currentUserName}
            currentUserRoleTitle={taskCtx.currentUserRoleTitle}
            teamName={bundle?.current_user?.team_name}
            activeNav={activeNav}
            taskSubView={taskSubView}
            activeGroupId={taskCtx.activeGroupId}
            tasks={tasks}
            myPendingCount={counts.myPendingCount}
            activeRuleCount={counts.activeRuleCount}
            permissions={permissions}
            onOpenChat={onOpenChat}
            onOpenNewTask={openBlankNewTask}
            onSelectTasksNav={overview.openTasksBoardNav}
            onSelectExpNav={() => onChangeNav("exp")}
            onSelectTask={selectTask}
          />

          {directoryLayout && taskSubView === "board" && (
            <div className={styles.directoryEmpty} role="status">
              {loading
                ? t("teamTaskDirectory.loading", "加载任务中…")
                : tasks.some(
                    (task) => !task.archived_at && task.group_kind !== "chat",
                  )
                ? t("teamTaskDirectory.selectTask", "从目录选择任务")
                : t("teamTaskDirectory.empty", "暂无团队任务")}
            </div>
          )}
          {!directoryLayout &&
            activeNav === "tasks" &&
            taskSubView === "board" && (
              <TaskBoardView
                currentUser={bundle?.current_user ?? null}
                users={users}
                tasks={tasks}
                activeGroup={taskCtx.activeGroup}
                humanRequests={humanRequests}
                pendingCollaborations={pendingCollaborations}
                requirements={projectRequirements}
                experiences={teamExperiences}
                boardStatusFilter={overview.boardStatusFilter}
                canManageLlm={permissions.canManageLlm}
                showArchived={overview.showArchived}
                searchQuery={overview.searchQuery}
                onToggleShowArchived={overview.toggleShowArchived}
                onChangeFilter={overview.setBoardStatusFilter}
                onSelectTask={selectTask}
                onQuickConfirmCollaborator={
                  collabRules.handleQuickConfirmCollaborator
                }
                onReplyHumanRequest={collabRules.handleReplyHumanRequest}
                canSaveAsRule={permissions.canTeamExp}
                onJumpToRules={
                  permissions.canTeamExp ? () => onChangeNav("exp") : undefined
                }
                onOpenNewTask={dialogs.openBoardNewTask}
              />
            )}

          {activeNav === "tasks" && taskSubView === "detail" && (
            <WorkspaceDetailFallbackPane
              urlTaskError={urlTaskError}
              switchingTask={taskCtx.switchingTask}
              onReturnToBoard={handleBackToBoard}
            />
          )}

          {showDetailPanels && taskCtx.controlledGroup && bundle && (
            <ControlledGoalDetail
              key={
                taskCtx.currentUserId + ":" + taskCtx.controlledGroup.group_id
              }
              groupId={taskCtx.controlledGroup.group_id}
              overview={bundle}
              onBack={handleBackToBoard}
            />
          )}
          {showDetailPanels && !taskCtx.controlledGroup && (
            <WorkspaceTaskDetailPane
              overview={overview}
              layout={layout}
              dialogs={dialogs}
              taskCtx={taskCtx}
              deliverable={deliverable}
              versions={versions}
              runtime={runtime}
              lifecycle={lifecycle}
              collabRules={collabRules}
              permissions={permissions}
              effectiveTeamId={effectiveTeamId}
              onBackToBoard={handleBackToBoard}
              onOpenLlmConfig={onOpenBotSettings}
              onMarkReviseDiffDone={() => tour.markTourStepDone("revise_diff")}
            />
          )}

          {activeNav === "exp" && (
            <ExperienceLibraryView
              currentUserId={taskCtx.currentUserId}
              requirements={projectRequirements}
              experiences={teamExperiences}
              statusFilter={overview.expStatusFilter}
              searchQuery={overview.searchQuery}
              onChangeFilter={overview.setExpStatusFilter}
              onEditRequirement={dialogs.openEditRequirement}
              onEditExperience={dialogs.setExpEditTarget}
              onDisableExperience={collabRules.handleDisableExperience}
              onReload={() => loadBundle()}
              toast={toast}
            />
          )}
        </div>

        {creatingGoal && bundle && (
          <NewGoalModal
            key={JSON.stringify([taskCtx.currentUserId, bundle.active_team_id])}
            overview={bundle}
            onClose={() => toggleGoal(false)}
          />
        )}
        <WorkspaceModalsHost
          activeNav={activeNav}
          dialogs={dialogs}
          overview={overview}
          taskCtx={taskCtx}
          deliverable={deliverable}
          runtime={runtime}
          lifecycle={lifecycle}
          collabRules={collabRules}
          tour={tour}
          permissions={permissions}
          effectiveTeamId={effectiveTeamId}
          onOpenChat={onOpenChat}
          onOpenTaskDetail={openTaskDetail}
          onExpandRightPanel={expandRightPanel}
          onCreateNativeBot={onOpenCreateBot}
          onCreateManagedBot={onOpenCreateManaged}
          onRefreshNativeWorkspace={onRefreshNativeWorkspace}
        />
      </div>
    </MotionConfig>
  );
}
