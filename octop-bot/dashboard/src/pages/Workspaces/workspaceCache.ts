import {
  decodeUtf8IfText,
  MAX_PROBED_TEXT_BYTES,
  readBlobBytes,
} from "../OctopBot/aiTeam/taskFileProbe";
import type {
  StandaloneWorkspaceFileEntry,
  StandaloneWorkspaceGitStatus,
  StandaloneWorkspaceMemoryEntry,
} from "../../api/modules/workspaces";
import type { WorkspaceSelection } from "./useWorkspaceReader";
import type { ExplorerTabKey } from "./WorkspaceExplorerPane";

export async function probeWorkspaceTextBlob(
  blob: Blob,
  preserveBom = false,
): Promise<{ isBinary: boolean; text: string }> {
  if (blob.size > MAX_PROBED_TEXT_BYTES) {
    return { isBinary: true, text: "" };
  }
  const bytes = await readBlobBytes(blob);
  const decoded = decodeUtf8IfText(bytes, preserveBom);
  return decoded === null
    ? { isBinary: true, text: "" }
    : { isBinary: false, text: decoded };
}

export interface WorkspaceViewSnapshot {
  activeTab: ExplorerTabKey;
  filterQuery: string;
  dirCache: Record<string, StandaloneWorkspaceFileEntry[]>;
  expandedDirs: Set<string>;
  gitStatus: StandaloneWorkspaceGitStatus | null;
  memories: StandaloneWorkspaceMemoryEntry[];
  selection: WorkspaceSelection | null;
  cachedAt: number;
}

export function createEmptyWorkspaceSnapshot(): Omit<
  WorkspaceViewSnapshot,
  "cachedAt"
> {
  return {
    activeTab: "files",
    filterQuery: "",
    dirCache: {},
    expandedDirs: new Set(),
    gitStatus: null,
    memories: [],
    selection: null,
  };
}
