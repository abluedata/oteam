import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { message } from "antd";
import {
  workspacesApi,
  type StandaloneWorkspaceFileEntry,
  type StandaloneWorkspaceGitDiff,
  type StandaloneWorkspaceGitFile,
  type StandaloneWorkspaceGitStatus,
  type StandaloneWorkspaceItem,
  type StandaloneWorkspaceMemoryEntry,
} from "../../api/modules/workspaces";
import { useHorizontalResize } from "../../hooks/useHorizontalResize";
import { apiErrorMessage } from "../../utils/apiError";
import { copyText } from "../../utils/copyText";
import { saveBlobAsFile } from "../../utils/saveBlobAsFile";
import { getDocKind } from "../Agent/Workspace/utils/docKind";
import { getMediaKind } from "../Agent/Workspace/utils/mediaKind";
import {
  fileBasename,
  hasKnownBinaryExt,
} from "../OctopBot/aiTeam/taskFileProbe";
import WorkspaceExplorerPane, {
  type ExplorerTabKey,
} from "./WorkspaceExplorerPane";
import WorkspaceFileStage from "./WorkspaceFileStage";
import WorkspaceListPane from "./WorkspaceListPane";
import {
  parseWorkspaceIdFromPath,
  WorkspaceRouteSync,
} from "./WorkspaceRouteSync";
import {
  createEmptyWorkspaceSnapshot,
  probeWorkspaceTextBlob,
  type WorkspaceViewSnapshot,
} from "./workspaceCache";
import styles from "./index.module.less";

const LAST_WORKSPACE_KEY = "octop:standalone-workspace-id";

