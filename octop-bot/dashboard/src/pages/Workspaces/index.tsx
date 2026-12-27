import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { message } from "antd";
import {
  workspacesApi,
  type StandaloneWorkspaceFileEntry,
  type StandaloneWorkspaceGitStatus,
  type StandaloneWorkspaceItem,
  type StandaloneWorkspaceMemoryEntry,
} from "../../api/modules/workspaces";
import { useHorizontalResize } from "../../hooks/useHorizontalResize";
import { apiErrorMessage } from "../../utils/apiError";
import { copyText } from "../../utils/copyText";
import { useWorkspaceReader } from "./useWorkspaceReader";
import WorkspaceExplorerPane, {
  type ExplorerTabKey,
} from "./WorkspaceExplorerPane";
import WorkspaceFileStage from "./WorkspaceFileStage";
import WorkspaceListPane from "./WorkspaceListPane";
import {
  parseWorkspaceIdFromPath,
  WorkspaceRouteSync,
  type WorkspaceRoute,
} from "./WorkspaceRouteSync";
import {
  createEmptyWorkspaceSnapshot,
  type WorkspaceViewSnapshot,
} from "./workspaceCache";
import {
  affected,
  directoriesAfterChange,
  parentDirs,
  useWorkspaceDraftPaths,
  type TreeChange,
} from "./workspaceTreeChange";
import { useWorkspaceSearch } from "./useWorkspaceSearch";
import styles from "./index.module.less";

const LAST_WORKSPACE_KEY = "octop:standalone-workspace-id";

export default function WorkspacesPage({
  active = true,
}: {
  active?: boolean;
}) {
  return (
    <WorkspaceRouteSync>
      {(route) => <WorkspaceContent active={active} route={route} />}
    </WorkspaceRouteSync>
  );
}

