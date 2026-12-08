import type {
  AiTeamCollaborator,
  AiTeamDeliverableVersion,
  AiTeamHumanRequest,
  AiTeamRequirement,
  AiTeamTaskSummary,
  AiTeamUser,
} from "../../../../api/modules/octopBot";
import { taskStatusMeta } from "../../aiTeamUtils";
import type { CodeSourceSelection } from "../CodeSourcePicker";
import styles from "../../AiTeamWorkspace.module.less";

export type TaskDetailOpenMenu = null | "overflow" | "invite" | "ask";

export type AiRoleVisualKind = "plan" | "check" | "exec";

export interface QaStreamingState {
  agentId: string;
  roleName: string;
  text: string;
  progress?: string;
}

export const NEED_INFO_QUICK_ANSWERS = [
  "给老客户做积分兑换激励，产出用于产研评审的产品方案",
  "给前后端联调用，需要接口字段和异常保护说明",
];

export function resolveAiRoleVisualKind(
  agentId: string,
  senderName: string,
): AiRoleVisualKind {
  const lower = `${agentId} ${senderName}`.toLowerCase();
  if (lower.includes("plan") || senderName.includes("规划")) {
    return "plan";
  }
  if (lower.includes("check") || senderName.includes("检查")) {
    return "check";
  }
  return "exec";
}

export function aiRoleBadgeMeta(
  agentId: string,
  senderName: string,
): { label: string; cls: string } {
  const kind = resolveAiRoleVisualKind(agentId, senderName);
  if (kind === "plan") {
    return { label: "星轨拆解", cls: styles.aiRoleTagPlan };
  }
  if (kind === "check") {
    return { label: "翠绿核验", cls: styles.aiRoleTagCheck };
  }
  return { label: "靛紫智核", cls: styles.aiRoleTagExec };
}

export interface DerivedTaskDetailState {
  stage: string | undefined;
  isWorking: boolean;
  isExecStage: boolean;
  canToggleQaMode: boolean;
  isQaMode: boolean;
  isQaBusy: boolean;
  composerLocked: boolean;
  activePillCls: string;
  statusPillLabel: string;
  creatorId: number;
  creatorName: string;
  approverId: number;
  approverName: string;
  canManage: boolean;
  collabs: AiTeamCollaborator[];
  canEditRoles: boolean;
  canEditCodeBinding: boolean;
  boundCodeValue: CodeSourceSelection | null;
  confirmedCnt: number;
  inviteCandidates: AiTeamUser[];
  otherMembers: AiTeamUser[];
  taskPendingReqs: AiTeamHumanRequest[];
  staleReqs: AiTeamRequirement[];
}

export interface DeriveTaskDetailInput {
  currentUserId: number;
  users: AiTeamUser[];
  activeGroup: AiTeamTaskSummary | null;
  curVer: AiTeamDeliverableVersion | null;
  composerMode: "ask" | "revise";
  qaStreaming: QaStreamingState | null;
  pausingTask: boolean;
  resumingTask: boolean;
  countdownLeft: number;
  requirements: AiTeamRequirement[];
  staleReqIds: string[];
  humanRequests: AiTeamHumanRequest[];
  hasEditTaskRolesHandler: boolean;
  hasBindCodeSourceHandler: boolean;
}

export function deriveTaskDetailState({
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
  hasEditTaskRolesHandler,
  hasBindCodeSourceHandler,
}: DeriveTaskDetailInput): DerivedTaskDetailState {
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

  const activeStageMeta = taskStatusMeta(stage, activeGroup);
  const activePillCls =
    activeStageMeta.tone === "amber"
      ? styles.pillAmber
      : activeStageMeta.tone === "green"
      ? styles.pillGreen
      : activeStageMeta.tone === "red"
      ? styles.pillRed
      : styles.pillBlue;
  const statusPillLabel =
    stage === "exec_countdown"
      ? `⏳ ${countdownLeft} 秒后执行`
      : stage === "paused"
      ? "已暂停"
      : activeStageMeta.label;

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
      hasEditTaskRolesHandler &&
      canManage &&
      !activeGroup.archived_at &&
      stage !== "approved" &&
      stage !== "exec_countdown" &&
      stage !== "executing_actions" &&
      stage !== "exec_stopped",
  );
  const canEditCodeBinding = Boolean(
    activeGroup &&
      hasBindCodeSourceHandler &&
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
  const otherMembers = users.filter((u) => u.id !== currentUserId);
  const taskPendingReqs = humanRequests.filter(
    (r) => r.group_id === activeGroup?.group_id && r.status === "pending",
  );
  const staleReqs = staleReqIds
    .map((id) => requirements.find((r) => r.req_id === id))
    .filter((r): r is AiTeamRequirement => Boolean(r));

  return {
    stage,
    isWorking,
    isExecStage,
    canToggleQaMode,
    isQaMode,
    isQaBusy,
    composerLocked,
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
    otherMembers,
    taskPendingReqs,
    staleReqs,
  };
}

