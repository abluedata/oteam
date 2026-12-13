import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  Info,
  MessageSquareText,
  RefreshCw,
} from "lucide-react";
import type {
  MobileV1Api,
  StandaloneWorkspaceGitDiff,
  StandaloneWorkspaceGitStatus,
  StandaloneWorkspaceItem,
} from "../api/mobileV1Api";
import type {
  StandaloneWorkspaceFileEntry,
  StandaloneWorkspaceGitFile,
} from "@dashboard/api/modules/workspaces";
import { tapHaptic } from "../native/capacitorBridge";
import shellStyles from "./MobileShell.module.less";
import extra from "./MobileV1Extra.module.less";

interface MobileWorkspacesTabProps {
  v1Api?: MobileV1Api;
  searchQuery: string;
  initialWorkspaceId?: string | null;
  onClearInitialWorkspace?: () => void;
  onOpenSessionsForWorkspace: (workspaceId: string) => void;
  onDetailVisibilityChange?: (open: boolean) => void;
}

function statusLabel(status: string): { text: string; tone: "warn" | "ok" | "danger" | "brand" } {
  switch (status) {
    case "modified":
      return { text: "修改", tone: "warn" };
    case "added":
      return { text: "新增", tone: "ok" };
    case "deleted":
      return { text: "删除", tone: "danger" };
    case "renamed":
      return { text: "重命名", tone: "brand" };
    case "untracked":
      return { text: "未跟踪", tone: "brand" };
    default:
      return { text: status || "变更", tone: "warn" };
  }
}

function diffLineKind(line: string): "add" | "del" | "hunk" | "meta" | "ctx" {
  if (line.startsWith("@@")) return "hunk";
  if (
    line.startsWith("diff --git") ||
    line.startsWith("index ") ||
    line.startsWith("--- ") ||
    line.startsWith("+++ ") ||
    line.startsWith("new file") ||
    line.startsWith("deleted file")
  ) {
    return "meta";
  }
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "ctx";
}