function WorkspaceContent({
  active,
  route,
}: {
  active: boolean;
  route?: WorkspaceRoute;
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
  const requestedId = (active && route?.id) || selectedId;
  const activeWorkspace = useMemo(
    () =>
      workspaces.find((w) => w.id === requestedId) ??
      (listLoading ? null : workspaces[0] ?? null),
    [workspaces, requestedId, listLoading],
  );
  const effectiveWorkspaceId = activeWorkspace?.id ?? "";
  // A native directory picker can finish after the user has navigated away.
  const navigation = useMemo(
    () => ({ active, requestedId }),
    [active, requestedId],
  );
  const currentNavigation = useRef<typeof navigation | null>(null);
  useLayoutEffect(() => {
    currentNavigation.current = navigation;
    return () => {
      currentNavigation.current = null;
    };
  }, [navigation]);
  const selectWorkspace = useCallback(
    (id: string) => {
      setSelectedId(id);
      if (active && route && id !== route.id) route.select(id);
    },
    [active, route],
  );

  const {
    searchQuery: filterQuery,
    setSearchQuery: setFilterQuery,
    searchResults,
    searchLoading,
  } = useWorkspaceSearch(effectiveWorkspaceId);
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

  const reader = useWorkspaceReader(active ? activeWorkspace?.id : undefined);
  const { selection, setSelection } = reader;
  const [fullscreen, setFullscreen] = useState(false);

  const contextSeqRef = useRef(0);
  const currentContextIdRef = useRef<string | null>(null);
  const cacheByWorkspaceRef = useRef<Map<string, WorkspaceViewSnapshot>>(
    new Map(),
  );
  const latestStateRef = useRef<WorkspaceViewSnapshot>({
    ...createEmptyWorkspaceSnapshot(),
    cachedAt: 0,
  });
  latestStateRef.current = {
    activeTab,
    filterQuery,
    dirCache,
    expandedDirs,
    gitStatus,
    memories,
    selection,
    cachedAt:
      gitLoading || memoriesLoading || loadingDirs.size ? 0 : Date.now(),
  };

  const { dirtyPaths, onDirtyChange } =
    useWorkspaceDraftPaths(effectiveWorkspaceId);
  const listRequest = useRef<symbol | null>(null);
  const loadWorkspaces = useCallback(async () => {
    const request = Symbol();
    listRequest.current = request;
    setListLoading(true);
    try {
      const res = await workspacesApi.list();
      if (request !== listRequest.current) return;
      const items = res.items ?? [];
      setWorkspaces(items);
      return items;
    } catch (err) {
      if (request === listRequest.current)
        message.error(apiErrorMessage(err, "加载工作区列表失败"));
    } finally {
      if (request === listRequest.current) setListLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) void loadWorkspaces();
    else setListLoading(true);
    return () => {
      listRequest.current = null;
    };
  }, [active, loadWorkspaces]);

  useEffect(() => {
    if (!active || listLoading || !effectiveWorkspaceId) return;
    setSelectedId(effectiveWorkspaceId);
    if (route && route.id !== effectiveWorkspaceId)
      route.select(effectiveWorkspaceId, true);
    try {
      localStorage.setItem(LAST_WORKSPACE_KEY, effectiveWorkspaceId);
    } catch {
      // ignore storage quota errors
    }
  }, [active, effectiveWorkspaceId, listLoading, route]);

  const loadDirectory = useCallback(
    async (
      workspaceId: string,
      dirPath: string,
      seq = contextSeqRef.current,
    ) => {
      setLoadingDirs((prev) => new Set(prev).add(dirPath));
      try {
        const res = await workspacesApi.listFiles(workspaceId, dirPath);
        if (seq !== contextSeqRef.current) return;
        setDirCache((prev) => ({ ...prev, [dirPath]: res.entries ?? [] }));
      } catch (err) {
        if (seq === contextSeqRef.current) {
          message.error(apiErrorMessage(err, "读取目录失败"));
        }
      } finally {
        if (seq === contextSeqRef.current)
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
      setDirCache(snap.dirCache);
      setExpandedDirs(new Set(snap.expandedDirs));
      setGitStatus(snap.gitStatus);
      setMemories(snap.memories);
      setSelection(snap.selection);
    },
    [setFilterQuery, setSelection],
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

  useLayoutEffect(() => {
    if (!effectiveWorkspaceId) return;
    const prevId = currentContextIdRef.current;
    if (prevId && prevId !== effectiveWorkspaceId) {
      cacheByWorkspaceRef.current.set(prevId, latestStateRef.current);
    }
    currentContextIdRef.current = effectiveWorkspaceId;
    const seq = ++contextSeqRef.current;

    setLoadingDirs(new Set());
    setFullscreen(false);
    const cached = cacheByWorkspaceRef.current.get(effectiveWorkspaceId);
    if (cached) {
      applyWorkspaceSnapshot(cached);
      setGitLoading(false);
      setMemoriesLoading(false);
      const incomplete = !cached.cachedAt || !cached.dirCache["."];
      if (incomplete || Date.now() - cached.cachedAt > 15_000) {
        fetchWorkspaceContext(effectiveWorkspaceId, seq, !incomplete);
      }
      for (const dir of cached.expandedDirs) {
        if (!cached.dirCache[dir])
          void loadDirectory(effectiveWorkspaceId, dir, seq);
      }
      return;
    }

    applyWorkspaceSnapshot(createEmptyWorkspaceSnapshot());
    fetchWorkspaceContext(effectiveWorkspaceId, seq, false);
  }, [
    effectiveWorkspaceId,
    applyWorkspaceSnapshot,
    fetchWorkspaceContext,
    loadDirectory,
  ]);

  const handleToggleDir = useCallback(
    (dirPath: string) => {
      if (!activeWorkspace) return;
      setExpandedDirs((prev) => {
        const next = new Set(prev);
        if (next.has(dirPath)) {
          next.delete(dirPath);
        } else {
          next.add(dirPath);
          if (!dirCache[dirPath])
            void loadDirectory(activeWorkspace.id, dirPath);
        }
        return next;
      });
    },
    [activeWorkspace, dirCache, loadDirectory],
  );

  const handleAddWorkspace = useCallback(
    async (location: string, name?: string) => {
      try {
        const created = await workspacesApi.create({ location, name });
        message.success(`已添加工作区「${created.name}」`);
        const items = await loadWorkspaces();
        if (
          navigation.active &&
          currentNavigation.current === navigation &&
          items?.some((item) => item.id === created.id)
        ) {
          selectWorkspace(created.id);
        }
      } catch (err) {
        message.error(apiErrorMessage(err, "添加工作区失败"));
        throw err;
      }
    },
    [loadWorkspaces, selectWorkspace, navigation],
  );

  const handleRemoveWorkspace = useCallback(
    async (workspaceId: string) => {
      try {
        const result = await workspacesApi.remove(workspaceId);
        if (!result.deleted) throw new Error("移除工作区失败");
        if (currentContextIdRef.current === workspaceId)
          currentContextIdRef.current = null;
        setWorkspaces((items) =>
          items.filter((item) => item.id !== workspaceId),
        );
        cacheByWorkspaceRef.current.delete(workspaceId);
        message.success("已从工作区列表移除");
        await loadWorkspaces();
      } catch (err) {
        message.error(apiErrorMessage(err, "移除工作区失败"));
        throw err;
      }
    },
    [loadWorkspaces],
  );

  useEffect(() => {
    if (!active) setFullscreen(false);
    if (!active || !fullscreen) return;
    function escape(event: KeyboardEvent) {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.isComposing
      ) {
        setFullscreen(false);
      }
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [active, fullscreen]);

  function handleCopyPath(path: string) {
    void copyText(path).then((ok) => {
      if (ok) message.success("已复制路径");
    });
  }

  function handleRevealFolder(dirPath: string) {
    if (!activeWorkspace) return;
    setActiveTab("files");
    setFilterQuery("");
    if (dirPath === ".") return;
    const dirs = parentDirs(dirPath + "/");
    setExpandedDirs((prev) => new Set([...prev, ...dirs]));
    for (const dir of dirs) {
      if (!dirCache[dir]) void loadDirectory(activeWorkspace.id, dir);
    }
  }

  function closeFile() {
    setSelection(null);
    setFullscreen(false);
  }

  function handleRefreshWorkspace(change?: TreeChange) {
    if (!activeWorkspace) return;
    const dirs = directoriesAfterChange(expandedDirs, change ?? {});
    if (change) {
      setFilterQuery("");
      setExpandedDirs(dirs);
      setDirCache({});
      if (
        affected(reader.stage.activeEntry?.path ?? "", change.removed) ||
        affected(reader.stage.diffPath ?? "", change.removed)
      ) {
        closeFile();
      }
    } else {
      reader.refresh();
    }
    setLoadingDirs(new Set());
    const seq = ++contextSeqRef.current;
    fetchWorkspaceContext(activeWorkspace.id, seq);
    dirs.forEach((d) => void loadDirectory(activeWorkspace.id, d, seq));
  }

  return (
    <div
      className={`${styles.page} ${fullscreen ? styles.pageFullscreen : ""}`}
      data-testid="standalone-workspaces-page"
    >
      <WorkspaceListPane
        width={listWidth}
        workspaces={workspaces}
        loading={listLoading}
        selectedId={activeWorkspace?.id ?? selectedId}
        onSelect={selectWorkspace}
        onRefresh={loadWorkspaces}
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
        key={activeWorkspace?.id}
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
        activeFilePath={reader.stage.activeEntry?.path ?? null}
        activeGitPath={reader.gitKey}
        gitStatus={gitStatus}
        gitLoading={gitLoading}
        memories={memories}
        memoriesLoading={memoriesLoading}
        onToggleDir={handleToggleDir}
        onSelectFile={reader.openFile}
        onSelectGitFile={reader.openDiff}
        onRefresh={() => handleRefreshWorkspace()}
        dirtyPaths={dirtyPaths}
        onChange={handleRefreshWorkspace}
        onDownload={reader.download}
        canWrite={activeWorkspace?.can_write}
      />
      <div
        className={styles.divider}
        data-split-divider=""
        onPointerDown={onExplorerResizeStart}
        role="separator"
        aria-orientation="vertical"
      />
      <WorkspaceFileStage
        canWrite={activeWorkspace?.can_write}
        workspace={activeWorkspace}
        {...reader.stage}
        onDirtyChange={onDirtyChange}
        fullscreen={fullscreen}
        onToggleFullscreen={() => setFullscreen((v) => !v)}
        onCloseFile={closeFile}
        onCopyPath={handleCopyPath}
        onDownload={reader.download}
        onRevealFolder={handleRevealFolder}
        quickEntries={dirCache["."] ?? []}
        onSelectFile={reader.openFile}
      />
    </div>
  );
}