export function deriveRolePipeStepState(
  stage: string | undefined,
  idx: number,
  totalRoles: number,
  currentVersion: number | undefined,
  isWorking: boolean,
): { isActive: boolean; isDone: boolean } {
  const hasDraft = (currentVersion || 0) > 0;
  const isActive =
    (stage === "planning" && idx === 0) ||
    (stage === "executing" && idx === Math.min(1, totalRoles - 1)) ||
    (stage === "checking" && idx === totalRoles - 1) ||
    (stage === "need_info" && idx === 0);
  const isDone =
    (!isWorking && hasDraft) ||
    (stage === "executing" && idx === 0) ||
    (stage === "checking" && idx < totalRoles - 1);
  return { isActive, isDone };
}

export function deriveFinalPipeStepMeta({
  stage,
  hasConflict,
  isWorking,
  approverName,
  pendingTargetUserName,
}: {
  stage: string | undefined;
  hasConflict: boolean;
  isWorking: boolean;
  approverName: string;
  pendingTargetUserName?: string;
}): { stepCls: string; isApproved: boolean; label: string } {
  const stepCls =
    stage === "approved"
      ? styles.pipeDone
      : stage === "exec_stopped" || stage === "error" || hasConflict
      ? styles.pipeRed
      : stage === "executing_actions"
      ? styles.pipeActive
      : (!isWorking && stage !== "paused") || Boolean(pendingTargetUserName)
      ? styles.pipeWarn
      : "";

  if (stage === "approved") {
    return { stepCls, isApproved: true, label: `${approverName}已完成` };
  }

  const label =
    stage === "exec_countdown"
      ? "8 秒内可撤回"
      : stage === "executing_actions"
      ? "AI 执行中"
      : stage === "exec_stopped"
      ? "已紧急停止"
      : pendingTargetUserName
      ? `⏳ 等${pendingTargetUserName}确认`
      : `待${approverName}确认`;
  return { stepCls, isApproved: false, label };
}

export function collaboratorChipMeta(status: string): {
  chipCls: string;
  statusText: string;
} {
  const chipCls =
    status === "confirmed"
      ? styles.collabConfirmed
      : status === "revised"
      ? styles.collabRevised
      : styles.collabPending;
  const statusText =
    status === "confirmed"
      ? "已确认 ✓"
      : status === "revised"
      ? "已提意见 · 待核对"
      : "待确认";
  return { chipCls, statusText };
}

export function deriveComposerCopy({
  stage,
  isWorking,
  rightCollapsed,
  isQaBusy,
  isQaMode,
  canToggleQaMode,
  curVerVersion,
  sendingMsg,
}: {
  stage: string | undefined;
  isWorking: boolean;
  rightCollapsed: boolean;
  isQaBusy: boolean;
  isQaMode: boolean;
  canToggleQaMode: boolean;
  curVerVersion: number | null;
  sendingMsg: boolean;
}): { placeholder: string; sendLabel: string } {
  const placeholder = isWorking
    ? rightCollapsed
      ? "AI 正在生成，如需调整请先点击暂停任务…"
      : "AI 正在生成，如需调整请先点右侧「暂停任务」…"
    : isQaBusy
    ? "AI 正在回答提问，请稍候…"
    : stage === "need_info"
    ? "回答上面的问题，AI 会接着完成初稿…"
    : isQaMode
    ? `围绕第 ${
        curVerVersion ?? 1
      } 版报告向 AI 提问，不会重写报告（Enter 发送，Shift+Enter 换行）…`
    : stage === "paused"
    ? curVerVersion !== null
      ? "补充修改意见后发送，AI 将重新生成新版…"
      : "补充说明后发送，AI 将重新生成…"
    : "写明需要修改或补充的内容，发送后将生成新版报告（Enter 发送，Shift+Enter 换行）…";

  const sendLabel = sendingMsg
    ? "发送中…"
    : isQaBusy
    ? "回答中…"
    : stage === "need_info"
    ? "发送并继续"
    : isQaMode
    ? "提问"
    : stage === "paused"
    ? curVerVersion !== null
      ? "发送并生成新版"
      : "发送并生成"
    : canToggleQaMode
    ? "提交意见并改稿"
    : "发送";

  return { placeholder, sendLabel };
}
