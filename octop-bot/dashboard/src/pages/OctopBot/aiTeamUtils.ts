/**
 * Pure domain/UI utilities for the Intelligent Organization × Octop-Bot Workspace.
 * Preserves 100% parity with the verified ai_team_app.html specification:
 * - 5 converged task statuses (进行中 / 待补充 / 待测试 / 已完成 / 已熔断)
 * - Exact LCS line-level diff for deliverable version comparison
 * - Safe Markdown export (<title>-v<version>.md)
 * - 5-step "develop a new requirement" guided tour using stable data-tour-target anchors
 */

export type ConvergedStatusTone = "blue" | "amber" | "green" | "red";

export interface TaskStatusMeta {
  label: "进行中" | "待补充" | "待测试" | "已完成" | "已熔断";
  tone: ConvergedStatusTone;
}

/** Strict 7-backend-stage -> 5-converged-UI-status mapping. */
export function taskStatusMeta(stage?: string | null): TaskStatusMeta {
  switch (stage) {
    case "need_info":
      return { label: "待补充", tone: "amber" };
    case "awaiting_human":
      return { label: "待测试", tone: "amber" };
    case "approved":
      return { label: "已完成", tone: "green" };
    case "halted":
      return { label: "已熔断", tone: "red" };
    case "planning":
    case "executing":
    case "checking":
    default:
      return { label: "进行中", tone: "blue" };
  }
}

export function humanVersionStatusLabel(status?: string): string {
  switch (status) {
    case "approved":
      return "已完成 ✓";
    case "rejected":
      return "已退回";
    case "superseded":
      return "旧版失效";
    default:
      return "待测试";
  }
}

export function fmtYuan(cents?: number | null): string {
  return "¥" + ((cents || 0) / 100).toFixed(2);
}

export interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
}

/** Exact LCS line diff matching ai_team_app.html computeLineDiffHtml. */
export function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  const a = (oldText || "").split(/\r?\n/);
  const b = (newText || "").split(/\r?\n/);
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    new Array<number>(n + 1).fill(0),
  );
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        a[i] === b[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: "del", text: a[i] });
      i++;
    } else {
      out.push({ kind: "add", text: b[j] });
      j++;
    }
  }
  while (i < m) {
    out.push({ kind: "del", text: a[i++] });
  }
  while (j < n) {
    out.push({ kind: "add", text: b[j++] });
  }
  return out;
}

