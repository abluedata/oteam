import type { TFunction } from "i18next";
import {
  aiTeamApi,
  type AiTeamAvailableRole,
  type AiTeamPipelineRole,
  type AiTeamRoleEngineSpec,
  type AiTeamUser,
} from "../../../api/modules/octopBot";
import type { CodeSourceSelection } from "../aiTeam/CodeSourcePicker";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export type ToastFn = (
  text: string,
  tone?: "info" | "success" | "warn" | "error",
  action?: ToastAction,
) => void;

export const TASK_FILE_ACCEPT =
  ".pdf,.doc,.docx,.wps,.xls,.xlsx,.xlsm,.pptx,.txt,.md,.markdown,.csv,.tsv,.json,.jsonl,.yaml,.yml,.html,.htm,.xml,.rst,.log";

export const DIRECT_UTF8_TEXT_EXTS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".tsv",
  ".json",
  ".jsonl",
  ".yaml",
  ".yml",
  ".xml",
  ".rst",
  ".log",
]);

export const MAX_TASK_INPUT_CHARS = 50000;
export const MAX_TASK_ATTACH_COUNT = 8;
export const MAX_UPLOAD_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_DIRECT_TEXT_BYTES = 256 * 1024;
export const DEFAULT_PIPELINE_ROLE_IDS = [
  "ai-planner",
  "ai-executor",
  "ai-checker",
] as const;

export interface TaskUploadedDoc {
  id: string;
  name: string;
  content: string;
  truncated?: boolean;
}

export interface ParsedTaskUpload {
  name: string;
  content: string;
  truncated?: boolean;
}

export interface MemberDutyDraft {
  roleTitle: string;
  responsibility: string;
}

export interface DirectoryUserRow {
  id: number;
  username: string;
  display_name?: string | null;
  disabled?: boolean;
}

export interface SelectableTaskRole {
  agent_id: string;
  name: string;
  description?: string;
}

export function roleSlotLabel(idx: number, total: number): string {
  if (total <= 1) return "执行";
  if (idx === 0) return "规划";
  if (total >= 3 && idx === total - 1) return "检查";
  return "执行";
}

export function fileExt(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx).toLowerCase() : "";
}

export function readBlobArrayBufferCompat(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") {
    return blob.arrayBuffer();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error("Read failed"));
    reader.readAsArrayBuffer(blob);
  });
}

export function decodeBoundedUtf8(buf: ArrayBuffer, clipped: boolean): string {
  const bytes = new Uint8Array(buf);
  if (!clipped) {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }
  for (let trim = 0; trim < 4 && trim <= bytes.length; trim++) {
    try {
      const view = trim === 0 ? bytes : bytes.subarray(0, bytes.length - trim);
      return new TextDecoder("utf-8", { fatal: true }).decode(view);
    } catch {
      // trim trailing incomplete UTF-8 byte
    }
  }
  throw new TypeError("Invalid UTF-8 byte sequence");
}

export async function parseUploadedTaskFile(
  file: File,
  t: TFunction,
): Promise<ParsedTaskUpload> {
  if (file.size > MAX_UPLOAD_FILE_BYTES) {
    throw new Error(
      t("aiTeamModal.fileTooLarge", {
        name: file.name,
        maxMb: 20,
        defaultValue: `文件「${file.name}」超过 20MB 大小上限，请精简后再上传`,
      }),
    );
  }
  const ext = fileExt(file.name);
  if (DIRECT_UTF8_TEXT_EXTS.has(ext)) {
    const emptyMsg = t("aiTeamModal.fileEmpty", {
      name: file.name,
      defaultValue: `文件「${file.name}」内容为空`,
    });
    if (file.size === 0) {
      throw new Error(emptyMsg);
    }
    const byteClipped = file.size > MAX_DIRECT_TEXT_BYTES;
    const slice = byteClipped ? file.slice(0, MAX_DIRECT_TEXT_BYTES) : file;
    let decodedUtf8: string | null = null;
    try {
      const buf = await readBlobArrayBufferCompat(slice);
      decodedUtf8 = decodeBoundedUtf8(buf, byteClipped);
    } catch {
      decodedUtf8 = null;
    }
    if (decodedUtf8 !== null) {
      const raw = decodedUtf8
        .replace(/\r\n/g, "\n")
        .replace(/\r/g, "\n")
        .trim();
      if (!raw) {
        throw new Error(emptyMsg);
      }
      const truncated = byteClipped || raw.length > MAX_TASK_INPUT_CHARS;
      return {
        name: file.name,
        content:
          raw.length > MAX_TASK_INPUT_CHARS
            ? raw.slice(0, MAX_TASK_INPUT_CHARS)
            : raw,
        truncated,
      };
    }
  }
  const parsed = await aiTeamApi.parseTaskFile(file);
  return {
    name: parsed.name || file.name,
    content: parsed.content,
    truncated: parsed.truncated,
  };
}