export default function WorkspacesPage({
  active = true,
}: {
  active?: boolean;
}) {
  const { size: listWidth, onResizeStart: onListResizeStart } =
    useHorizontalResize({
      min: 180,
      max: 320,
      defaultSize: 224,
      storageKey: "octop:ws-page-list-width",
      side: "left",
    });
  const { size: explorerWidth, onResizeStart: onExplorerResizeStart } =
    useHorizontalResize({
      min: 210,
      max: 420,
      defaultSize: 268,
      storageKey: "octop:ws-page-explorer-width",
      side: "left",
    });

  const [workspaces, setWorkspaces] = useState<StandaloneWorkspaceItem[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string>(() => {
    const fromUrl = parseWorkspaceIdFromPath(window.location.pathname);
    if (fromUrl) return fromUrl;
    try {
      return localStorage.getItem(LAST_WORKSPACE_KEY) || "default";
    } catch {
      return "default";
    }
  });

  const [activeTab, setActiveTab] = useState<ExplorerTabKey>("files");
  const [filterQuery, setFilterQuery] = useState("");
  const [searchResults, setSearchResults] = useState<
    StandaloneWorkspaceFileEntry[]
  >([]);
  const [searchLoading, setSearchLoading] = useState(false);

  const [dirCache, setDirCache] = useState<
    Record<string, StandaloneWorkspaceFileEntry[]>
  >({});
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(new Set());

  const [gitStatus, setGitStatus] =
    useState<StandaloneWorkspaceGitStatus | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  const [memories, setMemories] = useState<StandaloneWorkspaceMemoryEntry[]>(
    [],
  );
  const [memoriesLoading, setMemoriesLoading] = useState(false);

  const [activeEntry, setActiveEntry] =
    useState<StandaloneWorkspaceFileEntry | null>(null);
  const [fileText, setFileText] = useState("");
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState("");
  const [isBinary, setIsBinary] = useState(false);

  const [activeGitKey, setActiveGitKey] = useState<string | null>(null);
  const [gitDiff, setGitDiff] = useState<StandaloneWorkspaceGitDiff | null>(
    null,
  );
  const [gitDiffLoading, setGitDiffLoading] = useState(false);
  const [viewKind, setViewKind] = useState<"file" | "diff">("file");
  const [fullscreen, setFullscreen] = useState(false);

  const loadSeqRef = useRef(0);
  const contextSeqRef = useRef(0);
  const currentContextIdRef = useRef<string | null>(null);
  const cacheByWorkspaceRef = useRef<Map<string, WorkspaceViewSnapshot>>(
    new Map(),
  );
  const latestStateRef = useRef<Omit<WorkspaceViewSnapshot, "cachedAt">>(
    createEmptyWorkspaceSnapshot(),
  );
  latestStateRef.current = {
    activeTab,
    filterQuery,
    searchResults,
    dirCache,
    expandedDirs,
    gitStatus,
    memories,
    activeEntry,
    fileText,
    fileError,
    isBinary,
    activeGitKey,
    gitDiff,
    viewKind,
  };

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === selectedId) ?? workspaces[0] ?? null,
    [workspaces, selectedId],
  );
  const effectiveWorkspaceId = activeWorkspace?.id ?? selectedId;

  const loadWorkspaces = useCallback(async () => {
    setListLoading(true);
    try {
      const res = await workspacesApi.list();
      const items = res.items ?? [];
      setWorkspaces(items);
      setSelectedId((prev) => {
        if (items.some((w) => w.id === prev)) return prev;
        return items[0]?.id ?? "default";
      });
    } catch (err) {
      message.error(apiErrorMessage(err, "加载工作区列表失败"));
    } finally {
      setListLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) void loadWorkspaces();
  }, [active, loadWorkspaces]);

  useEffect(() => {
    if (!selectedId) return;
    try {
      localStorage.setItem(LAST_WORKSPACE_KEY, selectedId);
    } catch {
      // ignore storage quota errors
    }
  }, [selectedId]);

  const loadDirectory = useCallback(
    async (workspaceId: string, dirPath: string, seq?: number) => {
      setLoadingDirs((prev) => new Set(prev).add(dirPath));
      try {
        const res = await workspacesApi.listFiles(workspaceId, dirPath);
        if (seq !== undefined && seq !== contextSeqRef.current) return;
        setDirCache((prev) => ({ ...prev, [dirPath]: res.entries ?? [] }));
      } catch (err) {
        if (seq === undefined || seq === contextSeqRef.current) {
          message.error(apiErrorMessage(err, "读取目录失败"));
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

  const applyWorkspaceSnapshot = useCallback(
    (snap: Omit<WorkspaceViewSnapshot, "cachedAt">) => {
      setActiveTab(snap.activeTab);
      setFilterQuery(snap.filterQuery);
      setSearchResults(snap.searchResults);
      setDirCache(snap.dirCache);
      setExpandedDirs(new Set(snap.expandedDirs));
      setGitStatus(snap.gitStatus);
      setMemories(snap.memories);
      setActiveEntry(snap.activeEntry);
      setFileText(snap.fileText);
      setFileError(snap.fileError);
      setIsBinary(snap.isBinary);
      setActiveGitKey(snap.activeGitKey);
      setGitDiff(snap.gitDiff);
      setViewKind(snap.viewKind);
    },
    [],
  );

  const fetchWorkspaceContext = useCallback(
    (workspaceId: string, seq: number, silent = false) => {
      void loadDirectory(workspaceId, ".", seq);

      if (!silent) setGitLoading(true);
      workspacesApi
        .gitStatus(workspaceId)
        .then((snap) => seq === contextSeqRef.current && setGitStatus(snap))
        .catch(
          () => seq === contextSeqRef.current && !silent && setGitStatus(null),
        )
        .finally(
          () =>
            seq === contextSeqRef.current && !silent && setGitLoading(false),
        );

      if (!silent) setMemoriesLoading(true);
      workspacesApi
        .listMemories(workspaceId)
        .then(
          (res) =>
            seq === contextSeqRef.current && setMemories(res.items ?? []),
        )
        .catch(
          () => seq === contextSeqRef.current && !silent && setMemories([]),
        )
        .finally(
          () =>
            seq === contextSeqRef.current &&
            !silent &&
            setMemoriesLoading(false),
        );
    },
    [loadDirectory],
  );

  useEffect(() => {
    if (!effectiveWorkspaceId) return;
    const prevId = currentContextIdRef.current;
    if (prevId && prevId !== effectiveWorkspaceId) {
      cacheByWorkspaceRef.current.set(prevId, {
        ...latestStateRef.current,
        expandedDirs: new Set(latestStateRef.current.expandedDirs),
        cachedAt: Date.now(),
      });
    }
    currentContextIdRef.current = effectiveWorkspaceId;
    const seq = ++contextSeqRef.current;

    const cached = cacheByWorkspaceRef.current.get(effectiveWorkspaceId);
    if (cached) {
      applyWorkspaceSnapshot(cached);
      setGitLoading(false);
      setMemoriesLoading(false);
      if (Date.now() - cached.cachedAt > 15_000) {
        fetchWorkspaceContext(effectiveWorkspaceId, seq, true);
      }
      return;
    }

    applyWorkspaceSnapshot(createEmptyWorkspaceSnapshot());
    fetchWorkspaceContext(effectiveWorkspaceId, seq, false);
  }, [effectiveWorkspaceId, applyWorkspaceSnapshot, fetchWorkspaceContext]);

  useEffect(() => {
    const wsId = activeWorkspace?.id;
    const q = filterQuery.trim();
    if (!wsId || !q) {
      setSearchResults([]);
      setSearchLoading(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearchLoading(true);
      try {
        const res = await workspacesApi.listFiles(wsId, ".", q);
        if (!cancelled) setSearchResults(res.entries ?? []);
      } catch {
        if (!cancelled) setSearchResults([]);
      } finally {
        if (!cancelled) setSearchLoading(false);
      }
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeWorkspace?.id, filterQuery]);

  const handleToggleDir = useCallback(
    (dirPath: string) => {
      if (!activeWorkspace) return;
      setExpandedDirs((prev) => {
        const next = new Set(prev);
        if (next.has(dirPath)) {
          next.delete(dirPath);
        } else {
          next.add(dirPath);
          if (!dirCache[dirPath]) {
            void loadDirectory(activeWorkspace.id, dirPath);
          }
        }
        return next;
      });
    },
    [activeWorkspace, dirCache, loadDirectory],
  );

  const openFileEntry = useCallback(
    async (
      entry: StandaloneWorkspaceFileEntry,
      opts?: { keepDiff?: boolean },
    ) => {
      if (!activeWorkspace || entry.is_dir) return;
      const seq = ++loadSeqRef.current;
      setActiveEntry(entry);
      if (!opts?.keepDiff) {
        setViewKind("file");
        setGitDiff(null);
        setActiveGitKey(null);
      }
      setFileError("");
      setIsBinary(false);

      if (getMediaKind(entry.path) || getDocKind(entry.path)) {
        setFileText("");
        setFileLoading(false);
        return;
      }

      if (hasKnownBinaryExt(entry.path)) {
        setFileText("");
        setIsBinary(true);
        setFileLoading(false);
        return;
      }

      setFileLoading(true);
      try {
        const blob = await workspacesApi.fetchFileBlob(
          activeWorkspace.id,
          entry.path,
          true,
        );
        if (seq !== loadSeqRef.current) return;
        const probed = await probeWorkspaceTextBlob(blob);
        if (seq !== loadSeqRef.current) return;
        setIsBinary(probed.isBinary);
        setFileText(probed.text);
      } catch (err) {
        if (seq === loadSeqRef.current) {
          setFileError(apiErrorMessage(err, "读取文件内容失败"));
          setFileText("");
        }
      } finally {
        if (seq === loadSeqRef.current) {
          setFileLoading(false);
        }
      }
    },
    [activeWorkspace],
  );

  const handleSelectGitFile = useCallback(
    async (file: StandaloneWorkspaceGitFile) => {
      if (!activeWorkspace) return;
      const key = `${file.staged ? "s" : "w"}:${file.path}`;
      setActiveGitKey(key);
      setViewKind("diff");
      setGitDiffLoading(true);
      try {
        const diff = await workspacesApi.gitDiff(
          activeWorkspace.id,
          file.path,
          file.staged,
        );
        setGitDiff(diff);
      } catch (err) {
        message.error(apiErrorMessage(err, "读取 Git 差异失败"));
        setGitDiff(null);
      } finally {
        setGitDiffLoading(false);
      }

      if (file.status !== "deleted") {
        void openFileEntry(
          {
            name: fileBasename(file.path),
            path: file.path,
            is_dir: false,
            size: 0,
            modified_ms: 0,
          },
          { keepDiff: true },
        );
      } else {
        setActiveEntry(null);
      }
    },
    [activeWorkspace, openFileEntry],
  );

  const handleAddWorkspace = useCallback(
    async (location: string, name?: string) => {
      try {
        const created = await workspacesApi.create({ location, name });
        message.success(`已添加工作区「${created.name}」`);
        await loadWorkspaces();
        setSelectedId(created.id);
      } catch (err) {
        message.error(apiErrorMessage(err, "添加工作区失败"));
        throw err;
      }
    },
    [loadWorkspaces],
  );

  const handleRemoveWorkspace = useCallback(
    async (workspaceId: string) => {
      try {
        await workspacesApi.remove(workspaceId);
        cacheByWorkspaceRef.current.delete(workspaceId);
        message.success("已从工作区列表移除");
        await loadWorkspaces();
      } catch (err) {
        message.error(apiErrorMessage(err, "移除工作区失败"));
      }
    },
    [loadWorkspaces],
  );

  const handleCreateFolder = useCallback(
    async (parentPath: string, name: string) => {
      if (!activeWorkspace) return;
      try {
        await workspacesApi.createFolder(activeWorkspace.id, parentPath, name);
        message.success(`已创建文件夹「${name}」`);
        await loadDirectory(activeWorkspace.id, parentPath);
      } catch (err) {
        message.error(apiErrorMessage(err, "创建文件夹失败"));
        throw err;
      }
    },
    [activeWorkspace, loadDirectory],
  );

  const handleCopyPath = useCallback((path: string) => {
    void copyText(path).then((ok) => {
      if (ok) message.success("已复制路径");
    });
  }, []);

  const handleDownload = useCallback(
    async (path: string) => {
      if (!activeWorkspace) return;
      try {
        const blob = await workspacesApi.fetchFileBlob(
          activeWorkspace.id,
          path,
          false,
        );
        saveBlobAsFile(blob, fileBasename(path));
      } catch (err) {
        message.error(apiErrorMessage(err, "下载文件失败"));
      }
    },
    [activeWorkspace],
  );

  const handleRevealFolder = useCallback(
    (dirPath: string) => {
      if (!activeWorkspace) return;
      setActiveTab("files");
      setFilterQuery("");
      if (dirPath === ".") return;
      const parts = dirPath.split("/").filter(Boolean);
      let acc = "";
      for (const p of parts) {
        acc = acc ? `${acc}/${p}` : p;
        const target = acc;
        setExpandedDirs((prev) => new Set(prev).add(target));
        if (!dirCache[target]) {
          void loadDirectory(activeWorkspace.id, target);
        }
      }
    },
    [activeWorkspace, dirCache, loadDirectory],
  );

  const handleRefreshWorkspace = useCallback(() => {
    if (!activeWorkspace) return;
    void loadDirectory(activeWorkspace.id, ".");
    expandedDirs.forEach((d) => void loadDirectory(activeWorkspace.id, d));
    workspacesApi
      .gitStatus(activeWorkspace.id)
      .then((snap) => setGitStatus(snap))
      .catch(() => {});
    workspacesApi
      .listMemories(activeWorkspace.id)
      .then((res) => setMemories(res.items ?? []))
      .catch(() => {});
  }, [activeWorkspace, expandedDirs, loadDirectory]);

  return (
    <div
      className={`${styles.page} ${fullscreen ? styles.pageFullscreen : ""}`}
      data-testid="standalone-workspaces-page"
    >
      <WorkspaceRouteSync onMatch={setSelectedId} />
      <WorkspaceListPane
        width={listWidth}
        workspaces={workspaces}
        loading={listLoading}
        selectedId={activeWorkspace?.id ?? selectedId}
        onSelect={setSelectedId}
        onRefresh={() => void loadWorkspaces()}
        onAddWorkspace={handleAddWorkspace}
        onRemoveWorkspace={handleRemoveWorkspace}
      />
      <div
        className={styles.divider}
        data-split-divider=""
        onPointerDown={onListResizeStart}
        role="separator"
        aria-orientation="vertical"
      />
      <WorkspaceExplorerPane
        width={explorerWidth}
        workspace={activeWorkspace}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        filterQuery={filterQuery}
        onFilterQueryChange={setFilterQuery}
        searchResults={searchResults}
        searchLoading={searchLoading}
        dirCache={dirCache}
        expandedDirs={expandedDirs}
        loadingDirs={loadingDirs}
        activeFilePath={activeEntry?.path ?? null}
        activeGitPath={activeGitKey}
        gitStatus={gitStatus}
        gitLoading={gitLoading}
        memories={memories}
        memoriesLoading={memoriesLoading}
        onToggleDir={handleToggleDir}
        onSelectFile={(entry) => void openFileEntry(entry)}
        onSelectGitFile={(file) => void handleSelectGitFile(file)}
        onRefresh={handleRefreshWorkspace}
        onCreateFolder={handleCreateFolder}
      />
      <div
        className={styles.divider}
        data-split-divider=""
        onPointerDown={onExplorerResizeStart}
        role="separator"
        aria-orientation="vertical"
      />
      <WorkspaceFileStage
        workspace={activeWorkspace}
        activeEntry={activeEntry}
        fileText={fileText}
        fileLoading={fileLoading}
        fileError={fileError}
        isBinary={isBinary}
        gitDiff={gitDiff}
        gitDiffLoading={gitDiffLoading}
        viewKind={viewKind}
        onViewKindChange={setViewKind}
        fullscreen={fullscreen}
        onToggleFullscreen={() => setFullscreen((v) => !v)}
        onCloseFile={() => {
          setActiveEntry(null);
          setGitDiff(null);
          setActiveGitKey(null);
          setViewKind("file");
          setFullscreen(false);
        }}
        onCopyPath={handleCopyPath}
        onDownload={(p) => void handleDownload(p)}
        onRevealFolder={handleRevealFolder}
        quickEntries={dirCache["."] ?? []}
        onSelectFile={(entry) => void openFileEntry(entry)}
      />
    </div>
  );
}
