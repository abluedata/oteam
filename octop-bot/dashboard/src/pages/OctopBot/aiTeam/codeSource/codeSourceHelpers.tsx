import { Folder, GitBranch, Server } from "lucide-react";
import type {
  AiTeamCodeSource,
  AiTeamCodeSourceCapabilities,
  AiTeamCodeSourceProbeResult,
  AiTeamCodeSourceType,
} from "../../../../api/modules/octopBot";

export interface CodeSourceSelection {
  source_id: string;
  branch: string;
  subdirectory: string;
}

export const DEFAULT_CODE_SOURCE_CAPABILITIES: AiTeamCodeSourceCapabilities = {
  is_admin: false,
  in_container: false,
  git_available: true,
  can_browse_server_dir: false,
};

const CODE_INTENT_RE =
  /修复|修\s*bug|开发|实现|重构|接口|组件|前端|后端|代码|仓库|分支|单元测试|报错|排查|脚本|提测|合并请求|\bbug\b|\bfix\b|\bapi\b|\bpr\b/i;

export function looksLikeCodeTask(text: string): boolean {
  const clean = text.trim();
  return clean.length >= 4 && CODE_INTENT_RE.test(clean);
}

export function sourceTypeLabel(
  type: AiTeamCodeSourceType,
  t: (k: string, d: string) => string,
): string {
  if (type === "local_dir") return t("aiTeamCode.typeLocal", "当前电脑目录");
  if (type === "server_dir") {
    return t("aiTeamCode.typeServer", "Oteam 服务器目录");
  }
  return t("aiTeamCode.typeGit", "Git 仓库");
}

export function safeLocationDisplay(
  type: AiTeamCodeSourceType,
  rawDisplay: string,
  isAdmin: boolean,
): string {
  if (type === "server_dir" && !isAdmin) {
    return "Oteam 服务器目录";
  }
  return rawDisplay;
}

export function SourceIcon({
  type,
  size = 14,
}: {
  type: AiTeamCodeSourceType;
  size?: number;
}) {
  if (type === "local_dir") return <Folder size={size} />;
  if (type === "server_dir") return <Server size={size} />;
  return <GitBranch size={size} />;
}

export function buildFailedProbeResult(
  targetType: AiTeamCodeSourceType,
  err: unknown,
): AiTeamCodeSourceProbeResult {
  return {
    ok: false,
    source_type: targetType,
    is_git_repo: targetType === "git",
    suggested_name: "",
    default_branch: "",
    branches: [],
    head_commit: "",
    dirty_files: 0,
    top_entries: [],
    message: err instanceof Error ? err.message : "检测失败，请检查地址和权限",
  };
}

export function formatProbeBranchOptions(
  probeResult: AiTeamCodeSourceProbeResult | null,
): Array<{ value: string; label: string }> {
  return (probeResult?.branches ?? []).map((b) => ({
    value: b,
    label: b === probeResult?.default_branch ? `${b}（默认）` : b,
  }));
}

export function filterCodeSources(
  items: AiTeamCodeSource[],
  search: string,
  isAdmin: boolean,
): {
  filteredItems: AiTeamCodeSource[];
  recentItems: AiTeamCodeSource[];
  otherItems: AiTeamCodeSource[];
} {
  const q = search.trim().toLowerCase();
  const filteredItems = !q
    ? items
    : items.filter((s) => {
        const displayLoc = safeLocationDisplay(
          s.source_type,
          s.location_display,
          isAdmin,
        );
        return (
          s.name.toLowerCase().includes(q) ||
          displayLoc.toLowerCase().includes(q) ||
          s.default_branch.toLowerCase().includes(q)
        );
      });

  const recentItems = filteredItems
    .filter((s) => s.last_used_at > 0)
    .slice(0, 3);
  const recentIds = new Set(recentItems.map((s) => s.source_id));
  const otherItems = filteredItems.filter((s) => !recentIds.has(s.source_id));

  return { filteredItems, recentItems, otherItems };
}

export function buildCodeSourceTooltipText(params: {
  isBound: boolean;
  displayName: string;
  displayLocation: string;
  displayBranch: string;
  displaySub: string;
  syncMessage?: string | null;
}): string {
  if (!params.isBound) {
    return "关联代码项目后，AI 可读取仓库结构与目标分支（只读分析）";
  }
  return [
    `代码项目：${params.displayName}`,
    params.displayLocation,
    params.displayBranch ? `分支：${params.displayBranch}` : "",
    params.displaySub ? `分析范围：${params.displaySub}` : "",
    params.syncMessage || "",
  ]
    .filter(Boolean)
    .join("；");
}

export function upsertSavedCodeSource(
  prev: AiTeamCodeSource[],
  saved: AiTeamCodeSource,
): AiTeamCodeSource[] {
  const exists = prev.some((item) => item.source_id === saved.source_id);
  return exists
    ? prev.map((item) => (item.source_id === saved.source_id ? saved : item))
    : [saved, ...prev];
}
