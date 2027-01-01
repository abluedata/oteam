import type { OctopUser } from "../../../api/modules/auth";
import type {
  AiTeamCitationContext,
  AiTeamDeliverableVersion,
  AiTeamExecutionPlan,
  AiTeamExperience,
  AiTeamGroupCitation,
  AiTeamHumanRequest,
  AiTeamOverview,
  AiTeamPipelineRole,
  AiTeamRequirement,
  AiTeamTaskSummary,
  WorkspaceBot,
} from "../../../api/modules/octopBot";
import { canAccessKeys, navAllowed, userCan } from "../../../utils/permissions";
import {
  DEFAULT_ROLES,
  partitionUserPendingItems,
  type TourStepId,
} from "../aiTeamUtils";
import type { ToastAction } from "../TeamAndRoleModals";

export interface ReqModalTargetPayload {
  mode: "confirm" | "edit";
  thread_id?: string;
  msg_pk?: number;
  project_id: string;
  req_id?: string;
  title: string;
  statement: string;
}

export type WorkspaceNavView = "tasks" | "exp";
export type TaskSubView = "board" | "detail";
export type TaskDrawerKind = null | "files" | "channels";
export type DocViewMode = "doc" | "diff";
export type ComposerActionMode = "ask" | "revise";

export interface PendingAttachment {
  name: string;
  content: string;
}

export interface NewTaskPrefill {
  project_id?: string;
  name?: string;
  goal?: string;
  input_content?: string;
  sop_template_id?: string | null;
}

export interface RememberModalState {
  groupId: string;
  sentence: string;
}

export interface AiTeamWorkspaceProps {
  taskDirectory?: boolean;
  onOpenBoard?: () => void;
  activeNav: WorkspaceNavView;
  onChangeNav: (next: WorkspaceNavView) => void;
  onOpenChat?: () => void;
  urlGroupId?: string;
  onSelectTaskUrl?: (groupId: string) => void;
  bots: WorkspaceBot[];
  onOpenSearch: () => void;
  onOpenCreateBot: () => void;
  onOpenCreateManaged: () => void;
  onOpenBotSettings: () => void;
  onRefreshNativeWorkspace: () => void;
  onSyncSearchItems?: (items: {
    tasks: AiTeamTaskSummary[];
    requirements?: AiTeamRequirement[];
    experiences: AiTeamExperience[];
  }) => void;
}

export interface ToastMessage {
  id: number;
  text: string;
  tone: "info" | "success" | "warn" | "error";
  action?: ToastAction;
}

export interface WorkspacePermissions {
  canManageAdmin: boolean;
  canManageLlm: boolean;
  canChat: boolean;
  canTeamTasks: boolean;
  canTeamExp: boolean;
  canChannels: boolean;
}

export const FALLBACK_EXECUTION_PLAN: AiTeamExecutionPlan = {
  has_high_risk: false,
  steps: [
    {
      id: "act_doc",
      label: "归档最新版方案并同步给所有参与人",
      risk: "low",
      reversible: true,
      status: "pending",
      risk_note: "可随时撤回",
    },
    {
      id: "act_ticket",
      label: "按方案拆解并创建研发与测试任务单",
      risk: "medium",
      reversible: true,
      status: "pending",
      risk_note: "执行后可一键撤回删除",
    },
    {
      id: "act_notify",
      label: "发送完成通知给任务参与人",
      risk: "low",
      reversible: true,
      status: "pending",
      risk_note: "站内提醒，撤回后同步标记已取消",
    },
  ],
};

export const EMPTY_LIST: never[] = [];

export function isRunningPipelineStage(stage?: string | null): boolean {
  return stage === "planning" || stage === "executing" || stage === "checking";
}

export function deriveWorkspacePermissions(
  authUser: OctopUser | null,
): WorkspacePermissions {
  return {
    canManageAdmin: canAccessKeys(authUser, "admin"),
    canManageLlm: canAccessKeys(authUser, ["providers", "ollama_models"]),
    canChat: !authUser || navAllowed(authUser, "chat"),
    canTeamTasks: !authUser || navAllowed(authUser, "octop-bot"),
    canTeamExp: !authUser || navAllowed(authUser, "octop-bot-exp"),
    canChannels: userCan(authUser, "channels"),
  };
}