export function MobileWorkspacesTab({
  v1Api,
  searchQuery,
  initialWorkspaceId,
  onClearInitialWorkspace,
  onOpenSessionsForWorkspace,
  onDetailVisibilityChange,
}: MobileWorkspacesTabProps) {
  const [workspaces, setWorkspaces] = useState<StandaloneWorkspaceItem[]>([]);
  const [loading, setLoading] = useState(Boolean(v1Api));
  const [error, setError] = useState("");

  const [activeWs, setActiveWs] = useState<StandaloneWorkspaceItem | null>(null);
  const [subTab, setSubTab] = useState<"files" | "git">("files");
  const [dirPath, setDirPath] = useState(".");
  const [entries, setEntries] = useState<StandaloneWorkspaceFileEntry[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState("");
  const [activeFile, setActiveFile] =
    useState<StandaloneWorkspaceFileEntry | null>(null);
  const [fileText, setFileText] = useState("");
  const [fileBinary, setFileBinary] = useState(false);
  const [fileLoading, setFileLoading] = useState(false);

  const [gitStatus, setGitStatus] =
    useState<StandaloneWorkspaceGitStatus | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  const [gitError, setGitError] = useState("");
  const [activeGitFile, setActiveGitFile] =
    useState<StandaloneWorkspaceGitFile | null>(null);
  const [gitDiff, setGitDiff] = useState<StandaloneWorkspaceGitDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);

  const loadWorkspaces = async () => {
    if (!v1Api) return;
    setLoading(true);
    setError("");
    try {
      const res = await v1Api.listWorkspaces();
      setWorkspaces(res.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载工作区列表失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!v1Api) {
      setWorkspaces([]);
      setLoading(false);
      return;
    }
    void loadWorkspaces();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v1Api]);

  useEffect(() => {
    if (!initialWorkspaceId || workspaces.length === 0) return;
    const hit = workspaces.find((w) => w.id === initialWorkspaceId);
    if (hit) {
      openWorkspace(hit);
      onClearInitialWorkspace?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialWorkspaceId, workspaces]);

  useEffect(() => {
    onDetailVisibilityChange?.(Boolean(activeWs));
    return () => onDetailVisibilityChange?.(false);
  }, [activeWs, onDetailVisibilityChange]);

  const loadDir = async (wsId: string, path: string) => {
    if (!v1Api) return;
    setFilesLoading(true);
    setFilesError("");
    try {
      const res = await v1Api.listWorkspaceFiles(wsId, path);
      setEntries(res.entries ?? []);
      setDirPath(path);
    } catch (err) {
      setFilesError(err instanceof Error ? err.message : "加载目录失败");
    } finally {
      setFilesLoading(false);
    }
  };

  const loadGit = async (wsId: string) => {
    if (!v1Api) return;
    setGitLoading(true);
    setGitError("");
    try {
      const res = await v1Api.getWorkspaceGitStatus(wsId);
      setGitStatus(res);
    } catch (err) {
      setGitError(err instanceof Error ? err.message : "加载 Git 状态失败");
    } finally {
      setGitLoading(false);
    }
  };

  const openWorkspace = (ws: StandaloneWorkspaceItem) => {
    tapHaptic();
    setActiveWs(ws);
    setSubTab("files");
    setActiveFile(null);
    setActiveGitFile(null);
    setGitDiff(null);
    void loadDir(ws.id, ".");
    void loadGit(ws.id);
  };

  const openFile = async (entry: StandaloneWorkspaceFileEntry) => {
    if (!v1Api || !activeWs) return;
    if (entry.is_dir) {
      void loadDir(activeWs.id, entry.path);
      return;
    }
    setActiveFile(entry);
    setFileLoading(true);
    setFileText("");
    setFileBinary(false);
    try {
      const res = await v1Api.readWorkspaceFileText(activeWs.id, entry.path);
      setFileBinary(res.binary);
      setFileText(res.text);
    } catch (err) {
      setFileText(err instanceof Error ? err.message : "读取文件失败");
    } finally {
      setFileLoading(false);
    }
  };

  const openGitDiff = async (file: StandaloneWorkspaceGitFile) => {
    if (!v1Api || !activeWs) return;
    setActiveGitFile(file);
    setDiffLoading(true);
    setGitDiff(null);
    try {
      const res = await v1Api.getWorkspaceGitDiff(
        activeWs.id,
        file.path,
        file.staged,
      );
      setGitDiff(res);
    } catch (err) {
      setGitError(err instanceof Error ? err.message : "加载文件差异失败");
    } finally {
      setDiffLoading(false);
    }
  };

  const q = searchQuery.trim().toLowerCase();
  const filteredWorkspaces = useMemo(() => {
    if (!q) return workspaces;
    return workspaces.filter((w) =>
      `${w.name} ${w.display_path} ${w.branch ?? ""}`.toLowerCase().includes(q),
    );
  }, [q, workspaces]);

  if (!v1Api) {
    return (
      <div className={extra.sectionWrap}>
        <div className={extra.noticeBanner}>
          <Info size={16} />
          <div>
            <strong>账号登录后可浏览电脑端工作区文件与 Git 变更</strong>
            <br />
            当前为配对码直连模式，仅用于审批受控目标；切换为账号登录后，可直接查看代码目录与改动差异。
          </div>
        </div>
      </div>
    );
  }

  if (activeWs) {
    const parentDir =
      dirPath === "." || !dirPath.includes("/")
        ? "."
        : dirPath.slice(0, dirPath.lastIndexOf("/"));

    return (
      <div className={shellStyles.detailShell} data-testid="mobile-workspace-detail">
        <header className={shellStyles.detailHeader}>
          <button
            type="button"
            className={shellStyles.iconBtn}
            aria-label="返回工作区列表"
            onClick={() => {
              if (activeFile) {
                setActiveFile(null);
              } else if (activeGitFile) {
                setActiveGitFile(null);
                setGitDiff(null);
              } else {
                setActiveWs(null);
              }
            }}
          >
            <ArrowLeft size={20} />
          </button>
          <div className={shellStyles.detailTitleBox}>
            <strong>
              {activeFile?.name || activeGitFile?.path || activeWs.name}
            </strong>
            <span className={shellStyles.connectionLine} data-online={activeWs.exists}>
              {gitStatus?.branch || activeWs.branch || "本地目录"}
              {gitStatus?.files.length
                ? ` · 已改动 ${gitStatus.files.length} 个文件`
                : ""}
            </span>
          </div>
          <button
            type="button"
            className={extra.inlineBtn}
            onClick={() => {
              const id = activeWs.id;
              setActiveWs(null);
              onOpenSessionsForWorkspace(id);
            }}
          >
            <MessageSquareText size={13} />
            会话
          </button>
        </header>

        {!activeFile && !activeGitFile && (
          <div className={shellStyles.subTabs}>
            <button
              type="button"
              data-active={subTab === "files" || undefined}
              onClick={() => setSubTab("files")}
            >
              文件
            </button>
            <button
              type="button"
              data-active={subTab === "git" || undefined}
              onClick={() => setSubTab("git")}
            >
              Git 变更{gitStatus?.files.length ? ` (${gitStatus.files.length})` : ""}
            </button>
          </div>
        )}

        <div className={shellStyles.content}>
          <div className={extra.sectionWrap}>
            {activeFile ? (
              fileLoading ? (
                <div className={shellStyles.loadingPane}>读取文件内容…</div>
              ) : fileBinary ? (
                <div className={extra.noticeBanner}>
                  <Info size={16} />
                  <span>该文件为二进制内容，请在电脑端工作区查看。</span>
                </div>
              ) : (
                <pre className={extra.codeBox}>{fileText}</pre>
              )
            ) : activeGitFile ? (
              diffLoading ? (
                <div className={shellStyles.loadingPane}>加载文件差异…</div>
              ) : gitDiff?.binary ? (
                <div className={extra.noticeBanner}>
                  <Info size={16} />
                  <span>二进制文件变更无法文本预览。</span>
                </div>
              ) : (
                <div className={extra.diffBox} data-testid="mobile-git-diff-view">
                  {(gitDiff?.diff || "").split("\n").map((line, i) => (
                    <div
                      key={i}
                      className={extra.diffLine}
                      data-kind={diffLineKind(line)}
                    >
                      {line || " "}
                    </div>
                  ))}
                </div>
              )
            ) : subTab === "files" ? (
              <>
                {dirPath !== "." && (
                  <button
                    type="button"
                    className={extra.inlineBtn}
                    onClick={() => void loadDir(activeWs.id, parentDir)}
                  >
                    <ArrowLeft size={13} />
                    返回上一级 ({dirPath})
                  </button>
                )}
                {filesError && (
                  <div className={extra.errorBanner}>{filesError}</div>
                )}
                {filesLoading ? (
                  <div className={shellStyles.loadingPane}>加载目录…</div>
                ) : (
                  entries.map((entry) => (
                    <button
                      key={entry.path}
                      type="button"
                      className={extra.fileRow}
                      data-testid={`mobile-file-${entry.path}`}
                      onClick={() => void openFile(entry)}
                    >
                      {entry.is_dir ? (
                        <Folder size={16} className={shellStyles.brandIcon} />
                      ) : /\.(md|txt)$/i.test(entry.name) ? (
                        <FileText size={16} className={shellStyles.mutedIcon} />
                      ) : (
                        <FileCode2 size={16} className={shellStyles.mutedIcon} />
                      )}
                      <strong>{entry.name}</strong>
                    </button>
                  ))
                )}
              </>
            ) : (
              <>
                {gitError && <div className={extra.errorBanner}>{gitError}</div>}
                {gitLoading && !gitStatus ? (
                  <div className={shellStyles.loadingPane}>检查 Git 变更…</div>
                ) : !gitStatus?.is_repo ? (
                  <div className={shellStyles.emptyState}>
                    <GitBranch size={26} />
                    <p>当前目录不是 Git 仓库</p>
                  </div>
                ) : gitStatus.files.length === 0 ? (
                  <div className={shellStyles.emptyState}>
                    <GitBranch size={26} />
                    <p>暂无未提交改动</p>
                  </div>
                ) : (
                  gitStatus.files.map((file) => {
                    const badge = statusLabel(file.status);
                    return (
                      <button
                        key={`${file.staged ? "s" : "w"}:${file.path}`}
                        type="button"
                        className={extra.fileRow}
                        data-testid={`mobile-git-file-${file.path}`}
                        onClick={() => void openGitDiff(file)}
                      >
                        <span className={extra.tag} data-tone={badge.tone}>
                          {badge.text}
                        </span>
                        {file.staged && <span className={extra.tag}>已暂存</span>}
                        <strong>{file.path}</strong>
                      </button>
                    );
                  })
                )}
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={extra.sectionWrap} data-testid="mobile-workspaces-tab">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span className={shellStyles.sectionLabel} style={{ padding: 0 }}>
          已登记工作区 · {filteredWorkspaces.length}
        </span>
        <button
          type="button"
          className={extra.inlineBtn}
          onClick={() => void loadWorkspaces()}
        >
          <RefreshCw size={13} />
          刷新
        </button>
      </div>

      {error && <div className={extra.errorBanner}>{error}</div>}

      {loading && workspaces.length === 0 ? (
        <div className={shellStyles.loadingPane}>加载工作区…</div>
      ) : (
        filteredWorkspaces.map((ws) => (
          <button
            key={ws.id}
            type="button"
            className={extra.wsCard}
            data-testid={`mobile-workspace-card-${ws.id}`}
            onClick={() => openWorkspace(ws)}
          >
            <div className={extra.wsCardTop}>
              <span className={extra.wsCardTitle}>
                <FolderOpen size={17} className={shellStyles.brandIcon} />
                <span>{ws.name}</span>
              </span>
              <div className={extra.chipRow}>
                {ws.branch && (
                  <span className={extra.tag} data-tone="brand">
                    <GitBranch size={11} />
                    {ws.branch}
                  </span>
                )}
                {ws.changed_count > 0 && (
                  <span className={extra.tag} data-tone="warn">
                    改动 {ws.changed_count}
                  </span>
                )}
              </div>
            </div>
            <span className={extra.wsPath}>{ws.display_path || ws.root_path}</span>
          </button>
        ))
      )}
    </div>
  );
}
