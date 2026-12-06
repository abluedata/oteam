/**
 * Pure domain & UI utilities for the 3-Space Intelligent Organization Workspace:
 * - Plain-language status labels (zero machine jargon)
 * - Structured Markdown-rendered visual diff blocks with "only changes" mode
 * - Safe Markdown export (<title>-第<version>版.md)
 * - Starter examples & human avatar styling helpers
 */

import type {
  AiTeamHumanRequest,
  AiTeamTaskSummary,
} from "../../api/modules/octopBot";
import { saveBlobAsFile } from "../../utils/saveBlobAsFile";

export type ConvergedStatusTone = "brand" | "amber" | "green" | "red";

export interface TaskStatusMeta {
  label: string;
  tone: ConvergedStatusTone;
}

export function taskStatusMeta(
  stage?: string | null,
  task?: AiTeamTaskSummary | null,
): TaskStatusMeta {
  if (task?.conflict) {
    return { label: "待处理", tone: "red" };
  }
  switch (stage) {
    case "error":
    case "exec_stopped":
      return { label: "待处理", tone: "red" };
    case "need_info":
    case "paused":
    case "exec_countdown":
    case "awaiting_human":
      return { label: "待处理", tone: "amber" };
    case "approved":
      return { label: "已完成", tone: "green" };
    case "planning":
    case "executing":
    case "checking":
    case "executing_actions":
    default:
      return { label: "进行中", tone: "brand" };
  }
}

export function humanVersionStatusLabel(status?: string): string {
  switch (status) {
    case "approved":
      return "已完成";
    case "rejected":
      return "已按意见修改";
    case "superseded":
      return "历史版本";
    default:
      return "最新草稿";
  }
}

export interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
  oldIdx?: number;
  newIdx?: number;
}

/** Exact LCS line diff between two Markdown versions. */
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
      out.push({ kind: "same", text: a[i], oldIdx: i, newIdx: j });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: "del", text: a[i], oldIdx: i });
      i++;
    } else {
      out.push({ kind: "add", text: b[j], newIdx: j });
      j++;
    }
  }
  while (i < m) {
    out.push({ kind: "del", text: a[i], oldIdx: i });
    i++;
  }
  while (j < n) {
    out.push({ kind: "add", text: b[j], newIdx: j });
    j++;
  }
  return out;
}

export interface MarkdownDiffSegment {
  kind: "same" | "add" | "del" | "collapsed";
  badge?: "新增" | "改为" | "原内容";
  markdown: string;
  collapsedCount?: number;
}

export interface MarkdownDiffSummary {
  segments: MarkdownDiffSegment[];
  addLines: number;
  delLines: number;
  addBlocks: number;
  delBlocks: number;
  modBlocks: number;
}

interface TableLineMeta {
  tableKey: string;
  header: [string, string];
  isHeaderPart: boolean;
}

function splitTableCells(line: string): string[] {
  const trimmed = line.trim();
  const body = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  return body.split("|").map((c) => c.trim());
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.includes("|") || !trimmed.includes("-"))
    return false;
  if (!/^[\s|:-]+$/.test(trimmed)) return false;
  const cells = splitTableCells(trimmed);
  return cells.length >= 2 && cells.every((cell) => /^:?-{1,}:?$/.test(cell));
}

function looksLikeTableRow(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.includes("|")) return false;
  if (/^(#{1,6}\s|>\s?|```|~~~)/.test(trimmed)) return false;
  return splitTableCells(trimmed).length >= 2;
}

function mapTableLines(lines: string[]): Array<TableLineMeta | null> {
  const meta: Array<TableLineMeta | null> = new Array(lines.length).fill(null);
  let inFence = false;
  let i = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (/^(```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      i++;
      continue;
    }
    if (
      !inFence &&
      i + 1 < lines.length &&
      looksLikeTableRow(lines[i]) &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const header: [string, string] = [lines[i], lines[i + 1]];
      const tableKey = `${i}:${header[0]}\n${header[1]}`;
      meta[i] = { tableKey, header, isHeaderPart: true };
      meta[i + 1] = { tableKey, header, isHeaderPart: true };
      let j = i + 2;
      while (
        j < lines.length &&
        lines[j].trim().length > 0 &&
        !/^(```|~~~)/.test(lines[j].trim()) &&
        looksLikeTableRow(lines[j])
      ) {
        meta[j] = { tableKey, header, isHeaderPart: false };
        j++;
      }
      i = j;
      continue;
    }
    i++;
  }
  return meta;
}