export function exportDeliverableMd(
  title: string,
  version: number,
  contentMd: string,
): void {
  const safeName =
    (title || "deliverable").replace(/[\\/:*?"<>|]/g, "_") +
    `-v${version}.md`;
  const blob = new Blob([contentMd || ""], {
    type: "text/markdown;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export type TourStepId =
  | "team_roles_ready"
  | "requirement_updated"
  | "task_created"
  | "citation_attached"
  | "deliverable_rejected"
  | "deliverable_approved"
  | "experience_published";

export interface TourStepDef {
  id: TourStepId;
  stepNo: number;
  stageLabel: string;
  title: string;
  goal: string;
  actionHint: string;
  targetAttr: string;
  fallbackTargetAttr?: string;
  navTarget: "tasks" | "myai" | "team" | "exp";
  subViewTarget?: "board" | "detail";
  rightTabTarget?: "doc" | "audit" | "basis";
  assistLabel: string;
}

/**
 * 7-step end-to-end "Intelligent Organization" guided tour.
 * Covers the complete closed loop:
 * Team & Roles -> My AI Requirement -> Board Task & v1 -> Team Dialogue Citation ->
 * Reject & Auto-Revise v2 -> Diff & human_only Approval -> Independent Experience Publish.
 * Runs safely on the signed-in user's own workspace (zero destructive DB wipe).
 */
export const TOUR_STEPS: TourStepDef[] = [
  {
    id: "team_roles_ready",
    stepNo: 1,
    stageLabel: "组织与角色",
    title: "认识团队与 AI 角色库",
    goal: "查看当前协作团队与可自由编排的 AI 角色提示词库（支持 1~N 自定义角色与系统提示词）。",
    actionHint: "点击顶栏「角色与提示词库」查看或编辑角色定义，也可直接一键体验。",
    targetAttr: "roles-btn",
    navTarget: "tasks",
    subViewTarget: "board",
    assistLabel: "打开角色库并进入下一步",
  },
  {
    id: "requirement_updated",
    stepNo: 2,
    stageLabel: "我的 AI",
    title: "提炼可溯源的正式需求约束",
    goal: "在「我的 AI」记录需求背景，并将本人关键发言升格为不可篡改的 Tier-2 项目要求（#M-xxx）。",
    actionHint: "在「我的 AI」项目工作会话中，点击本人消息下方的「✓ 确认为项目要求」。",
    targetAttr: "confirm-req-btn",
    fallbackTargetAttr: "myai-new-thread-btn",
    navTarget: "myai",
    assistLabel: "一键写入并确认新需求约束",
  },
  {
    id: "task_created",
    stepNo: 3,
    stageLabel: "组织看板",
    title: "发起新需求交付任务并产出 v1",
    goal: "在「组织看板」创建「客户 A 会员积分系统需求方案」，观看多角色流水线自动产出交付物 v1。",
    actionHint: "点击右上角「+ 新建任务」，编排角色流水线并提交发起。",
    targetAttr: "new-task-btn",
    navTarget: "tasks",
    subViewTarget: "board",
    assistLabel: "一键发起新需求任务并产出 v1",
  },
  {
    id: "citation_attached",
    stepNo: 4,
    stageLabel: "团队对话",
    title: "团队公开对话只读溯源与引用",
    goal: "在「团队对话」浏览同团队成员公开记录（旁观严格只读），将 #M-xxx 引用为当前任务依据。",
    actionHint: "点击任意团队公开记录下方的「+ 引用到当前任务」，将其挂入任务依据。",
    targetAttr: "cite-to-task-btn",
    navTarget: "team",
    assistLabel: "一键引用团队要求到当前任务",
  },
  {
    id: "deliverable_rejected",
    stepNo: 5,
    stageLabel: "协作修订",
    title: "审阅 v1 并退回触发自动修订 v2",
    goal: "在协作详情右栏审阅交付物 v1 并提出修订意见，AI 自动生成 v2 并提炼 8 字段团队经验候选。",
    actionHint: "点击右栏底部「退回修改」，填写具体意见提交修订。",
    targetAttr: "reject-btn",
    navTarget: "tasks",
    subViewTarget: "detail",
    rightTabTarget: "doc",
    assistLabel: "一键退回 v1 触发自动修订 v2",
  },
  {
    id: "deliverable_approved",
    stepNo: 6,
    stageLabel: "人工验收",
    title: "行级 Diff 对比与 human_only 验收",
    goal: "查看 v1→v2 行级变更对比与哈希指纹，由任务负责人执行 human_only 人工验收锁定。",
    actionHint: "点击「对比 v1 变更」核验后，点击右栏底部「批准验收」。",
    targetAttr: "approve-btn",
    navTarget: "tasks",
    subViewTarget: "detail",
    rightTabTarget: "doc",
    assistLabel: "一键开启对比并完成人工验收",
  },
  {
    id: "experience_published",
    stepNo: 7,
    stageLabel: "经验闭环",
    title: "独立审核发布团队经验，完成组织进化",
    goal: "验收与经验发布解耦：审核发布本次提炼的 8 字段团队经验，后续新任务将自动匹配复用。",
    actionHint: "在右栏「经验与审计」点击待审核经验卡的「审核并发布」。",
    targetAttr: "publish-exp-btn",
    fallbackTargetAttr: "rtab-audit",
    navTarget: "tasks",
    subViewTarget: "detail",
    rightTabTarget: "audit",
    assistLabel: "一键审核发布团队经验完成闭环",
  },
];

/** Heuristic detector for potential project constraints in personal AI messages. */
const CONSTRAINT_HINT_RE =
  /(必须|不得|严禁|禁止|不超过|上限|至少|最多|幂等|验收|约束|要求|只能|不可)/;

export function detectConstraintHint(text: string): boolean {
  const cleaned = (text || "").trim();
  if (cleaned.length < 6) return false;
  return CONSTRAINT_HINT_RE.test(cleaned);
}

export const DEFAULT_ROLES = [
  { agent_id: "ai-planner", name: "规划 AI", role_slot: "planner", order: 1 },
  { agent_id: "ai-executor", name: "执行 AI", role_slot: "executor", order: 2 },
  { agent_id: "ai-checker", name: "检查 AI", role_slot: "checker", order: 3 },
];

export const TOUR_STORAGE_KEYS = {
  active: "ai_team_tour_active_v3",
  step: "ai_team_tour_step_v3",
  minimized: "ai_team_tour_min_v3",
  seen: "ai_team_tour_seen_v3",
  completed: "ai_team_tour_completed_v3",
} as const;

export const RIGHT_PANEL_STORAGE_KEYS = {
  collapsed: "ai_team_right_collapsed",
  width: "ai_team_right_width",
} as const;
