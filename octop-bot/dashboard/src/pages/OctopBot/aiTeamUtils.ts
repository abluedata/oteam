/**
 * Pure domain & UI utilities for the 3-Space Intelligent Organization Workspace:
 * - Plain-language status labels (zero machine jargon)
 * - Structured Markdown-rendered visual diff blocks with "only changes" mode
 * - Safe Markdown export (<title>-第<version>版.md)
 * - Starter examples & human avatar styling helpers
 */

import type { AiTeamTaskSummary } from "../../api/modules/octopBot";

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
    return { label: "意见不一致", tone: "red" };
  }
  switch (stage) {
    case "need_info":
      return { label: "待补充", tone: "amber" };
    case "exec_countdown": {
      const sec = task?.execution?.countdown_left;
      return {
        label:
          typeof sec === "number" && sec > 0
            ? `${sec} 秒后执行`
            : "倒计时可撤回",
        tone: "amber",
      };
    }
    case "executing_actions":
      return { label: "AI 执行中", tone: "brand" };
    case "exec_stopped":
      return { label: "已紧急停止", tone: "red" };
    case "approved":
      return { label: "已完成", tone: "green" };
    case "error":
      return { label: "AI 出错", tone: "red" };
    case "awaiting_human": {
      const collabs = task?.collaborators ?? [];
      const unconfirmed = collabs.filter((c) => c.status !== "confirmed");
      if (unconfirmed.length > 0) {
        return {
          label: `已确认 ${collabs.length - unconfirmed.length}/${
            collabs.length
          }`,
          tone: "amber",
        };
      }
      const approverName = task?.approver_name || task?.owner_name || "负责人";
      return { label: `待${approverName}确认`, tone: "amber" };
    }
    case "planning":
    case "executing":
    case "checking":
    default:
      return { label: "AI 在写", tone: "brand" };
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
  if (!trimmed || !trimmed.includes("|") || !trimmed.includes("-")) return false;
  if (!/^[\s|:-]+$/.test(trimmed)) return false;
  const cells = splitTableCells(trimmed);
  return (
    cells.length >= 2 &&
    cells.every((cell) => /^:?-{1,}:?$/.test(cell))
  );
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
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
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
  targetNav: "myai" | "tasks" | "exp";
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
    todo: "在「我的 AI」聊清楚，再点消息下方的「记为团队要求」。",
    expect: "这条要求会出现在「团队要求」里。",
    targetNav: "myai",
    targetAttr: "myai-promote-btn",
    fallbackTargets: ["myai-composer", "myai-new-thread-btn", "myai-area"],
    focusBtnLabel: "去我的 AI",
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
    focusBtnLabel: "去团队要求",
  },
] as const;

export function tourStorageKey(userId: number | null): string {
  return `ai_team_guided_tour_v2_${userId ?? "anon"}`;
}
