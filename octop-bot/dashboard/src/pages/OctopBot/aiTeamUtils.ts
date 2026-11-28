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

function extractTableHeaderPair(lines: string[]): [string, string] | null {
  for (let idx = 0; idx < lines.length - 1; idx++) {
    const cur = lines[idx].trim();
    const nxt = lines[idx + 1].trim();
    if (
      cur.startsWith("|") &&
      nxt.startsWith("|") &&
      /^\|[\s:|-]+\|/.test(nxt) &&
      nxt.includes("-")
    ) {
      return [lines[idx], lines[idx + 1]];
    }
  }
  return null;
}

function isPureTableRows(lines: string[]): boolean {
  const nonEmpty = lines.filter((ln) => ln.trim().length > 0);
  return (
    nonEmpty.length > 0 && nonEmpty.every((ln) => ln.trim().startsWith("|"))
  );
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
  const diffRows = computeLineDiff(oldMd, newMd);
  const groups: { kind: "same" | "add" | "del"; lines: string[] }[] = [];
  for (const row of diffRows) {
    const last = groups[groups.length - 1];
    if (last && last.kind === row.kind) {
      last.lines.push(row.text);
    } else {
      groups.push({ kind: row.kind, lines: [row.text] });
    }
  }

  let addLines = 0;
  let delLines = 0;
  let addBlocks = 0;
  let delBlocks = 0;
  let modBlocks = 0;
  let prevNonEmptyKind: "same" | "add" | "del" | null = null;
  let activeTableHeader: [string, string] | null = null;
  const segments: MarkdownDiffSegment[] = [];

  for (const g of groups) {
    const foundHeader = extractTableHeaderPair(g.lines);
    if (foundHeader) {
      activeTableHeader = foundHeader;
    } else if (
      g.lines.some((ln) => ln.trim().length > 0 && !ln.trim().startsWith("|"))
    ) {
      activeTableHeader = null;
    }

    const nonEmptyCount = g.lines.filter((ln) => ln.trim().length > 0).length;
    if (nonEmptyCount === 0) continue;

    const needsTableHeader =
      Boolean(activeTableHeader) &&
      isPureTableRows(g.lines) &&
      !extractTableHeaderPair(g.lines);
    const blockText =
      needsTableHeader && activeTableHeader
        ? `${activeTableHeader[0]}\n${activeTableHeader[1]}\n${g.lines.join(
            "\n",
          )}`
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
          markdown: g.lines.join("\n"),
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
