import { useCallback, useEffect, useState } from "react";
import { Drawer } from "antd";
import {
  aiTeamApi,
  type AiTeamAvailableRole,
  type AiTeamCitationContext,
  type AiTeamExperience,
  type AiTeamOverview,
  type AiTeamRequirement,
  type SopTemplate,
} from "../../../api/modules/octopBot";
import { GuidedTourDock } from "../aiTeam/GuidedTourDock";
import type { RightDockTabId } from "../aiTeam/RightDockHeaderBar";
import { GroupChannels } from "../GroupChannels";
import {
  ApproveExecutionModal,
  CitationProvenanceDrawer,
  CitePickerModal,
  ExperienceEditModal,
  ManualDeliverableModal,
  NewTaskModal,
  RememberExperienceModal,
  RequirementModal,
  TeamAndTaskRolesModal,
  TeamManagementModal,
  TransferApproverModal,
} from "../TeamAndRoleModals";
import type { TaskDetailRuntimeController } from "./useTaskDetailRuntime";
import type { TaskLifecycleActionsController } from "./useTaskLifecycleActions";
import type { WorkspaceCollabRuleActionsController } from "./useWorkspaceCollabRuleActions";
import type { WorkspaceOverviewController } from "./useWorkspaceOverviewState";
import type { WorkspaceTourController } from "./useWorkspaceTourController";
import {
  buildReqModalTargetFromCitation,
  EMPTY_LIST,
  FALLBACK_EXECUTION_PLAN,
  type ActiveTaskContext,
  type DeliverableViewContext,
  type NewTaskPrefill,
  type RememberModalState,
  type ReqModalTargetPayload,
  type TaskDrawerKind,
  type WorkspaceNavView,
  type WorkspacePermissions,
} from "./workspaceSelectors";