/**
 * Groups line-level diff into Markdown-renderable blocks so reviewers read
 * formatted headings, lists, bold text, and tables instead of raw +/- symbols.
 */
export function buildMarkdownDiffSummary(
  oldMd: string,
  newMd: string,
  onlyChanges = false,
): MarkdownDiffSummary {
  const oldLines = (oldMd || "").split(/\r?\n/);
  const newLines = (newMd || "").split(/\r?\n/);
  const oldTableMeta = mapTableLines(oldLines);
  const newTableMeta = mapTableLines(newLines);
  const diffRows = computeLineDiff(oldMd, newMd);

  interface DiffGroup {
    kind: "same" | "add" | "del";
    lines: string[];
    tableKey: string | null;
    tableHeader: [string, string] | null;
    allHeaderParts: boolean;
  }

  const groups: DiffGroup[] = [];
  for (const row of diffRows) {
    const lineMeta =
      row.kind === "del"
        ? row.oldIdx !== undefined
          ? oldTableMeta[row.oldIdx]
          : null
        : row.newIdx !== undefined
        ? newTableMeta[row.newIdx]
        : null;
    const tKey = lineMeta?.tableKey ?? null;
    const isHdr = Boolean(lineMeta?.isHeaderPart);
    const last = groups[groups.length - 1];
    if (last && last.kind === row.kind && last.tableKey === tKey) {
      last.lines.push(row.text);
      if (!isHdr) last.allHeaderParts = false;
    } else {
      groups.push({
        kind: row.kind,
        lines: [row.text],
        tableKey: tKey,
        tableHeader: lineMeta?.header ?? null,
        allHeaderParts: isHdr,
      });
    }
  }

  let addLines = 0;
  let delLines = 0;
  let addBlocks = 0;
  let delBlocks = 0;
  let modBlocks = 0;
  let prevNonEmptyKind: "same" | "add" | "del" | null = null;
  const segments: MarkdownDiffSegment[] = [];

  for (const g of groups) {
    const nonEmptyCount = g.lines.filter((ln) => ln.trim().length > 0).length;
    if (nonEmptyCount === 0) continue;

    const alreadyStartsWithHeader =
      g.lines.length >= 2 &&
      looksLikeTableRow(g.lines[0]) &&
      isTableSeparatorLine(g.lines[1]);
    const needsTableHeader =
      Boolean(g.tableHeader) && !g.allHeaderParts && !alreadyStartsWithHeader;
    const blockText =
      needsTableHeader && g.tableHeader
        ? `${g.tableHeader[0]}\n${g.tableHeader[1]}\n${g.lines
            .filter((ln) => !isTableSeparatorLine(ln))
            .join("\n")}`
        : g.lines.join("\n");

    if (g.kind === "same") {
      if (onlyChanges) {
        const headings = g.lines.filter((ln) => /^#{1,3}\s+/.test(ln.trim()));
        if (headings.length > 0) {
          segments.push({
            kind: "same",
            markdown: headings.join("\n"),
          });
        }
        const hiddenCount = nonEmptyCount - headings.length;
        if (hiddenCount > 0) {
          segments.push({
            kind: "collapsed",
            markdown: "",
            collapsedCount: hiddenCount,
          });
        }
      } else {
        segments.push({
          kind: "same",
          markdown: blockText,
        });
      }
      prevNonEmptyKind = "same";
    } else if (g.kind === "add") {
      addLines += nonEmptyCount;
      const isReplacement = prevNonEmptyKind === "del";
      if (isReplacement) {
        modBlocks += 1;
        delBlocks = Math.max(0, delBlocks - 1);
      } else {
        addBlocks += 1;
      }
      segments.push({
        kind: "add",
        badge: isReplacement ? "改为" : "新增",
        markdown: blockText,
      });
      prevNonEmptyKind = "add";
    } else {
      delLines += nonEmptyCount;
      delBlocks += 1;
      segments.push({
        kind: "del",
        badge: "原内容",
        markdown: blockText,
      });
      prevNonEmptyKind = "del";
    }
  }

  return { segments, addLines, delLines, addBlocks, delBlocks, modBlocks };
}

export function exportDeliverableMd(
  title: string,
  version: number,
  contentMd: string,
): void {
  const safeName =
    (title || "成果方案").replace(/[\\/:*?"<>|]/g, "_") + `-第${version}版.md`;
  const blob = new Blob([contentMd || ""], {
    type: "text/markdown;charset=utf-8",
  });
  void saveBlobAsFile(blob, safeName);
}

export interface PendingTaskPartition {
  myPendingReqs: AiTeamHumanRequest[];
  myCollabTasks: AiTeamTaskSummary[];
  myOwnerWaitingTasks: AiTeamTaskSummary[];
  totalPendingCount: number;
}

/**
 * Single source of truth for partitioning items awaiting the current user's
 * action (shared by sidebar badge ``myPendingCount`` and ``TaskBoardView``).
 */
export function partitionUserPendingItems({
  tasks,
  humanRequests,
  pendingCollaborations = [],
  userId,
}: {
  tasks: AiTeamTaskSummary[];
  humanRequests: AiTeamHumanRequest[];
  pendingCollaborations?: AiTeamTaskSummary[];
  userId: number;
}): PendingTaskPartition {
  const archivedTaskIds = new Set(
    tasks.filter((t) => Boolean(t.archived_at)).map((t) => t.group_id),
  );
  const myPendingReqs = humanRequests.filter(
    (r) =>
      r.status === "pending" &&
      r.target_user_id === userId &&
      !archivedTaskIds.has(r.group_id),
  );
  const seenGroupIds = new Set(myPendingReqs.map((r) => r.group_id));

  const derivedCollabs =
    pendingCollaborations.length > 0
      ? pendingCollaborations.filter((t) => !t.archived_at)
      : tasks.filter(
          (t) =>
            !t.archived_at &&
            t.pipeline_stage === "awaiting_human" &&
            (t.collaborators ?? []).some(
              (c) => c.user_id === userId && c.status !== "confirmed",
            ),
        );
  const myCollabTasks = derivedCollabs.filter(
    (t) => !seenGroupIds.has(t.group_id),
  );
  myCollabTasks.forEach((t) => seenGroupIds.add(t.group_id));

  const myOwnerWaitingTasks = tasks.filter((t) => {
    if (t.archived_at || seenGroupIds.has(t.group_id)) return false;
    const approverId = t.approver_user_id ?? t.owner_user_id;
    const creatorId = t.creator_user_id ?? t.owner_user_id;
    if (t.pipeline_stage === "paused") {
      return approverId === userId || creatorId === userId;
    }
    if (approverId !== userId) return false;
    if (
      t.pipeline_stage === "need_info" ||
      t.pipeline_stage === "error" ||
      t.pipeline_stage === "exec_stopped" ||
      t.pipeline_stage === "exec_countdown" ||
      Boolean(t.conflict)
    ) {
      return true;
    }
    if (t.pipeline_stage === "awaiting_human") {
      const hasUnconfirmed = (t.collaborators ?? []).some(
        (c) => c.status !== "confirmed",
      );
      const hasPendingReqs = humanRequests.some(
        (r) => r.group_id === t.group_id && r.status === "pending",
      );
      return !hasUnconfirmed && !hasPendingReqs;
    }
    return false;
  });

  return {
    myPendingReqs,
    myCollabTasks,
    myOwnerWaitingTasks,
    totalPendingCount:
      myPendingReqs.length + myCollabTasks.length + myOwnerWaitingTasks.length,
  };
}

export const AI_TEAM_ACTIVE_TEAM_EVENT = "ai-team:active-team-change";

export function activeTeamStorageKey(userId: number | null): string {
  return `ai_team_active_team_${userId ?? "anon"}`;
}

export function readStoredActiveTeamId(userId: number | null): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(activeTeamStorageKey(userId));
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function writeStoredActiveTeamId(
  userId: number | null,
  teamId: string | null,
): void {
  if (typeof window === "undefined") return;
  const key = activeTeamStorageKey(userId);
  try {
    if (teamId) {
      window.localStorage.setItem(key, teamId);
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    // ignore storage quota failure
  }
  try {
    window.dispatchEvent(
      new CustomEvent(AI_TEAM_ACTIVE_TEAM_EVENT, { detail: { key, teamId } }),
    );
  } catch {
    // ignore event dispatch failure
  }
}

export function resolvePreferredTeamId(
  userId: number | null,
  teams: ReadonlyArray<{ team_id: string }>,
  serverActiveTeamId?: string | null,
): string | null {
  const stored = readStoredActiveTeamId(userId);
  if (stored && teams.some((t) => t.team_id === stored)) {
    return stored;
  }
  if (
    serverActiveTeamId &&
    (teams.length === 0 || teams.some((t) => t.team_id === serverActiveTeamId))
  ) {
    return serverActiveTeamId;
  }
  return teams[0]?.team_id ?? null;
}

export function subscribeActiveTeamId(
  userId: number | null,
  onChange: (teamId: string | null) => void,
): () => void {
  if (typeof window === "undefined") return () => undefined;
  const targetKey = activeTeamStorageKey(userId);
  const onCustom = (e: Event) => {
    const detail = (e as CustomEvent<{ key?: string; teamId?: string | null }>)
      .detail;
    if (!detail || detail.key === targetKey) {
      onChange(detail?.teamId ?? readStoredActiveTeamId(userId));
    }
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === targetKey) {
      onChange(readStoredActiveTeamId(userId));
    }
  };
  window.addEventListener(AI_TEAM_ACTIVE_TEAM_EVENT, onCustom);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(AI_TEAM_ACTIVE_TEAM_EVENT, onCustom);
    window.removeEventListener("storage", onStorage);
  };
}

export function extractTaskTitle(
  promptText: string,
  attachName?: string,
): string {
  const clean = (promptText || "").trim();
  if (!clean && attachName) {
    return attachName.replace(/\.[^.]+$/, "").slice(0, 24) || "未命名任务";
  }
  const firstLine = clean
    .split(/\r?\n/)[0]
    .replace(/^(帮我|请帮我|给|为|设计|写一个|写一份|整理)/, "")
    .trim();
  const clause = firstLine.split(/[，。！？；,.;!?]/)[0].trim();
  return (clause.length >= 4 ? clause : clean).slice(0, 24) || "未命名任务";
}

export function distillExperienceSentence(comment: string): string {
  const clean = (comment || "").trim().replace(/[。！!]+$/, "");
  if (!clean) {
    return "涉及核心流程的功能方案，必须补齐可验证的验收条件与异常退回处理。";
  }
  if (/验收|边界|异常|对账/.test(clean)) {
    return `输出方案或接口说明时，${clean.replace(/^(请|麻烦|需要)/, "")}。`;
  }
  if (/必须|需要|补充/.test(clean)) {
    return `团队同类任务中，${clean.replace(/^(请|麻烦)/, "")}。`;
  }
  return `后续同类方案需满足：${clean}。`;
}

const AVATAR_PALETTE = [
  "#2c5282",
  "#9c4221",
  "#276749",
  "#6b46c1",
  "#b83280",
  "#0f766e",
];

export function avatarColorForUser(
  userId?: number | null,
  name?: string,
): string {
  const str = String(name || "");
  if (str.includes("小李")) return "#2c5282";
  if (str.includes("小张")) return "#9c4221";
  if (str.includes("陈敏")) return "#276749";
  const idx = Math.abs(Number(userId || 0)) % AVATAR_PALETTE.length;
  return AVATAR_PALETTE[idx];
}

export function initialForName(name?: string | null): string {
  const clean = (name || "").trim();
  if (!clean) return "成";
  if (clean.startsWith("小") && clean.length >= 2) return clean.slice(1, 2);
  return clean.slice(0, 1).toUpperCase();
}

export const STARTER_EXAMPLES = [
  {
    id: "ex_promo",
    tag: "自动邀请同事确认",
    toneColor: "var(--accent-blue)",
    title: "客户 A 积分活动运营方案",
    desc: "AI 起草初稿同时，识别到并发防刷问题会自动发给后端同事确认。",
    prompt:
      "帮我设计客户 A 周年庆积分抽奖与翻倍活动方案，需要涵盖活动参与门槛、奖池发放规则和并发防刷要求。",
  },
  {
    id: "ex_vague",
    tag: "信息不足主动追问",
    toneColor: "var(--accent-amber)",
    title: "写一个新功能需求",
    desc: "只有一句话时，规划 AI 先问清关键方向再出初稿。",
    prompt: "写一个新功能需求",
  },
  {
    id: "ex_notify",
    tag: "自动按团队要求执行",
    toneColor: "var(--accent-purple)",
    title: "会员等级升级通知方案",
    desc: "自动参考大家定下的团队要求与经验，写进对应章节。",
    prompt:
      "设计会员积分达到门槛自动升级并发送通知的方案，需明确触发时机、消息通道与异常补偿逻辑。",
  },
] as const;

export const DEFAULT_ROLES = [
  { agent_id: "ai-planner", name: "规划 AI", role_slot: "planner", order: 1 },
  { agent_id: "ai-executor", name: "执行 AI", role_slot: "executor", order: 2 },
  { agent_id: "ai-checker", name: "检查 AI", role_slot: "checker", order: 3 },
];

export const RIGHT_PANEL_STORAGE_KEYS = {
  collapsed: "ai_team_right_collapsed",
  width: "ai_team_right_width",
} as const;

export type TourStepId =
  | "define_rule"
  | "create_task"
  | "revise_diff"
  | "confirm_approve"
  | "team_rules";

export interface TourStepDef {
  id: TourStepId;
  stepNo: number;
  actLabel: string;
  title: string;
  why: string;
  todo: string;
  expect: string;
  targetNav: "chat" | "tasks" | "exp";
  requiresDetail?: boolean;
  targetAttr: string;
  fallbackTargets?: readonly string[];
  focusBtnLabel: string;
}

export const TOUR_STEPS: readonly TourStepDef[] = [
  {
    id: "define_rule",
    stepNo: 1,
    actLabel: "交代清楚",
    title: "定下团队要求",
    why: "常用要求写一次，后续任务可以参考。",
    todo: "在「对话」里和 AI 聊清楚，再点消息旁的「流转到团队 → 记为团队要求」。",
    expect: "这条要求会出现在「团队要求」里。",
    targetNav: "chat",
    targetAttr: "nav-chat",
    fallbackTargets: ["chat-promote-btn", "chat-composer"],
    focusBtnLabel: "去对话",
  },
  {
    id: "create_task",
    stepNo: 2,
    actLabel: "交代清楚",
    title: "把任务交给 AI 团队",
    why: "说清要做什么，AI 团队就能分工起草。",
    todo: "点「新建任务」，写清目标，再点「交给 AI 团队」。",
    expect: "进入任务详情。AI 有疑问会先追问，初稿出来后可以请同事核对。",
    targetNav: "tasks",
    targetAttr: "new-task-btn",
    fallbackTargets: ["board-new-task-btn", "nav-tasks"],
    focusBtnLabel: "找到新建任务",
  },
  {
    id: "revise_diff",
    stepNo: 3,
    actLabel: "一起把关",
    title: "提意见，看看改了什么",
    why: "核对新版有没有改到你关心的地方。",
    todo: "点「提修改意见」，写清要改什么。新版出来后点「对比改动」。",
    expect: "可以对照新旧两版，查看改了哪里。",
    targetNav: "tasks",
    requiresDetail: true,
    targetAttr: "revise-btn",
    fallbackTargets: ["diff-toggle"],
    focusBtnLabel: "找到修改与对比",
  },
  {
    id: "confirm_approve",
    stepNo: 4,
    actLabel: "一起把关",
    title: "同事核对，负责人确认",
    why: "先核对方案，再决定是否执行。",
    todo: "同事点「我负责的部分没问题」。负责人点「确认并交给 AI 执行」，核对操作清单后再确认。",
    expect: "确认后有 8 秒可点「撤销审批」。",
    targetNav: "tasks",
    requiresDetail: true,
    targetAttr: "approve-or-confirm-btn",
    fallbackTargets: ["cancel-exec-btn", "resume-task-btn"],
    focusBtnLabel: "找到确认按钮",
  },
  {
    id: "team_rules",
    stepNo: 5,
    actLabel: "越做越好",
    title: "把好做法留给团队",
    why: "下次做类似任务，可以参考这次的做法。",
    todo: "把可复用的做法写下来，到「团队要求」点「新增要求」。",
    expect: "保存后的要求会出现在列表里。",
    targetNav: "exp",
    targetAttr: "create-rule-btn",
    fallbackTargets: ["nav-exp"],
    focusBtnLabel: "去团队要求",
  },
] as const;

export function tourStorageKey(userId: number | null): string {
  return `ai_team_guided_tour_v2_${userId ?? "anon"}`;
}

export interface AiTeamTourSnapshot {
  active: boolean;
  minimized: boolean;
  stepIdx: number;
  completed: string[];
}

export const AI_TEAM_TOUR_CHANGE_EVENT = "ai-team-tour:change";

export function filterTourSteps({
  canChat = true,
  canTeamTasks = true,
  canTeamExp = true,
}: {
  canChat?: boolean;
  canTeamTasks?: boolean;
  canTeamExp?: boolean;
}): TourStepDef[] {
  return TOUR_STEPS.filter((st) =>
    st.targetNav === "chat"
      ? canChat
      : st.targetNav === "exp"
      ? canTeamExp
      : canTeamTasks,
  );
}

export function readTourState(userId: number | null): AiTeamTourSnapshot {
  const fallback: AiTeamTourSnapshot = {
    active: false,
    minimized: false,
    stepIdx: 0,
    completed: [],
  };
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(tourStorageKey(userId));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<AiTeamTourSnapshot>;
    const completed = Array.isArray(parsed.completed)
      ? parsed.completed.filter((id): id is string => typeof id === "string")
      : [];
    const stepIdx =
      typeof parsed.stepIdx === "number" &&
      parsed.stepIdx >= 0 &&
      parsed.stepIdx < TOUR_STEPS.length
        ? parsed.stepIdx
        : 0;
    return {
      active: Boolean(parsed.active),
      minimized: Boolean(parsed.minimized),
      stepIdx,
      completed,
    };
  } catch {
    return fallback;
  }
}

export function writeTourState(
  userId: number | null,
  next: AiTeamTourSnapshot,
): AiTeamTourSnapshot {
  if (typeof window === "undefined") return next;
  try {
    window.localStorage.setItem(tourStorageKey(userId), JSON.stringify(next));
  } catch {
    // ignore storage quota failure
  }
  try {
    window.dispatchEvent(
      new CustomEvent(AI_TEAM_TOUR_CHANGE_EVENT, {
        detail: { key: tourStorageKey(userId), state: next },
      }),
    );
  } catch {
    // ignore event dispatch failure
  }
  return next;
}

export function patchTourState(
  userId: number | null,
  updater:
    | Partial<AiTeamTourSnapshot>
    | ((prev: AiTeamTourSnapshot) => AiTeamTourSnapshot),
): AiTeamTourSnapshot {
  const prev = readTourState(userId);
  const next =
    typeof updater === "function" ? updater(prev) : { ...prev, ...updater };
  return writeTourState(userId, next);
}

export function markTourStepDoneInStore(
  userId: number | null,
  stepId: TourStepId,
  opts?: { advanceToStepId?: TourStepId; steps?: readonly TourStepDef[] },
): AiTeamTourSnapshot {
  return patchTourState(userId, (prev) => {
    const completed = prev.completed.includes(stepId)
      ? prev.completed
      : [...prev.completed, stepId];
    let stepIdx = prev.stepIdx;
    if (opts?.advanceToStepId && prev.active) {
      const list = opts.steps ?? TOUR_STEPS;
      const curStep =
        list[Math.min(prev.stepIdx, Math.max(0, list.length - 1))];
      if (curStep?.id === stepId) {
        const nextIdx = list.findIndex((s) => s.id === opts.advanceToStepId);
        if (nextIdx >= 0) stepIdx = nextIdx;
      }
    }
    return { ...prev, completed, stepIdx };
  });
}

export function subscribeTourState(
  userId: number | null,
  onChange: (next: AiTeamTourSnapshot) => void,
): () => void {
  if (typeof window === "undefined") return () => undefined;
  const targetKey = tourStorageKey(userId);
  const onCustom = (e: Event) => {
    const detail = (
      e as CustomEvent<{ key?: string; state?: AiTeamTourSnapshot }>
    ).detail;
    if (!detail || detail.key === targetKey) {
      onChange(detail?.state ?? readTourState(userId));
    }
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === targetKey) {
      onChange(readTourState(userId));
    }
  };
  window.addEventListener(AI_TEAM_TOUR_CHANGE_EVENT, onCustom);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(AI_TEAM_TOUR_CHANGE_EVENT, onCustom);
    window.removeEventListener("storage", onStorage);
  };
}

