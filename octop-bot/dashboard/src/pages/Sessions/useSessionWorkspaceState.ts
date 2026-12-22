import { useCallback, useEffect, useRef, useState } from "react";
import {
  workspacesApi,
  type StandaloneWorkspaceFileEntry,
  type StandaloneWorkspaceGitDiff,
  type StandaloneWorkspaceGitFile,
  type StandaloneWorkspaceGitStatus,
} from "../../api/modules/workspaces";
import { localSessionsApi } from "../../api/modules/localSessions";
import { getDocKind } from "../Agent/Workspace/utils/docKind";
import { getMediaKind } from "../Agent/Workspace/utils/mediaKind";
import {
  directoriesAfterChange,
  type TreeChange,
} from "../Workspaces/workspaceTreeChange";
import { probeWorkspaceTextBlob } from "../Workspaces/workspaceCache";
import { getCachedGitStatus, setCachedGitStatus } from "./sessionCaches";

export type CompanionDrawerTab = "files" | "git" | "memory";

export function isRegisteredWorkspaceId(workspaceId: string | null): boolean {
  return Boolean(workspaceId && !workspaceId.startsWith("local-"));
}

export function useSessionWorkspaceState(
  workspaceId: string | null,
  open: boolean,
) {
  const registered = isRegisteredWorkspaceId(workspaceId);
  const seqRef = useRef(0);
  const fileSeqRef = useRef(0);
  const diffSeqRef = useRef(0);

  const [gitStatusByWs, setGitStatusByWs] = useState<
    Record<string, StandaloneWorkspaceGitStatus | null>
  >({});
  const [gitLoading, setGitLoading] = useState(false);
  const [gitError, setGitError] = useState("");
  const [dirError, setDirError] = useState("");
  const [gitDiffError, setGitDiffError] = useState("");

  const [dirCache, setDirCache] = useState<
    Record<string, StandaloneWorkspaceFileEntry[]>
  >({});
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<
    StandaloneWorkspaceFileEntry[]
  >([]);
  const [searchLoading, setSearchLoading] = useState(false);

  const [activeFile, setActiveFile] =
    useState<StandaloneWorkspaceFileEntry | null>(null);
  const [fileText, setFileText] = useState("");
  const [fileBinary, setFileBinary] = useState(false);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState("");

  const [activeGitFile, setActiveGitFile] =
    useState<StandaloneWorkspaceGitFile | null>(null);
  const [gitDiff, setGitDiff] = useState<StandaloneWorkspaceGitDiff | null>(
    null,
  );
  const [gitDiffLoading, setGitDiffLoading] = useState(false);

  const loadGitStatus = useCallback(async (wsId: string) => {
    setGitLoading(true);
    setGitError("");
    try {
      const status = await workspacesApi.gitStatus(wsId);
      setCachedGitStatus(wsId, status);
      setGitStatusByWs((prev) => ({ ...prev, [wsId]: status }));
    } catch {
      setGitError("加载 Git 改动失败");
    } finally {
      setGitLoading(false);
    }
  }, []);

  const loadDir = useCallback(
    async (wsId: string, dirPath: string, seq: number) => {
      setLoadingDirs((prev) => new Set(prev).add(dirPath));
      if (dirPath === ".") setDirError("");
      try {
        const res = await workspacesApi.listFiles(wsId, dirPath);
        if (seq !== seqRef.current) return;
        setDirCache((prev) => ({ ...prev, [dirPath]: res.entries ?? [] }));
      } catch {
        if (seq === seqRef.current && dirPath === ".") {
          setDirError("加载工作区目录失败");
        }
      } finally {
        setLoadingDirs((prev) => {
          const next = new Set(prev);
          next.delete(dirPath);
          return next;
        });
      }
    },
    [],
  );

  // Lightweight changed-file count fetch whenever active workspace changes (deferred when drawer closed)
  useEffect(() => {
    if (!workspaceId || !registered) return;
    const cached = getCachedGitStatus(workspaceId);
    if (cached) {
      setGitStatusByWs((prev) =>
        prev[workspaceId] === cached
          ? prev
          : { ...prev, [workspaceId]: cached },
      );
      return;
    }
    if (workspaceId in gitStatusByWs) return;
    if (open) {
      void loadGitStatus(workspaceId);
      return;
    }
    const timer = window.setTimeout(() => {
      void loadGitStatus(workspaceId);
    }, 250);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, registered, open]);

  // Reset & hydrate directory + git status when workspace changes while open
  useEffect(() => {
    const seq = ++seqRef.current;
    fileSeqRef.current += 1;
    diffSeqRef.current += 1;
    setDirCache({});
    setExpandedDirs(new Set());
    setSearchQuery("");
    setSearchResults([]);
    setActiveFile(null);
    setFileText("");
    setFileBinary(false);
    setFileError("");
    setFileLoading(false);
    setActiveGitFile(null);
    setGitDiffError("");
    setGitDiffLoading(false);
    setGitDiff(null);

    if (!open || !workspaceId || !registered) return;
    void loadDir(workspaceId, ".", seq);
    void loadGitStatus(workspaceId);
  }, [loadDir, loadGitStatus, open, registered, workspaceId]);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!open || !workspaceId || !registered || !q) {
      setSearchResults([]);
      setSearchLoading(false);
      return;
    }
    const seq = seqRef.current;
    let active = true;
    const timer = window.setTimeout(() => {
      setSearchLoading(true);
      void workspacesApi
        .listFiles(workspaceId, ".", q)
        .then((res) => {
          if (active && seq === seqRef.current) {
            setSearchResults(res.entries ?? []);
          }
        })
        .catch(() => {
          if (active && seq === seqRef.current) setSearchResults([]);
        })
        .finally(() => {
          if (active) setSearchLoading(false);
        });
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [open, registered, searchQuery, workspaceId]);

  const toggleDir = useCallback(
    (dirPath: string) => {
      if (!workspaceId || !registered) return;
      setExpandedDirs((prev) => {
        const next = new Set(prev);
        if (next.has(dirPath)) {
          next.delete(dirPath);
        } else {
          next.add(dirPath);
          if (!(dirPath in dirCache)) {
            void loadDir(workspaceId, dirPath, seqRef.current);
          }
        }
        return next;
      });
    },
    [dirCache, loadDir, registered, workspaceId],
  );

  const selectFile = useCallback(
    async (entry: StandaloneWorkspaceFileEntry, localSessionKey?: string) => {
      if (!workspaceId || (!registered && !localSessionKey) || entry.is_dir)
        return;
      const seq = ++fileSeqRef.current;
      setActiveFile(entry);
      setFileLoading(true);
      setFileError("");
      setFileText("");
      setFileBinary(false);
      if (getDocKind(entry.path) || getMediaKind(entry.path)) {
        setFileLoading(false);
        return;
      }
      try {
        const blob = registered
          ? await workspacesApi.fetchFileBlob(workspaceId, entry.path, true)
          : await localSessionsApi.fetchMediaBlob(localSessionKey!, entry.path);
        const probed = await probeWorkspaceTextBlob(blob, true);
        if (seq !== fileSeqRef.current) return;
        setFileBinary(probed.isBinary);
        setFileText(probed.text);
      } catch {
        if (seq === fileSeqRef.current) {
          setFileError("无法读取该文件内容");
        }
      } finally {
        if (seq === fileSeqRef.current) setFileLoading(false);
      }
    },
    [registered, workspaceId],
  );

  const revealFile = useCallback(
    (path: string) => {
      if (!workspaceId || !registered) return;
      const parents = path
        .split("/")
        .slice(0, -1)
        .map((_, i, parts) => parts.slice(0, i + 1).join("/"));
      setExpandedDirs((previous) => new Set([...previous, ...parents]));
      for (const dir of parents) void loadDir(workspaceId, dir, seqRef.current);
    },
    [loadDir, registered, workspaceId],
  );

  const selectGitFile = useCallback(
    async (file: StandaloneWorkspaceGitFile) => {
      if (!workspaceId || !registered) return;
      const seq = ++diffSeqRef.current;
      setActiveGitFile(file);
      setGitDiffLoading(true);
      setGitDiffError("");
      setGitDiff(null);
      try {
        const res = await workspacesApi.gitDiff(
          workspaceId,
          file.path,
          file.staged,
        );
        if (seq !== diffSeqRef.current) return;
        setGitDiff(res);
      } catch {
        if (seq === diffSeqRef.current) {
          setGitDiff(null);
          setGitDiffError("加载文件差异失败");
        }
      } finally {
        if (seq === diffSeqRef.current) setGitDiffLoading(false);
      }
    },
    [registered, workspaceId],
  );

  const refresh = useCallback(
    (change?: TreeChange) => {
      if (!workspaceId || !registered) return;
      const seq = ++seqRef.current;
      const dirs = directoriesAfterChange(expandedDirs, change ?? {});
      if (change) {
        setSearchQuery("");
        setDirCache({});
        setExpandedDirs(dirs);
      }
      for (const dir of dirs) void loadDir(workspaceId, dir, seq);
      void loadDir(workspaceId, ".", seq);
      void loadGitStatus(workspaceId);
    },
    [expandedDirs, loadDir, loadGitStatus, registered, workspaceId],
  );

  const gitStatus =
    workspaceId && registered ? gitStatusByWs[workspaceId] ?? null : null;
  const changedCount = gitStatus?.files?.length ?? 0;

  return {
    registered,
    gitStatus,
    changedCount,
    gitLoading,
    gitError,
    dirError,
    gitDiffError,
    dirCache,
    expandedDirs,
    loadingDirs,
    searchQuery,
    setSearchQuery,
    searchResults,
    searchLoading,
    activeFile,
    clearActiveFile: () => setActiveFile(null),
    fileText,
    setFileText,
    fileBinary,
    fileLoading,
    fileError,
    activeGitFile,
    clearActiveGitFile: () => {
      setActiveGitFile(null);
      setGitDiff(null);
    },
    gitDiff,
    gitDiffLoading,
    toggleDir,
    revealFile,
    selectFile,
    selectGitFile,
    refresh,
  };
}