export function useWorkspaceDialogs({
  activeTeamId,
  botsCount,
  onRolesLoaded,
}: {
  activeTeamId: string | null;
  botsCount: number;
  onRolesLoaded: (roles: AiTeamAvailableRole[]) => void;
}) {
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [taskDrawer, setTaskDrawer] = useState<TaskDrawerKind>(null);
  const [rightDockTab, setRightDockTab] =
    useState<RightDockTabId>("deliverable");
  const [workspaceTabOpen, setWorkspaceTabOpen] = useState(false);
  const [taskFilePath, setTaskFilePath] = useState<string | null>(null);
  const [taskFileSeq, setTaskFileSeq] = useState(0);
  const [teamsModalOpen, setTeamsModalOpen] = useState(false);
  const [aiRolesModalOpen, setAiRolesModalOpen] = useState(false);
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [newTaskDefaultControlled, setNewTaskDefaultControlled] =
    useState(false);
  const [newTaskPrefill, setNewTaskPrefill] = useState<NewTaskPrefill | null>(
    null,
  );
  const [citeDrawerMsgPk, setCiteDrawerMsgPk] = useState<number | null>(null);
  const [citePickerOpen, setCitePickerOpen] = useState(false);
  const [reqModalTarget, setReqModalTarget] =
    useState<ReqModalTargetPayload | null>(null);
  const [expEditTarget, setExpEditTarget] = useState<AiTeamExperience | null>(
    null,
  );
  const [manualEditOpen, setManualEditOpen] = useState(false);
  const [approveModalOpen, setApproveModalOpen] = useState(false);
  const [transferApproverOpen, setTransferApproverOpen] = useState(false);
  const [rememberModalState, setRememberModalState] =
    useState<RememberModalState | null>(null);

  useEffect(() => {
    if (!aiRolesModalOpen && !newTaskOpen) return;
    void aiTeamApi
      .roles(activeTeamId)
      .then((roles) => {
        if (Array.isArray(roles)) onRolesLoaded(roles);
      })
      .catch(() => {
        // ignore
      });
  }, [aiRolesModalOpen, newTaskOpen, botsCount, activeTeamId, onRolesLoaded]);

  const openBlankNewTask = useCallback((controlled = false) => {
    setNewTaskPrefill(null);
    setNewTaskDefaultControlled(controlled);
    setNewTaskOpen(true);
  }, []);

  const openProjectNewTask = (project_id: string) => {
    setNewTaskPrefill({ project_id });
    setNewTaskDefaultControlled(false);
    setNewTaskOpen(true);
  };

  const openBoardNewTask = useCallback((prefillPrompt?: string) => {
    setNewTaskPrefill(prefillPrompt ? { goal: prefillPrompt } : null);
    setNewTaskDefaultControlled(false);
    setNewTaskOpen(true);
  }, []);

  const openSopNewTask = useCallback((sop: SopTemplate) => {
    setNewTaskPrefill({
      name: `${sop.name}任务`,
      goal: sop.description || `按「${sop.name}」SOP 画布执行`,
      sop_template_id: sop.sop_id,
    });
    setNewTaskDefaultControlled(false);
    setNewTaskOpen(true);
  }, []);

  const openCreateRequirement = useCallback(() => {
    setReqModalTarget({
      mode: "confirm",
      project_id: "default",
      title: "",
      statement: "",
    });
  }, []);

  const openEditRequirement = useCallback((req: AiTeamRequirement) => {
    setReqModalTarget({
      mode: "edit",
      project_id: req.project_id,
      req_id: req.req_id,
      title: req.title,
      statement: req.statement,
    });
  }, []);

  const openRequirementFromCitation = useCallback(
    (ctx: AiTeamCitationContext) => {
      setCiteDrawerMsgPk(null);
      setReqModalTarget(buildReqModalTargetFromCitation(ctx));
    },
    [],
  );

  const closeMobileSidebar = useCallback(() => {
    setMobileSidebarOpen(false);
  }, []);

  const openTaskFile = useCallback((path?: string | null) => {
    setTaskFilePath(path?.trim() || null);
    setTaskFileSeq((n) => n + 1);
    setWorkspaceTabOpen(true);
    setRightDockTab("workspace");
  }, []);

  const closeWorkspaceTab = useCallback(() => {
    setWorkspaceTabOpen(false);
    setRightDockTab("deliverable");
    setTaskFilePath(null);
  }, []);

  const closeTaskDrawer = useCallback(() => {
    setTaskDrawer(null);
  }, []);

  const closeApproveModal = useCallback(() => {
    setApproveModalOpen(false);
  }, []);

  const closeTransferApproverModal = useCallback(() => {
    setTransferApproverOpen(false);
  }, []);

  const promptRememberExperience = useCallback((state: RememberModalState) => {
    setRememberModalState(state);
  }, []);

  const anyDialogOpen = Boolean(
    mobileSidebarOpen ||
      taskDrawer ||
      teamsModalOpen ||
      aiRolesModalOpen ||
      newTaskOpen ||
      citeDrawerMsgPk !== null ||
      citePickerOpen ||
      reqModalTarget ||
      expEditTarget ||
      manualEditOpen ||
      approveModalOpen ||
      transferApproverOpen ||
      rememberModalState,
  );

  return {
    mobileSidebarOpen,
    setMobileSidebarOpen,
    closeMobileSidebar,
    taskDrawer,
    setTaskDrawer,
    rightDockTab,
    setRightDockTab,
    workspaceTabOpen,
    taskFilePath,
    taskFileSeq,
    openTaskFile,
    closeWorkspaceTab,
    closeTaskDrawer,
    teamsModalOpen,
    setTeamsModalOpen,
    aiRolesModalOpen,
    setAiRolesModalOpen,
    newTaskOpen,
    setNewTaskOpen,
    newTaskDefaultControlled,
    setNewTaskDefaultControlled,
    newTaskPrefill,
    openBlankNewTask,
    openBoardNewTask,
    openSopNewTask,
    openProjectNewTask,
    citeDrawerMsgPk,
    setCiteDrawerMsgPk,
    citePickerOpen,
    setCitePickerOpen,
    reqModalTarget,
    setReqModalTarget,
    openCreateRequirement,
    openEditRequirement,
    openRequirementFromCitation,
    expEditTarget,
    setExpEditTarget,
    manualEditOpen,
    setManualEditOpen,
    approveModalOpen,
    setApproveModalOpen,
    closeApproveModal,
    transferApproverOpen,
    setTransferApproverOpen,
    closeTransferApproverModal,
    rememberModalState,
    setRememberModalState,
    promptRememberExperience,
    anyDialogOpen,
  };
}

export type WorkspaceDialogsController = ReturnType<typeof useWorkspaceDialogs>;

interface WorkspaceModalsHostProps {
  activeNav: WorkspaceNavView;
  dialogs: WorkspaceDialogsController;
  overview: WorkspaceOverviewController;
  taskCtx: ActiveTaskContext;
  deliverable: DeliverableViewContext;
  runtime: TaskDetailRuntimeController;
  lifecycle: TaskLifecycleActionsController;
  collabRules: WorkspaceCollabRuleActionsController;
  tour: WorkspaceTourController;
  permissions: WorkspacePermissions;
  effectiveTeamId: string | null;
  onOpenChat?: () => void;
  onOpenTaskDetail: (gid: string, preloaded?: AiTeamOverview) => void;
  onExpandRightPanel: () => void;
  onCreateNativeBot: () => void;
  onCreateManagedBot: () => void;
  onRefreshNativeWorkspace: () => void;
}