export function clearTourSpotlights(): void {
  if (typeof document === "undefined") return;
  document
    .querySelectorAll(".ai-team-tour-spotlight")
    .forEach((el) => el.classList.remove("ai-team-tour-spotlight"));
}

function isTourElementVisible(el: HTMLElement): boolean {
  if (el.closest('[aria-hidden="true"]')) return false;
  if (
    typeof window !== "undefined" &&
    typeof window.getComputedStyle === "function"
  ) {
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}

export function findTourTargetElement(
  targetAttrs: string[],
  preferLastAttrs: readonly string[] = ["chat-promote-btn"],
): HTMLElement | null {
  if (typeof document === "undefined") return null;
  for (const attr of targetAttrs) {
    const matches = Array.from(
      document.querySelectorAll<HTMLElement>(`[data-tour-target="${attr}"]`),
    ).filter(isTourElementVisible);
    if (matches.length > 0) {
      return preferLastAttrs.includes(attr)
        ? matches[matches.length - 1]
        : matches[0];
    }
  }
  return null;
}

export function highlightTourTargets(
  targetAttrs: string[],
  opts?: {
    focusTarget?: boolean;
    timerRef?: { current: number | null };
    onLocated?: (el: HTMLElement) => void;
  },
): void {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  if (opts?.timerRef && opts.timerRef.current !== null) {
    window.clearTimeout(opts.timerRef.current);
    opts.timerRef.current = null;
  }
  clearTourSpotlights();
  let attempt = 0;
  const tryLocate = () => {
    const el = findTourTargetElement(targetAttrs);
    if (el) {
      el.classList.add("ai-team-tour-spotlight");
      if (typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      if (opts?.focusTarget) {
        const focusEl =
          el.matches("button, textarea, input, a") ||
          (el.getAttribute("tabindex") !== null &&
            el.getAttribute("tabindex") !== "-1")
            ? el
            : el.querySelector<HTMLElement>("textarea, input, button, a");
        if (focusEl && typeof focusEl.focus === "function") {
          focusEl.focus({ preventScroll: true });
        }
      }
      opts?.onLocated?.(el);
      return;
    }
    attempt += 1;
    if (attempt < 6) {
      const id = window.setTimeout(tryLocate, 160);
      if (opts?.timerRef) opts.timerRef.current = id;
    }
  };
  const id = window.setTimeout(tryLocate, 80);
  if (opts?.timerRef) opts.timerRef.current = id;
}