export function deriveActiveTaskContext(params: {
  bundle: AiTeamOverview | null;
  taskSubView: TaskSubView;
  urlGroupId?: string;
  selectedGroupId: string | null;
  activeNav: WorkspaceNavView;
  urlTaskError: string | null;
  authUser: OctopUser | null;
}) {
  const {
    bundle,
    taskSubView,
    urlGroupId,
    selectedGroupId,
    activeNav,
    urlTaskError,
    authUser,
  } = params;
  const expectedGroupId =
    taskSubView === "detail"
      ? urlGroupId || selectedGroupId || null
      : selectedGroupId;
  const selectedTask =
    bundle?.group &&
    (!expectedGroupId || bundle.group.group_id === expectedGroupId)
      ? bundle.group
      : null;
  // The legacy composer, role editor and approval actions only operate on legacy tasks.
  const controlledGroup = selectedTask?.controlled ? selectedTask : null;
  const activeGroup = controlledGroup ? null : selectedTask;
  const activeGroupId = activeGroup?.group_id ?? null;
  const switchingTask =
    activeNav === "tasks" &&
    taskSubView === "detail" &&
    !urlTaskError &&
    Boolean(expectedGroupId) &&
    bundle?.group?.group_id !== expectedGroupId;
  const draftUserId = authUser?.id ?? bundle?.current_user?.id ?? null;

  const currentUserId = bundle?.current_user?.id ?? authUser?.id ?? 0;
  const currentUserName =
    bundle?.current_user?.display_name ||
    authUser?.display_name ||
    authUser?.username ||
    "我";
  const currentUserRoleTitle =
    bundle?.current_user?.role_title || bundle?.current_user?.job_title || "";

  const approverId =
    activeGroup?.approver_user_id ?? activeGroup?.owner_user_id ?? 0;
  const isTaskApprover = Boolean(activeGroup && approverId === currentUserId);
  const canEditTaskRoles = Boolean(
    activeGroup &&
      !activeGroup.sop_summary &&
      !activeGroup.archived_at &&
      activeGroup.pipeline_stage !== "approved" &&
      activeGroup.pipeline_stage !== "exec_countdown" &&
      activeGroup.pipeline_stage !== "executing_actions" &&
      activeGroup.pipeline_stage !== "exec_stopped" &&
      (currentUserId ===
        (activeGroup.approver_user_id ?? activeGroup.owner_user_id) ||
        currentUserId ===
          (activeGroup.creator_user_id ?? activeGroup.owner_user_id)),
  );
  const hasRunningTask = Boolean(
    activeGroup && isRunningPipelineStage(activeGroup.pipeline_stage),
  );

  return {
    expectedGroupId,
    controlledGroup,
    activeGroup,
    activeGroupId,
    switchingTask,
    draftUserId,
    currentUserId,
    currentUserName,
    currentUserRoleTitle,
    approverId,
    isTaskApprover,
    canEditTaskRoles,
    hasRunningTask,
  };
}

export type ActiveTaskContext = ReturnType<typeof deriveActiveTaskContext>;

export function deriveDeliverableViewContext(params: {
  versions: AiTeamDeliverableVersion[];
  activeGroup: AiTeamTaskSummary | null;
  activeGroupId: string | null;
  selectedVersion: number | null;
  docModeByTask: Record<string, DocViewMode>;
  onlyChangesByTask: Record<string, boolean>;
  groupCitations: AiTeamGroupCitation[];
  staleReqIds: string[];
}) {
  const {
    versions,
    activeGroup,
    activeGroupId,
    selectedVersion,
    docModeByTask,
    onlyChangesByTask,
    groupCitations,
    staleReqIds,
  } = params;

  const activeRoles: AiTeamPipelineRole[] = activeGroup?.sop_summary
    ? []
    : activeGroup?.pipeline_roles && activeGroup.pipeline_roles.length > 0
    ? activeGroup.pipeline_roles
    : DEFAULT_ROLES;

  const latestVer: AiTeamDeliverableVersion | null = versions[0] ?? null;
  let curVer: AiTeamDeliverableVersion | null = null;
  if (versions.length > 0) {
    if (selectedVersion !== null) {
      curVer =
        versions.find((v) => v.version === selectedVersion) ?? versions[0];
    } else {
      curVer = versions[0];
    }
  }
  const prevVer: AiTeamDeliverableVersion | null = curVer
    ? versions.find((v) => v.version === curVer.version - 1) ?? null
    : null;
  const isLatestVersion = Boolean(
    curVer && latestVer && curVer.version === latestVer.version,
  );

  let activeDocMode: DocViewMode = "doc";
  if (activeGroupId) {
    const explicit = docModeByTask[activeGroupId];
    if (explicit) {
      activeDocMode = explicit;
    } else if (curVer && curVer.version >= 2 && prevVer) {
      activeDocMode = "diff";
    }
  }
  const activeOnlyChanges = Boolean(
    activeGroupId && onlyChangesByTask[activeGroupId],
  );
  const staleReqSet = new Set(staleReqIds);
  const attachedReqIds = new Set(
    groupCitations
      .map((c) => c.requirement_id)
      .filter((x): x is string => Boolean(x)),
  );

  return {
    activeRoles,
    latestVer,
    curVer,
    prevVer,
    isLatestVersion,
    activeDocMode,
    activeOnlyChanges,
    staleReqSet,
    attachedReqIds,
  };
}