export function buildInitialDutyDrafts(
  members: AiTeamUser[],
): Record<number, MemberDutyDraft> {
  const next: Record<number, MemberDutyDraft> = {};
  for (const m of members) {
    next[m.id] = {
      roleTitle: m.role_title || m.job_title || "",
      responsibility: m.responsibility || "",
    };
  }
  return next;
}

export function collectChangedMemberDuties(
  members: AiTeamUser[],
  dutyDrafts: Record<number, MemberDutyDraft>,
): Array<{ userId: number; role_title: string; responsibility: string }> {
  const updates: Array<{
    userId: number;
    role_title: string;
    responsibility: string;
  }> = [];
  for (const m of members) {
    const d = dutyDrafts[m.id];
    if (!d) continue;
    if (
      d.roleTitle !== (m.role_title || m.job_title || "") ||
      d.responsibility !== (m.responsibility || "")
    ) {
      updates.push({
        userId: m.id,
        role_title: d.roleTitle.trim(),
        responsibility: d.responsibility.trim(),
      });
    }
  }
  return updates;
}

export function filterAddableUserOptions(
  allUsers: DirectoryUserRow[],
  members: AiTeamUser[],
): Array<{ value: number; label: string }> {
  return allUsers
    .filter((u) => !u.disabled && !members.some((m) => m.id === u.id))
    .map((u) => ({
      value: u.id,
      label: u.display_name ? `${u.display_name} (${u.username})` : u.username,
    }));
}

export function resolveInitialTaskRoleIds(
  currentRoles: AiTeamPipelineRole[],
  availableRoles: AiTeamAvailableRole[],
): string[] {
  const initialIds = currentRoles.map((r) => r.agent_id).filter(Boolean);
  return initialIds.length > 0
    ? initialIds
    : availableRoles.slice(0, 3).map((r) => r.agent_id);
}

export function resolveDefaultNewTaskRoleIds(
  availableRoles: AiTeamAvailableRole[],
): string[] {
  const defaultIds = DEFAULT_PIPELINE_ROLE_IDS.filter((id) =>
    availableRoles.some((r) => r.agent_id === id),
  );
  return defaultIds.length > 0
    ? [...defaultIds]
    : availableRoles.slice(0, 3).map((r) => r.agent_id);
}

export interface TaskRoleMeta {
  name: string;
  description?: string;
  managed_runner?: string;
  team_engine?: AiTeamRoleEngineSpec;
  task_engine?: AiTeamRoleEngineSpec;
}

export function buildTaskRoleMap(
  currentRoles: AiTeamPipelineRole[],
  availableRoles: AiTeamAvailableRole[],
): Map<string, TaskRoleMeta> {
  const map = new Map<string, TaskRoleMeta>();
  for (const r of currentRoles) {
    map.set(r.agent_id, {
      name: r.name,
      managed_runner: r.managed_runner,
      team_engine: r.team_engine,
      task_engine: r.task_engine,
    });
  }
  for (const r of availableRoles) {
    const prev = map.get(r.agent_id);
    map.set(r.agent_id, {
      name: r.name,
      description: r.description,
      managed_runner: r.managed_runner || prev?.managed_runner,
      team_engine: r.team_engine ?? prev?.team_engine,
      task_engine: prev?.task_engine,
    });
  }
  return map;
}

export function buildSelectableTaskRoles(
  availableRoles: AiTeamAvailableRole[],
  currentRoles: AiTeamPipelineRole[],
): SelectableTaskRole[] {
  const seen = new Set<string>();
  const list: SelectableTaskRole[] = [];
  for (const r of availableRoles) {
    if (seen.has(r.agent_id)) continue;
    seen.add(r.agent_id);
    list.push({
      agent_id: r.agent_id,
      name: r.name,
      description: r.description,
    });
  }
  for (const r of currentRoles) {
    if (seen.has(r.agent_id)) continue;
    seen.add(r.agent_id);
    list.push({ agent_id: r.agent_id, name: r.name });
  }
  return list;
}

export function togglePipelineRoleId(
  prevIds: string[],
  agentId: string,
  minKeep = 0,
): string[] {
  if (prevIds.includes(agentId)) {
    if (prevIds.length <= minKeep) return prevIds;
    return prevIds.filter((id) => id !== agentId);
  }
  return [...prevIds, agentId];
}

