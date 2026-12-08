import type { TFunction } from "i18next";
import {
  aiTeamApi,
  type AiTeamAvailableRole,
  type AiTeamPipelineRole,
  type AiTeamUser,
} from "../../../api/modules/octopBot";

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
  if (total <= 1) return "执行起草";
  if (idx === 0) return "规划拆解";
  if (total >= 3 && idx === total - 1) return "核对把关";
  return "执行起草";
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

export function buildTaskRoleMap(
  currentRoles: AiTeamPipelineRole[],
  availableRoles: AiTeamAvailableRole[],
): Map<string, { name: string; description?: string }> {
  const map = new Map<string, { name: string; description?: string }>();
  for (const r of currentRoles) {
    map.set(r.agent_id, { name: r.name });
  }
  for (const r of availableRoles) {
    map.set(r.agent_id, { name: r.name, description: r.description });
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
