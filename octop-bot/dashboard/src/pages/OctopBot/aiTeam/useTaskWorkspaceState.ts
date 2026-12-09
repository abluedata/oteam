import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { TreeDataNode } from "antd";
import {
  aiTeamApi,
  type AiTeamTaskFileEntry,
} from "../../../api/modules/octopBot";
import {
  loadCodeThemePreference,
  saveCodeThemePreference,
  type CodeThemePreference,
} from "../../../components/codePreviewThemes";
import { apiErrorMessage, parseApiError } from "../../../utils/apiError";
import { saveBlobAsFile } from "../../../utils/saveBlobAsFile";
import { splitFileLineAnchor } from "../../../utils/workspaceIoPath";
import {
  defaultPreviewMode,
  getPreviewKind,
  previewNeedsFillLayout,
} from "../../Agent/Workspace/components/FilePreview";
import {
  inspectHtmlPreview,
  type HtmlPreviewInspection,
} from "../../Agent/Workspace/components/htmlPreviewDoc";
import { getDocKind } from "../../Agent/Workspace/utils/docKind";
import { isProbablyText } from "../../Agent/Workspace/utils/fileKind";
import { getMediaKind } from "../../Agent/Workspace/utils/mediaKind";
import type { ToastFn } from "../TeamAndRoleModals";
import {
  inlineWorkspaceHtmlAssets,
  resolveRelativeWorkspacePath,
} from "./htmlAssetInliner";
import {
  buildWorkspaceBreadcrumbs,
  decodeUtf8IfText,
  fileBasename,
  hasKnownBinaryExt,
  isDirectoryPathHint,
  MAX_PROBED_TEXT_BYTES,
  parseWsTreeKey,
  readBlobBytes,
  wsTreeKey,
} from "./taskFileProbe";

function replaceTreeChildren(
  nodes: TreeDataNode[],
  targetKey: string,
  children: TreeDataNode[],
): TreeDataNode[] {
  return nodes.map((node) => {
    if (String(node.key) === targetKey) {
      return { ...node, children };
    }
    if (node.children) {
      return {
        ...node,
        children: replaceTreeChildren(node.children, targetKey, children),
      };
    }
    return node;
  });
}