export function movePipelineRoleId(
  prevIds: string[],
  idx: number,
  delta: -1 | 1,
): string[] {
  const target = idx + delta;
  if (target < 0 || target >= prevIds.length) return prevIds;
  const next = [...prevIds];
  [next[idx], next[target]] = [next[target], next[idx]];
  return next;
}

export function formatCombinedAttachmentText(
  attachFiles: TaskUploadedDoc[],
  headerLabel: string,
): string {
  if (attachFiles.length === 0) return "";
  if (attachFiles.length === 1) return attachFiles[0].content;
  return attachFiles
    .map((f) => `### ${headerLabel}：${f.name}\n${f.content}`)
    .join("\n\n");
}

export function resolveTaskInputDocName(
  attachFiles: TaskUploadedDoc[],
  formatMultiDocLabel: (first: string, count: number) => string,
): string {
  if (attachFiles.length === 0) return "任务输入资料.md";
  if (attachFiles.length === 1) return attachFiles[0].name;
  return formatMultiDocLabel(attachFiles[0].name, attachFiles.length).slice(
    0,
    200,
  );
}

export interface NewTaskDraft {
  projectId?: string;
  promptText: string;
  customTitle: string;
  attachFiles: TaskUploadedDoc[];
  codeSelection: CodeSourceSelection | null;
}

const NEW_TASK_DRAFT_STORAGE_PREFIX = "octop.ai_team.new_task_draft.v1:";

function newTaskDraftStorageKey(
  userId?: number,
  teamId?: string | null,
): string {
  return (
    NEW_TASK_DRAFT_STORAGE_PREFIX + JSON.stringify([userId ?? 0, teamId ?? ""])
  );
}

export function hasNewTaskDraftContent(draft: NewTaskDraft): boolean {
  return Boolean(
    draft.projectId ||
      draft.promptText ||
      draft.customTitle ||
      draft.attachFiles.length > 0 ||
      draft.codeSelection,
  );
}

function isValidUploadedDoc(item: unknown): item is TaskUploadedDoc {
  if (!item || typeof item !== "object") return false;
  const doc = item as Record<string, unknown>;
  return (
    typeof doc.id === "string" &&
    typeof doc.name === "string" &&
    typeof doc.content === "string"
  );
}

function isValidCodeSelection(item: unknown): item is CodeSourceSelection {
  if (!item || typeof item !== "object") return false;
  const sel = item as Record<string, unknown>;
  return (
    typeof sel.source_id === "string" &&
    sel.source_id.length > 0 &&
    typeof sel.branch === "string" &&
    typeof sel.subdirectory === "string"
  );
}

export function readNewTaskDraft(
  userId?: number,
  teamId?: string | null,
): NewTaskDraft | null {
  try {
    const raw = sessionStorage.getItem(newTaskDraftStorageKey(userId, teamId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const draft: NewTaskDraft = {
      projectId:
        typeof parsed.projectId === "string" ? parsed.projectId : undefined,
      promptText:
        typeof parsed.promptText === "string" ? parsed.promptText : "",
      customTitle:
        typeof parsed.customTitle === "string" ? parsed.customTitle : "",
      attachFiles: Array.isArray(parsed.attachFiles)
        ? parsed.attachFiles.filter(isValidUploadedDoc)
        : [],
      codeSelection: isValidCodeSelection(parsed.codeSelection)
        ? parsed.codeSelection
        : null,
    };
    return hasNewTaskDraftContent(draft) ? draft : null;
  } catch {
    return null;
  }
}

export function writeNewTaskDraft(
  userId: number | undefined,
  teamId: string | null | undefined,
  draft: NewTaskDraft,
): void {
  const key = newTaskDraftStorageKey(userId, teamId);
  try {
    if (!hasNewTaskDraftContent(draft)) {
      sessionStorage.removeItem(key);
      return;
    }
    sessionStorage.setItem(key, JSON.stringify(draft));
  } catch {
    // QuotaExceededError (e.g. large parsed attachments): fall back to keeping text + codeSelection
    try {
      const lite: NewTaskDraft = {
        projectId: draft.projectId,
        promptText: draft.promptText,
        customTitle: draft.customTitle,
        attachFiles: [],
        codeSelection: draft.codeSelection,
      };
      if (hasNewTaskDraftContent(lite)) {
        sessionStorage.setItem(key, JSON.stringify(lite));
      }
    } catch {
      // sessionStorage unavailable
    }
  }
}

export function clearNewTaskDraft(
  userId?: number,
  teamId?: string | null,
): void {
  try {
    sessionStorage.removeItem(newTaskDraftStorageKey(userId, teamId));
  } catch {
    // sessionStorage unavailable
  }
}