export function WorkspaceModalsHost({
  activeNav,
  dialogs,
  overview,
  taskCtx,
  deliverable,
  runtime,
  lifecycle,
  collabRules,
  tour,
  permissions,
  effectiveTeamId,
  onOpenChat,
  onOpenTaskDetail,
  onExpandRightPanel,
  onCreateNativeBot,
  onCreateManagedBot,
  onRefreshNativeWorkspace,
}: WorkspaceModalsHostProps) {
  const {
    bundle,
    activeTeamId,
    taskSubView,
    toast,
    loadBundle,
    updateCodeSources,
  } = overview;
  const { activeGroup, currentUserId, currentUserName, approverId } = taskCtx;
  const { canTeamExp, canTeamTasks, canChat } = permissions;
  const users = bundle?.users ?? EMPTY_LIST;
  const handleReloadRulesAndCompleteTour = () => {
    tour.markTourStepDone("team_rules");
    void loadBundle();
  };

  return (
    <>
      {dialogs.taskDrawer === "channels" && activeGroup && (
        <Drawer
          open
          onClose={() => dialogs.setTaskDrawer(null)}
          title="外部渠道绑定"
          width={460}
        >
          <GroupChannels groupId={activeGroup.group_id} />
        </Drawer>
      )}

      <TeamManagementModal
        open={dialogs.teamsModalOpen}
        onClose={() => dialogs.setTeamsModalOpen(false)}
        teams={bundle?.teams ?? EMPTY_LIST}
        members={users}
        activeTeamId={effectiveTeamId}
        onSelectTeam={(tid) =>
          overview.switchActiveTeam(tid, taskCtx.draftUserId)
        }
        onChanged={() => {
          void loadBundle(null, activeTeamId);
          onRefreshNativeWorkspace();
        }}
        toast={toast}
      />

      <TeamAndTaskRolesModal
        open={dialogs.aiRolesModalOpen}
        onClose={() => dialogs.setAiRolesModalOpen(false)}
        roles={bundle?.available_roles ?? EMPTY_LIST}
        activeTeamId={effectiveTeamId}
        hasRunningTask={taskCtx.hasRunningTask}
        taskContext={
          activeNav === "tasks" &&
          taskSubView === "detail" &&
          activeGroup &&
          !activeGroup.sop_summary
            ? {
                taskId: activeGroup.group_id,
                taskName: activeGroup.name ?? "",
                stage: activeGroup.pipeline_stage,
                currentRoles: deliverable.activeRoles,
                canEditTaskRoles: taskCtx.canEditTaskRoles,
                pausingTask: lifecycle.pausingTask,
                resumingTask: lifecycle.resumingTask,
                onPauseTask: lifecycle.handlePauseTask,
                onSaveRoles: lifecycle.handleUpdateTaskRoles,
              }
            : null
        }
        onCreateNativeBot={onCreateNativeBot}
        onCreateManagedBot={onCreateManagedBot}
        onChanged={() => {
          void loadBundle();
          onRefreshNativeWorkspace();
        }}
        toast={toast}
      />

      <NewTaskModal
        open={dialogs.newTaskOpen}
        onClose={() => {
          dialogs.setNewTaskOpen(false);
          dialogs.setNewTaskDefaultControlled(false);
        }}
        currentUserId={currentUserId}
        users={users}
        availableRoles={bundle?.available_roles ?? EMPTY_LIST}
        codeSources={bundle?.code_sources}
        sopTemplates={bundle?.sop_templates}
        onCodeSourcesChanged={updateCodeSources}
        activeTeamId={effectiveTeamId}
        projects={[
          ...new Set(
            overview.tasks.map((task) => task.project_id).filter(Boolean),
          ),
        ]}
        prefill={dialogs.newTaskPrefill}
        defaultControlled={dialogs.newTaskDefaultControlled}
        onControlledCreated={({ target_id }) => {
          toast("已发布受控任务并同步到看板", "success");
          onOpenTaskDetail(target_id);
          void loadBundle();
        }}
        onCreated={(res) => {
          tour.markTourStepDone(
            "create_task",
            tour.tourActive && tour.currentTourStep?.id === "create_task"
              ? "revise_diff"
              : undefined,
          );
          if (res.group?.group_id) {
            onOpenTaskDetail(res.group.group_id, res);
            onExpandRightPanel();
          } else {
            overview.applyOverviewSnapshot(res);
            overview.openTasksBoardNav();
          }
        }}
        toast={toast}
      />

      <ApproveExecutionModal
        open={dialogs.approveModalOpen}
        taskName={activeGroup?.name || "当前任务"}
        plan={activeGroup?.execution_plan ?? FALLBACK_EXECUTION_PLAN}
        approving={lifecycle.approvingTask}
        onClose={dialogs.closeApproveModal}
        onConfirm={(confirmedHighRisk) =>
          void lifecycle.handleConfirmApprovedWithPlan(confirmedHighRisk)
        }
      />

      <TransferApproverModal
        open={dialogs.transferApproverOpen}
        currentApproverId={approverId}
        users={users}
        onClose={dialogs.closeTransferApproverModal}
        onSelectApprover={collabRules.handleSetApprover}
      />

      <RememberExperienceModal
        open={Boolean(dialogs.rememberModalState)}
        userName={currentUserName}
        initialSentence={dialogs.rememberModalState?.sentence || ""}
        onClose={() => dialogs.setRememberModalState(null)}
        onSave={async (sentence) => {
          const gid = dialogs.rememberModalState?.groupId;
          dialogs.setRememberModalState(null);
          await collabRules.handleSaveRememberedExperience(gid, sentence);
        }}
      />

      <CitationProvenanceDrawer
        msgPk={dialogs.citeDrawerMsgPk}
        onClose={() => dialogs.setCiteDrawerMsgPk(null)}
        onEditRequirement={
          canTeamExp ? dialogs.openRequirementFromCitation : undefined
        }
      />

      <RequirementModal
        target={dialogs.reqModalTarget}
        activeTeamId={activeTeamId}
        onClose={() => dialogs.setReqModalTarget(null)}
        onDone={handleReloadRulesAndCompleteTour}
        toast={toast}
      />

      <ExperienceEditModal
        exp={dialogs.expEditTarget}
        onClose={() => dialogs.setExpEditTarget(null)}
        onSaved={handleReloadRulesAndCompleteTour}
        toast={toast}
      />

      <CitePickerModal
        open={dialogs.citePickerOpen}
        requirements={bundle?.project_requirements ?? EMPTY_LIST}
        attachedReqIds={deliverable.attachedReqIds}
        onClose={() => dialogs.setCitePickerOpen(false)}
        onAttachReq={(reqId) => collabRules.handleManageReqRef("attach", reqId)}
      />

      <ManualDeliverableModal
        open={dialogs.manualEditOpen}
        task={activeGroup}
        latestVersion={deliverable.latestVer}
        onClose={() => dialogs.setManualEditOpen(false)}
        onSubmitted={async (newVer) => {
          if (activeGroup) {
            runtime.applyManualDeliverableVersion(activeGroup.group_id, newVer);
            await loadBundle(activeGroup.group_id);
          } else {
            runtime.selectVersion(newVer);
          }
        }}
        toast={toast}
      />

      {tour.availableTourSteps.length > 0 && (
        <GuidedTourDock
          steps={tour.availableTourSteps}
          placement={
            activeNav === "tasks" && taskSubView === "detail"
              ? "detail"
              : "workspace"
          }
          canChat={canChat && Boolean(onOpenChat)}
          canTeamTasks={canTeamTasks}
          canTeamExp={canTeamExp}
          tourActive={tour.tourActive}
          tourMinimized={tour.tourMinimized}
          tourStepIdx={tour.safeTourIdx}
          tourCompletedIds={tour.tourCompletedIds}
          tourWelcomeOpen={tour.tourWelcomeOpen}
          tourFinishOpen={tour.tourFinishOpen}
          occluded={dialogs.anyDialogOpen}
          needsTaskFirst={tour.tourNeedsTaskFirst}
          hasInProgressTask={tour.tourHasInProgressTask}
          hasSavedProgress={tour.tourHasSavedProgress}
          onSetMinimized={tour.setTourMinimized}
          onSetActive={tour.handleSetTourActive}
          onSetWelcomeOpen={tour.setTourWelcomeOpen}
          onSetFinishOpen={tour.setTourFinishOpen}
          onStartTour={tour.handleStartTour}
          onRestartTour={tour.handleRestartTour}
          onResumeTour={tour.handleResumeTour}
          onGoToStep={tour.handleGoToTourStep}
          onFocusStepTarget={(idx) => tour.syncTourStepView(idx, true)}
          onOpenNewTask={() => {
            if (!canTeamTasks) return;
            dialogs.openBlankNewTask();
          }}
          onOpenInProgressTask={tour.handleOpenInProgressTask}
          onOpenChat={onOpenChat}
          onJumpToRules={tour.handleJumpToRulesFromTour}
          onJumpToBoard={tour.handleJumpToBoardFromTour}
        />
      )}
    </>
  );
}