export type DeliverableViewContext = ReturnType<
  typeof deriveDeliverableViewContext
>;

export function deriveWorkspaceCounts(params: {
  tasks: AiTeamTaskSummary[];
  humanRequests: AiTeamHumanRequest[];
  pendingCollaborations: AiTeamTaskSummary[];
  currentUserId: number;
  projectRequirements: AiTeamRequirement[];
  teamExperiences: AiTeamExperience[];
}) {
  const myPendingCount = partitionUserPendingItems({
    tasks: params.tasks,
    humanRequests: params.humanRequests,
    pendingCollaborations: params.pendingCollaborations,
    userId: params.currentUserId,
  }).totalPendingCount;

  const rCnt = params.projectRequirements.filter(
    (r) => r.status === "active",
  ).length;
  const eCnt = params.teamExperiences.filter(
    (e) => e.status === "published",
  ).length;

  return {
    myPendingCount,
    activeRuleCount: rCnt + eCnt,
  };
}

export function shouldUseQaComposerMode(params: {
  activeGroup: AiTeamTaskSummary;
  curVer: AiTeamDeliverableVersion | null;
  composerMode: ComposerActionMode;
}): boolean {
  const { activeGroup, curVer, composerMode } = params;
  const stage = activeGroup.pipeline_stage;
  const isExecStage =
    stage === "exec_countdown" ||
    stage === "executing_actions" ||
    stage === "exec_stopped";
  return (
    Boolean(curVer) &&
    stage !== "need_info" &&
    !isExecStage &&
    !activeGroup.archived_at &&
    composerMode === "ask"
  );
}

export function pickQaResponderRole(
  activeRoles: AiTeamPipelineRole[],
): AiTeamPipelineRole | undefined {
  return (
    [...activeRoles].reverse().find((r) => r.role_slot === "executor") ||
    activeRoles[activeRoles.length - 1]
  );
}

export function pickTourDetailCandidate(
  tasks: AiTeamTaskSummary[],
  activeGroup: AiTeamTaskSummary | null,
  stepId?: TourStepId,
): AiTeamTaskSummary | null {
  const unarchived = tasks.filter(
    (t) => !t.archived_at && t.current_version > 0,
  );
  if (stepId === "confirm_approve") {
    if (
      activeGroup &&
      activeGroup.current_version > 0 &&
      activeGroup.pipeline_stage === "awaiting_human"
    ) {
      return activeGroup;
    }
    return (
      unarchived.find((t) => t.pipeline_stage === "awaiting_human") ??
      (activeGroup &&
      activeGroup.current_version > 0 &&
      activeGroup.pipeline_stage !== "approved"
        ? activeGroup
        : null) ??
      unarchived.find((t) => t.pipeline_stage !== "approved") ??
      (activeGroup && activeGroup.current_version > 0 ? activeGroup : null) ??
      unarchived[0] ??
      null
    );
  }
  if (
    activeGroup &&
    activeGroup.current_version > 0 &&
    activeGroup.pipeline_stage !== "approved"
  ) {
    return activeGroup;
  }
  return (
    unarchived.find(
      (t) => t.revision_count > 0 && t.pipeline_stage !== "approved",
    ) ??
    unarchived.find((t) => t.pipeline_stage !== "approved") ??
    (activeGroup && activeGroup.current_version > 0 ? activeGroup : null) ??
    unarchived[0] ??
    null
  );
}

export function buildReqModalTargetFromCitation(
  ctx: AiTeamCitationContext,
): ReqModalTargetPayload {
  return {
    mode: ctx.requirement ? "edit" : "confirm",
    thread_id: ctx.thread_id,
    msg_pk: ctx.msg_pk,
    project_id: ctx.project_id,
    req_id: ctx.requirement?.req_id,
    title: ctx.requirement?.title || ctx.thread_title,
    statement:
      ctx.requirement?.statement ||
      ctx.context_messages.find((m) => m.is_target)?.text ||
      "",
  };
}
