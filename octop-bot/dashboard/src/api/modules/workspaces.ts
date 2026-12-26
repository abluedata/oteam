import { request, requestBlob } from "../request";

export interface StandaloneWorkspaceItem {
  id: string;
  name: string;
  display_path: string;
  root_path: string;
  kind: string;
  is_git_repo: boolean;
  branch: string | null;
  changed_count: number;
  exists: boolean;
  can_remove: boolean;
  can_write?: boolean;
  can_delegate?: boolean;
  delegated?: boolean;
}

export interface StandaloneWorkspaceCapabilities {
  is_admin: boolean;
  in_container: boolean;
  git_available: boolean;
  workspace_root_dir: string | null;
}

export interface StandaloneWorkspaceListResponse {
  items: StandaloneWorkspaceItem[];
  capabilities: StandaloneWorkspaceCapabilities;
}

export interface StandaloneWorkspaceFileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified_ms: number;
  content_match?: { line: number; preview: string };
}

export interface StandaloneWorkspaceFilesResponse {
  path: string;
  query: string;
  entries: StandaloneWorkspaceFileEntry[];
  truncated: boolean;
}

export interface StandaloneWorkspaceMemoryEntry
  extends StandaloneWorkspaceFileEntry {
  category: string;
}

export interface StandaloneWorkspaceGitFile {
  path: string;
  status: string;
  staged: boolean;
  added: number | null;
  removed: number | null;
  orig_path: string | null;
}

export interface StandaloneWorkspaceGitStatus {
  is_repo: boolean;
  git_available: boolean;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  head_short: string | null;
  added: number;
  removed: number;
  files: StandaloneWorkspaceGitFile[];
}

export interface StandaloneWorkspaceGitDiff {
  path: string;
  staged: boolean;
  diff: string;
  truncated: boolean;
  binary: boolean;
}

export function workspaceFileEndpoint(
  workspaceId: string,
  filePath: string,
  inline = true,
): string {
  return `/workspaces/${encodeURIComponent(
    workspaceId,
  )}/file?path=${encodeURIComponent(filePath)}&inline=${
    inline ? "true" : "false"
  }`;
}

export const workspacesApi = {
  list: () => request<StandaloneWorkspaceListResponse>("/workspaces"),

  setDelegation: (id: string, enabled: boolean) =>
    request<{ enabled: boolean }>(
      `/workspaces/${encodeURIComponent(id)}/delegation`,
      { method: "PUT", body: JSON.stringify({ enabled }) },
    ),

  create: (payload: { location: string; name?: string }) =>
    request<StandaloneWorkspaceItem>("/workspaces", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  remove: (workspaceId: string) =>
    request<{ deleted: boolean; workspace_id: string }>(
      `/workspaces/${encodeURIComponent(workspaceId)}`,
      { method: "DELETE" },
    ),

  listFiles: (
    workspaceId: string,
    path = ".",
    query = "",
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams({ path });
    if (query.trim()) params.set("q", query.trim());
    return request<StandaloneWorkspaceFilesResponse>(
      `/workspaces/${encodeURIComponent(
        workspaceId,
      )}/files?${params.toString()}`,
      { signal },
    );
  },

  createFolder: (workspaceId: string, parentPath: string, name: string) =>
    request<StandaloneWorkspaceFileEntry>(
      `/workspaces/${encodeURIComponent(workspaceId)}/folders`,
      {
        method: "POST",
        body: JSON.stringify({ parent_path: parentPath, name }),
      },
    ),

  fileAction: (
    workspaceId: string,
    action: "create" | "copy" | "move" | "trash",
    path: string,
    destination?: string,
  ) =>
    request<{ applied: boolean }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/file-actions`,
      { method: "POST", body: JSON.stringify({ action, path, destination }) },
    ),

  saveText: (
    workspaceId: string,
    path: string,
    content: string,
    expectedContent: string,
  ) =>
    request<{ saved: boolean }>(workspaceFileEndpoint(workspaceId, path), {
      method: "PUT",
      body: JSON.stringify({ content, expected_content: expectedContent }),
    }),
  fetchFileBlob: (workspaceId: string, filePath: string, inline = true) =>
    requestBlob(workspaceFileEndpoint(workspaceId, filePath, inline)),

  listMemories: (workspaceId: string) =>
    request<{ items: StandaloneWorkspaceMemoryEntry[] }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/memories`,
    ),

  gitStatus: (workspaceId: string) =>
    request<StandaloneWorkspaceGitStatus>(
      `/workspaces/${encodeURIComponent(workspaceId)}/git/status`,
    ),

  gitDiff: (workspaceId: string, path: string, staged = false) =>
    request<StandaloneWorkspaceGitDiff>(
      `/workspaces/${encodeURIComponent(
        workspaceId,
      )}/git/diff?path=${encodeURIComponent(path)}&staged=${
        staged ? "true" : "false"
      }`,
    ),
};