export function useTaskWorkspaceState({
  groupId,
  teamId,
  visible,
  requestedPath = null,
  requestSeq = 0,
  refreshSeq = 0,
  toast,
  renderTreeTitle,
  renderRootTitle,
}: {
  groupId: string;
  teamId?: string | null;
  visible: boolean;
  requestedPath?: string | null;
  requestSeq?: number;
  refreshSeq?: number;
  toast?: ToastFn;
  renderTreeTitle: (entry: AiTeamTaskFileEntry) => ReactNode;
  renderRootTitle: () => ReactNode;
}) {
  const [currentDir, setCurrentDir] = useState<string>(".");
  const [dirEntries, setDirEntries] = useState<AiTeamTaskFileEntry[]>([]);
  const [dirLoading, setDirLoading] = useState(false);
  const [dirError, setDirError] = useState("");
  const [treeData, setTreeData] = useState<TreeDataNode[]>([]);
  const [treeLoading, setTreeLoading] = useState(false);
  const [expandedKeys, setExpandedKeys] = useState<string[]>([
    wsTreeKey(".", true),
  ]);

  const [activeFile, setActiveFile] = useState<string | null>(() => {
    if (!requestedPath) return null;
    const { path } = splitFileLineAnchor(requestedPath);
    return isDirectoryPathHint(path) ? null : requestedPath;
  });
  const [fileText, setFileText] = useState("");
  const [previewHtmlText, setPreviewHtmlText] = useState("");
  const [htmlInspection, setHtmlInspection] =
    useState<HtmlPreviewInspection | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState("");
  const [isBinaryFile, setIsBinaryFile] = useState(false);
  const [previewMode, setPreviewModeState] = useState(true);
  const userToggledModeRef = useRef(false);
  const [searchTrigger, setSearchTrigger] = useState(0);
  const [localRefreshSeq, setLocalRefreshSeq] = useState(0);
  const [codeTheme, setCodeTheme] = useState<CodeThemePreference>(() =>
    loadCodeThemePreference(),
  );

  const effectiveRefresh = refreshSeq + localRefreshSeq;

  const toTreeChildren = useCallback(
    (entries: AiTeamTaskFileEntry[]): TreeDataNode[] =>
      entries.map((entry) => ({
        key: wsTreeKey(entry.path, entry.is_dir),
        isLeaf: !entry.is_dir,
        title: renderTreeTitle(entry),
      })),
    [renderTreeTitle],
  );

  const parsedActive = useMemo(
    () => (activeFile ? splitFileLineAnchor(activeFile) : null),
    [activeFile],
  );
  const activePath = parsedActive?.path || null;
  const highlightRange = useMemo(
    () =>
      parsedActive?.startLine
        ? {
            startLine: parsedActive.startLine,
            endLine: parsedActive.endLine ?? parsedActive.startLine,
          }
        : null,
    [parsedActive],
  );

  useEffect(() => {
    setFileError("");
    setIsBinaryFile(false);
    setSearchTrigger(0);
    setPreviewHtmlText("");
    setHtmlInspection(null);
    userToggledModeRef.current = false;
    if (!requestedPath) {
      setActiveFile(null);
      setCurrentDir(".");
      return;
    }
    const { path, startLine } = splitFileLineAnchor(requestedPath);
    if (isDirectoryPathHint(path)) {
      const cleaned = path.trim().replace(/\/+$/, "") || ".";
      setActiveFile(null);
      setCurrentDir(cleaned);
      return;
    }
    setActiveFile(requestedPath);
    setPreviewModeState(startLine ? false : defaultPreviewMode(path));
  }, [groupId, requestedPath, requestSeq]);

  useEffect(() => {
    if (!visible || !groupId) return;
    let cancelled = false;
    setTreeLoading(true);
    void aiTeamApi
      .listTaskFiles(groupId, ".", teamId)
      .then((res) => {
        if (cancelled) return;
        setTreeData([
          {
            key: wsTreeKey(".", true),
            isLeaf: false,
            title: renderRootTitle(),
            children: toTreeChildren(res.entries || []),
          },
        ]);
      })
      .catch(() => {
        if (!cancelled) setTreeData([]);
      })
      .finally(() => {
        if (!cancelled) setTreeLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    visible,
    groupId,
    teamId,
    effectiveRefresh,
    renderRootTitle,
    toTreeChildren,
  ]);

  useEffect(() => {
    if (!visible || !groupId || activeFile !== null) return;
    let cancelled = false;
    setDirLoading(true);
    setDirError("");
    void aiTeamApi
      .listTaskFiles(groupId, currentDir, teamId)
      .then((res) => {
        if (cancelled) return;
        setDirEntries(res.entries || []);
        if (res.path && res.path !== currentDir) {
          setCurrentDir(res.path);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setDirEntries([]);
          setDirError(apiErrorMessage(err, "加载任务工作区目录失败"));
        }
      })
      .finally(() => {
        if (!cancelled) setDirLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, groupId, teamId, currentDir, activeFile, effectiveRefresh]);

  useEffect(() => {
    if (!visible || !activePath || isDirectoryPathHint(activePath)) {
      setFileText("");
      setPreviewHtmlText("");
      setHtmlInspection(null);
      setFileError("");
      setIsBinaryFile(false);
      setFileLoading(false);
      return;
    }
    if (getMediaKind(activePath) || getDocKind(activePath)) {
      setFileText("");
      setPreviewHtmlText("");
      setHtmlInspection(null);
      setFileError("");
      setIsBinaryFile(false);
      setFileLoading(false);
      return;
    }
    if (hasKnownBinaryExt(activePath)) {
      setFileText("");
      setPreviewHtmlText("");
      setHtmlInspection(null);
      setFileError("");
      setIsBinaryFile(true);
      setFileLoading(false);
      return;
    }
    let cancelled = false;
    setFileLoading(true);
    setFileError("");
    setIsBinaryFile(false);
    setFileText("");
    setPreviewHtmlText("");
    setHtmlInspection(null);
    void aiTeamApi
      .downloadTaskFile(groupId, activePath, true, teamId)
      .then(async (blob) => {
        if (!isProbablyText(activePath) && blob.size > MAX_PROBED_TEXT_BYTES) {
          return {
            decoded: null as string | null,
            inlined: "",
            inspection: null as HtmlPreviewInspection | null,
          };
        }
        const bytes = await readBlobBytes(blob);
        const decoded = decodeUtf8IfText(bytes);
        if (decoded === null || getPreviewKind(activePath) !== "html") {
          return {
            decoded,
            inlined: decoded ?? "",
            inspection: null as HtmlPreviewInspection | null,
          };
        }
        const inspection = inspectHtmlPreview(decoded);
        if (inspection.autoSourceMode) {
          return { decoded, inlined: decoded, inspection };
        }
        const inlined = await inlineWorkspaceHtmlAssets(
          decoded,
          activePath,
          (rel) => aiTeamApi.downloadTaskFile(groupId, rel, true, teamId),
        );
        return { decoded, inlined, inspection };
      })
      .then(({ decoded, inlined, inspection }) => {
        if (cancelled) return;
        if (decoded === null) {
          setIsBinaryFile(true);
          setFileText("");
          setPreviewHtmlText("");
          setHtmlInspection(null);
        } else {
          setIsBinaryFile(false);
          setFileText(decoded);
          setPreviewHtmlText(inlined);
          setHtmlInspection(inspection);
          if (inspection?.autoSourceMode && !userToggledModeRef.current) {
            setPreviewModeState(false);
          }
        }
      })
      .catch((err) => {
        if (cancelled) return;
        const parsed = parseApiError(err);
        if (parsed?.details?.is_dir) {
          const relDir =
            typeof parsed.details.rel_path === "string" &&
            parsed.details.rel_path
              ? parsed.details.rel_path
              : activePath;
          setActiveFile(null);
          setCurrentDir(relDir);
          return;
        }
        setFileError(
          apiErrorMessage(err, "无法打开该文件，可能不存在或超出工作区范围"),
        );
      })
      .finally(() => {
        if (!cancelled) setFileLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, groupId, teamId, activePath, effectiveRefresh]);

  const handleLoadTreeData = useCallback(
    async (node: TreeDataNode) => {
      const key = String(node.key);
      const { path, isDir } = parseWsTreeKey(key);
      if (!isDir) return;
      const res = await aiTeamApi.listTaskFiles(groupId, path, teamId);
      setTreeData((prev) =>
        replaceTreeChildren(prev, key, toTreeChildren(res.entries || [])),
      );
    },
    [groupId, teamId, toTreeChildren],
  );

  const navigateToDir = useCallback((dirPath: string) => {
    setActiveFile(null);
    setCurrentDir(dirPath || ".");
  }, []);

  const setPreviewMode = useCallback((next: boolean) => {
    userToggledModeRef.current = true;
    setPreviewModeState(next);
  }, []);

  const openEntryFile = useCallback((filePath: string) => {
    userToggledModeRef.current = false;
    setPreviewHtmlText("");
    setHtmlInspection(null);
    const { path, startLine } = splitFileLineAnchor(filePath);
    if (isDirectoryPathHint(path)) {
      setActiveFile(null);
      setCurrentDir(path.trim().replace(/\/+$/, "") || ".");
      return;
    }
    setPreviewModeState(startLine ? false : defaultPreviewMode(path));
    setSearchTrigger(0);
    setActiveFile(filePath);
  }, []);

  const handlePreviewNavigateLink = useCallback(
    (rawHref: string) => {
      if (!activePath) return;
      const resolved = resolveRelativeWorkspacePath(activePath, rawHref, {
        forNavigation: true,
      });
      if (!resolved) return;
      if (resolved === "." || isDirectoryPathHint(resolved)) {
        navigateToDir(resolved.replace(/\/+$/, "") || ".");
        return;
      }
      openEntryFile(resolved);
    },
    [activePath, navigateToDir, openEntryFile],
  );

  const handleDownload = useCallback(
    async (filePath: string) => {
      try {
        const blob = await aiTeamApi.downloadTaskFile(
          groupId,
          filePath,
          false,
          teamId,
        );
        await saveBlobAsFile(blob, fileBasename(filePath));
        toast?.(`已下载 ${fileBasename(filePath)}`, "success");
      } catch (err) {
        toast?.(apiErrorMessage(err, "下载文件失败"), "error");
      }
    },
    [groupId, teamId, toast],
  );

  const handleCopyPath = useCallback(
    async (filePath: string) => {
      try {
        await navigator.clipboard?.writeText(filePath);
        toast?.("已复制文件路径", "success");
      } catch {
        toast?.("复制路径失败", "warn");
      }
    },
    [toast],
  );

  const handleChangeCodeTheme = useCallback((next: CodeThemePreference) => {
    setCodeTheme(next);
    saveCodeThemePreference(next);
  }, []);

  const fetchUrl = activePath
    ? aiTeamApi.taskFileUrl(groupId, activePath, true, teamId)
    : undefined;
  const mediaKind = activePath ? getMediaKind(activePath) : null;
  const docKind = activePath ? getDocKind(activePath) : null;
  const previewKind = activePath ? getPreviewKind(activePath) : null;
  const isMediaOrDoc = Boolean(mediaKind || docKind);
  const hasRichPreview = Boolean(activePath && !isBinaryFile && previewKind);
  const useCodePreview = Boolean(
    activePath &&
      !isMediaOrDoc &&
      !isBinaryFile &&
      !fileLoading &&
      !fileError &&
      (!hasRichPreview || !previewMode),
  );
  const needsFillBody = Boolean(
    activePath &&
      !fileError &&
      !fileLoading &&
      !isBinaryFile &&
      (useCodePreview ||
        docKind !== null ||
        (previewMode && previewNeedsFillLayout(previewKind))),
  );
  const selectedTreeKey = activePath
    ? wsTreeKey(activePath, false)
    : wsTreeKey(currentDir, true);
  const breadcrumbs = useMemo(
    () =>
      buildWorkspaceBreadcrumbs(activePath ?? currentDir, activePath === null),
    [activePath, currentDir],
  );
  const lineTagLabel = highlightRange
    ? highlightRange.endLine > highlightRange.startLine
      ? `L${highlightRange.startLine}-L${highlightRange.endLine}`
      : `L${highlightRange.startLine}`
    : "";

  return {
    currentDir,
    dirEntries,
    dirLoading,
    dirError,
    treeData,
    treeLoading,
    expandedKeys,
    setExpandedKeys,
    activePath,
    highlightRange,
    fileText,
    previewHtmlText,
    htmlInspection,
    fileLoading,
    fileError,
    isBinaryFile,
    previewMode,
    setPreviewMode,
    searchTrigger,
    setSearchTrigger,
    setLocalRefreshSeq,
    effectiveRefresh,
    codeTheme,
    handleChangeCodeTheme,
    handleLoadTreeData,
    navigateToDir,
    openEntryFile,
    handlePreviewNavigateLink,
    handleDownload,
    handleCopyPath,
    fetchUrl,
    previewKind,
    hasRichPreview,
    useCodePreview,
    needsFillBody,
    selectedTreeKey,
    breadcrumbs,
    lineTagLabel,
  };
}
