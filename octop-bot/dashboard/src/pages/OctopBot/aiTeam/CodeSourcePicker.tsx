import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AutoComplete,
  Button,
  Checkbox,
  Drawer,
  Input,
  Popconfirm,
  Popover,
  Space,
  Tooltip,
} from "antd";
import {
  Check,
  ChevronDown,
  Folder,
  FolderGit2,
  GitBranch,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  aiTeamApi,
  type AiTeamCodeSource,
  type AiTeamCodeSourceCapabilities,
  type AiTeamCodeSourceProbeResult,
  type AiTeamCodeSourceType,
  type AiTeamTaskCodeBinding,
} from "../../../api/modules/octopBot";
import { useIsMobile } from "../../../hooks/useIsMobile";
import { getDesktopBridge, isDesktopShell } from "../../../utils/desktopBridge";
import RootDirSelect from "../../Experts/components/RootDirSelect";
import { fetchFilesystemDefaults } from "../../Experts/components/agentBackendForm";
import { HOST_FS_ROOT } from "../../Experts/components/rootDirTree";
import type { ToastFn } from "../TeamAndRoleModals";
import styles from "./CodeSourcePicker.module.less";

export interface CodeSourceSelection {
  source_id: string;
  branch: string;
  subdirectory: string;
}

const CODE_INTENT_RE =
  /修复|修\s*bug|开发|实现|重构|接口|组件|前端|后端|代码|仓库|分支|单元测试|报错|排查|脚本|提测|合并请求|\bbug\b|\bfix\b|\bapi\b|\bpr\b/i;

export function looksLikeCodeTask(text: string): boolean {
  const clean = text.trim();
  return clean.length >= 4 && CODE_INTENT_RE.test(clean);
}

function sourceTypeLabel(
  type: AiTeamCodeSourceType,
  t: (k: string, d: string) => string,
): string {
  if (type === "local_dir") return t("aiTeamCode.typeLocal", "当前电脑目录");
  if (type === "server_dir")
    return t("aiTeamCode.typeServer", "Oteam 服务器目录");
  return t("aiTeamCode.typeGit", "Git 仓库");
}

function safeLocationDisplay(
  type: AiTeamCodeSourceType,
  rawDisplay: string,
  isAdmin: boolean,
): string {
  if (type === "server_dir" && !isAdmin) {
    return "Oteam 服务器目录";
  }
  return rawDisplay;
}

function SourceIcon({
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

/* ── Slide-out Drawer: Create / Edit Reusable Team Code Project ─────────── */

export function CodeSourceDrawer({
  open,
  editing,
  activeTeamId,
  capabilities,
  onClose,
  onSaved,
  onDeleted,
  toast,
}: {
  open: boolean;
  editing: AiTeamCodeSource | null;
  activeTeamId?: string | null;
  capabilities: AiTeamCodeSourceCapabilities;
  onClose: () => void;
  onSaved: (saved: AiTeamCodeSource) => void;
  onDeleted?: (sourceId: string) => void;
  toast: ToastFn;
}) {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const desktop = isDesktopShell();
  const canLocalDir = desktop;
  const canServerDir = capabilities.can_browse_server_dir;

  const defaultSourceType: AiTeamCodeSourceType = desktop ? "local_dir" : "git";

  const [sourceType, setSourceType] =
    useState<AiTeamCodeSourceType>(defaultSourceType);
  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  const [defaultBranch, setDefaultBranch] = useState("");
  const [subdirectory, setSubdirectory] = useState("");
  const [credential, setCredential] = useState("");
  const [clearCredential, setClearCredential] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] =
    useState<AiTeamCodeSourceProbeResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [browseRoots, setBrowseRoots] = useState<string[]>([HOST_FS_ROOT]);
  const [pickingNative, setPickingNative] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setSourceType(editing.source_type);
      setName(editing.name);
      setLocation(editing.location || "");
      setDefaultBranch(editing.default_branch || "");
      setSubdirectory(editing.subdirectory || "");
      setCredential("");
      setClearCredential(false);
      setProbeResult(null);
    } else {
      setSourceType(defaultSourceType);
      setName("");
      setLocation("");
      setDefaultBranch("");
      setSubdirectory("");
      setCredential("");
      setClearCredential(false);
      setProbeResult(null);
    }
  }, [open, editing, defaultSourceType]);

  useEffect(() => {
    if (!open || sourceType !== "server_dir") return;
    let cancelled = false;
    fetchFilesystemDefaults()
      .then((defaults) => {
        if (cancelled) return;
        const roots = defaults.browse_roots?.length
          ? defaults.browse_roots
          : [defaults.tree_root || HOST_FS_ROOT];
        setBrowseRoots(roots);
      })
      .catch(() => {
        if (!cancelled) setBrowseRoots([HOST_FS_ROOT]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, sourceType]);

  const runProbe = useCallback(
    async (override?: {
      location?: string;
      type?: AiTeamCodeSourceType;
      sub?: string;
    }) => {
      const targetType = override?.type ?? sourceType;
      const targetLoc = (override?.location ?? location).trim();
      const targetSub = (override?.sub ?? subdirectory).trim();
      if (!targetLoc && !editing) {
        toast(
          targetType === "git"
            ? t("aiTeamCode.enterGitUrlFirst", "请先填写 Git 仓库地址")
            : t("aiTeamCode.selectDirFirst", "请先选择项目代码文件夹"),
          "warn",
        );
        return;
      }
      setProbing(true);
      try {
        const res = await aiTeamApi.probeCodeSource({
          source_id: editing && !targetLoc ? editing.source_id : undefined,
          source_type: targetType,
          location: targetLoc,
          subdirectory: targetSub,
          credential: targetType === "git" ? credential.trim() : "",
        });
        setProbeResult(res);
        if (res.ok) {
          if (!name.trim() && res.suggested_name) {
            setName(res.suggested_name);
          }
          if (!defaultBranch.trim() && res.default_branch) {
            setDefaultBranch(res.default_branch);
          }
        }
      } catch (err) {
        setProbeResult({
          ok: false,
          source_type: targetType,
          is_git_repo: targetType === "git",
          suggested_name: "",
          default_branch: "",
          branches: [],
          head_commit: "",
          dirty_files: 0,
          top_entries: [],
          message:
            err instanceof Error ? err.message : "检测失败，请检查地址和权限",
        });
      } finally {
        setProbing(false);
      }
    },
    [
      sourceType,
      location,
      subdirectory,
      editing,
      credential,
      name,
      defaultBranch,
      t,
      toast,
    ],
  );

  const handleNativeFolderPick = async () => {
    const bridge = getDesktopBridge();
    if (!bridge?.openDirectoryPicker) return;
    setPickingNative(true);
    try {
      const picked = await bridge.openDirectoryPicker();
      if (picked) {
        setLocation(picked);
        setProbeResult(null);
        void runProbe({ location: picked, type: "local_dir" });
      }
    } catch (err) {
      toast(
        err instanceof Error ? err.message : "打开系统文件夹选择器失败",
        "error",
      );
    } finally {
      setPickingNative(false);
    }
  };

  const handleSave = async () => {
    const cleanLoc = location.trim();
    if (!cleanLoc && !editing) {
      toast(
        sourceType === "git"
          ? t("aiTeamCode.enterGitUrlFirst", "请先填写 Git 仓库地址")
          : t("aiTeamCode.selectDirFirst", "请先选择项目代码文件夹"),
        "warn",
      );
      return;
    }
    setSaving(true);
    try {
      let saved: AiTeamCodeSource;
      if (editing) {
        saved = await aiTeamApi.updateCodeSource(editing.source_id, {
          name: name.trim() || undefined,
          location: cleanLoc || undefined,
          default_branch: defaultBranch.trim(),
          subdirectory: subdirectory.trim(),
          credential:
            sourceType === "git" && credential.trim()
              ? credential.trim()
              : undefined,
          clear_credential: sourceType === "git" ? clearCredential : false,
        });
        toast(`已更新代码项目「${saved.name}」`, "success");
      } else {
        saved = await aiTeamApi.createCodeSource({
          name: name.trim(),
          source_type: sourceType,
          location: cleanLoc,
          default_branch: defaultBranch.trim(),
          subdirectory: subdirectory.trim(),
          credential: sourceType === "git" ? credential.trim() : "",
          team_id: activeTeamId || undefined,
        });
        toast(`已添加代码项目「${saved.name}」，下次发任务可直接选`, "success");
      }
      onSaved(saved);
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "保存代码项目失败", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!editing) return;
    setDeleting(true);
    try {
      await aiTeamApi.deleteCodeSource(editing.source_id);
      toast(`已删除代码项目「${editing.name}」`, "success");
      onDeleted?.(editing.source_id);
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "删除失败", "error");
    } finally {
      setDeleting(false);
    }
  };

  const branchOptions = useMemo(
    () =>
      (probeResult?.branches ?? []).map((b) => ({
        value: b,
        label: b === probeResult?.default_branch ? `${b}（默认）` : b,
      })),
    [probeResult],
  );

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={mobile ? "100%" : 460}
      zIndex={1060}
      destroyOnClose={false}
      title={
        editing
          ? t("aiTeamCode.editDrawerTitle", "编辑代码项目")
          : t("aiTeamCode.createDrawerTitle", "添加代码项目")
      }
      footer={
        <div
          className={styles.drawerFooter}
          style={mobile ? { flexWrap: "wrap" } : undefined}
        >
          <div>
            {editing && editing.can_manage && (
              <Popconfirm
                title={`确定删除「${editing.name}」？`}
                description="不会删除实际代码文件，已创建任务的历史记录也会保留。"
                okText="删除"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={() => void handleDelete()}
              >
                <Button danger icon={<Trash2 size={14} />} loading={deleting}>
                  删除
                </Button>
              </Popconfirm>
            )}
          </div>
          <Space>
            <Button onClick={onClose} disabled={saving || deleting}>
              取消
            </Button>
            <Button
              type="primary"
              loading={saving}
              disabled={deleting}
              onClick={() => void handleSave()}
            >
              {editing ? "保存修改" : "添加并关联"}
            </Button>
          </Space>
        </div>
      }
    >
      <Space direction="vertical" style={{ width: "100%" }} size={14}>
        <Alert
          type="info"
          showIcon
          message="当前任务仅会读取代码结构和所选分支，用于分析并生成修改建议；不会修改仓库、提交代码或推送分支。"
        />

        {!editing && (
          <div>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
              代码来源
            </div>
            <div
              className={styles.typeGrid}
              role="radiogroup"
              aria-label="代码来源类型"
            >
              <button
                type="button"
                role="radio"
                aria-checked={sourceType === "git"}
                className={`${styles.typeCard} ${
                  sourceType === "git" ? styles.typeCardActive : ""
                }`}
                onClick={() => {
                  setSourceType("git");
                  setLocation("");
                  setProbeResult(null);
                }}
              >
                <span className={styles.typeCardTitle}>
                  <GitBranch size={14} /> Git 仓库
                </span>
                <span className={styles.typeCardDesc}>
                  团队多人网页协作首选，支持自动获取分支
                </span>
              </button>

              {canLocalDir && (
                <button
                  type="button"
                  role="radio"
                  aria-checked={sourceType === "local_dir"}
                  className={`${styles.typeCard} ${
                    sourceType === "local_dir" ? styles.typeCardActive : ""
                  }`}
                  onClick={() => {
                    setSourceType("local_dir");
                    setLocation("");
                    setProbeResult(null);
                  }}
                >
                  <span className={styles.typeCardTitle}>
                    <Folder size={14} /> 当前电脑目录
                  </span>
                  <span className={styles.typeCardDesc}>
                    选择这台电脑上的代码，仅当前设备可用
                  </span>
                </button>
              )}

              {canServerDir && (
                <button
                  type="button"
                  role="radio"
                  aria-checked={sourceType === "server_dir"}
                  className={`${styles.typeCard} ${
                    sourceType === "server_dir" ? styles.typeCardActive : ""
                  }`}
                  onClick={() => {
                    setSourceType("server_dir");
                    setLocation("");
                    setProbeResult(null);
                  }}
                >
                  <span className={styles.typeCardTitle}>
                    <Server size={14} /> Oteam 服务器目录
                  </span>
                  <span className={styles.typeCardDesc}>
                    仅管理员可配置，成员只看到项目名称
                  </span>
                </button>
              )}
            </div>
          </div>
        )}

        {sourceType === "git" ? (
          <>
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                Git 仓库地址
              </div>
              <Space.Compact style={{ width: "100%" }}>
                <Input
                  placeholder="https://github.com/org/repo.git 或 git@host:org/repo.git"
                  value={location}
                  onChange={(e) => {
                    setLocation(e.target.value);
                    setProbeResult(null);
                  }}
                />
                <Button
                  icon={<RefreshCw size={13} />}
                  loading={probing}
                  onClick={() => void runProbe()}
                >
                  验证仓库
                </Button>
              </Space.Compact>
              <div
                style={{
                  fontSize: 11.5,
                  color: "var(--fn-text-tertiary)",
                  marginTop: 4,
                }}
              >
                请不要在地址里直接写入账号、密码或访问令牌。
              </div>
            </div>

            <div>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                私有 HTTPS 仓库访问令牌（选填）
              </div>
              <Input.Password
                placeholder={
                  editing?.has_credential
                    ? "已保存访问令牌；留空表示不更换"
                    : "粘贴 Git 服务生成的访问令牌"
                }
                disabled={clearCredential}
                value={credential}
                onChange={(e) => setCredential(e.target.value)}
              />
              <div
                style={{
                  fontSize: 11.5,
                  color: "var(--fn-text-tertiary)",
                  marginTop: 4,
                }}
              >
                仅用于读取此仓库。SSH 地址使用运行环境已配置的 SSH
                密钥，此处令牌不生效。
              </div>
              {editing?.has_credential && (
                <div style={{ marginTop: 6 }}>
                  <Checkbox
                    checked={clearCredential}
                    onChange={(e) => {
                      setClearCredential(e.target.checked);
                      if (e.target.checked) setCredential("");
                    }}
                  >
                    清除已保存的访问令牌
                  </Checkbox>
                </div>
              )}
            </div>
          </>
        ) : (
          <div>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
              {sourceType === "server_dir"
                ? "选择 Oteam 服务器目录"
                : "选择当前电脑的代码文件夹"}
            </div>
            {sourceType === "local_dir" && desktop ? (
              <Space direction="vertical" style={{ width: "100%" }} size={6}>
                <Space.Compact style={{ width: "100%" }}>
                  <Input
                    readOnly
                    placeholder="点击右侧按钮打开系统文件夹窗口"
                    value={location}
                  />
                  <Button
                    type="primary"
                    ghost
                    icon={<Folder size={14} />}
                    loading={pickingNative}
                    onClick={() => void handleNativeFolderPick()}
                  >
                    选择文件夹
                  </Button>
                </Space.Compact>
                {location && (
                  <Button
                    size="small"
                    icon={<RefreshCw size={12} />}
                    loading={probing}
                    onClick={() => void runProbe()}
                  >
                    重新检测目录与分支
                  </Button>
                )}
              </Space>
            ) : (
              <Space direction="vertical" style={{ width: "100%" }} size={6}>
                <RootDirSelect
                  value={location || undefined}
                  treeRoots={browseRoots}
                  manage={false}
                  placeholder="浏览并选择 Oteam 服务器上的代码文件夹"
                  onChange={(nextPath) => {
                    setLocation(nextPath);
                    setProbeResult(null);
                    void runProbe({ location: nextPath, type: sourceType });
                  }}
                />
                <div style={{ display: "flex", gap: 6 }}>
                  <Input
                    size="small"
                    placeholder="也可粘贴服务器目录路径后点右侧检测"
                    value={location}
                    onChange={(e) => {
                      setLocation(e.target.value);
                      setProbeResult(null);
                    }}
                  />
                  <Button
                    size="small"
                    icon={<RefreshCw size={12} />}
                    loading={probing}
                    onClick={() => void runProbe()}
                  >
                    检测目录
                  </Button>
                </div>
              </Space>
            )}
          </div>
        )}

        {probeResult && (
          <div
            className={`${styles.probeBox} ${
              probeResult.ok ? styles.probeOk : styles.probeErr
            }`}
            data-testid="code-source-probe-result"
          >
            <div style={{ fontWeight: 600 }}>{probeResult.message}</div>
            {probeResult.head_commit && (
              <div style={{ fontSize: 11.5, opacity: 0.8 }}>
                当前基线提交：{probeResult.head_commit}
              </div>
            )}
            {probeResult.top_entries.length > 0 && (
              <div className={styles.topEntries}>
                {probeResult.top_entries.slice(0, 8).map((entry) => (
                  <span key={entry} className={styles.entryPill}>
                    {entry}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        <div>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
            项目名称（可选）
          </div>
          <Input
            placeholder="留空自动按仓库或文件夹名生成，如：会员积分后端"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
          />
        </div>

        {(sourceType === "git" ||
          probeResult?.is_git_repo ||
          Boolean(defaultBranch)) && (
          <div>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
              默认分析分支（可选）
            </div>
            <AutoComplete
              style={{ width: "100%" }}
              value={defaultBranch}
              options={branchOptions}
              onChange={(val) => setDefaultBranch(val)}
              placeholder="如 main、develop；点「验证仓库」可自动获取"
            />
          </div>
        )}

        <div>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
            分析范围（子目录，可选）
          </div>
          <Input
            placeholder="大仓库可缩小范围，例如：octop-bot 或 apps/web"
            value={subdirectory}
            onChange={(e) => setSubdirectory(e.target.value)}
            maxLength={240}
          />
        </div>
      </Space>
    </Drawer>
  );
}

/* ── Compact Inline Chip + Popover Picker ───────────────────────────────── */

export function CodeSourcePicker({
  activeTeamId,
  value,
  boundSummary,
  sources: externalSources,
  onSourcesChanged,
  onChange,
  allowQuickClear = true,
  confirmUnbind = false,
  disabled = false,
  compact = false,
  placeholderLabel = "关联代码项目",
  openSignal = 0,
  toast,
}: {
  activeTeamId?: string | null;
  value: CodeSourceSelection | null;
  boundSummary?: AiTeamTaskCodeBinding | null;
  sources?: AiTeamCodeSource[];
  onSourcesChanged?: (items: AiTeamCodeSource[]) => void;
  onChange: (next: CodeSourceSelection | null) => void | Promise<void>;
  allowQuickClear?: boolean;
  confirmUnbind?: boolean;
  disabled?: boolean;
  compact?: boolean;
  placeholderLabel?: string;
  openSignal?: number;
  toast: ToastFn;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<AiTeamCodeSource[]>(externalSources ?? []);
  const [capabilities, setCapabilities] =
    useState<AiTeamCodeSourceCapabilities>({
      is_admin: false,
      in_container: false,
      git_available: true,
      can_browse_server_dir: false,
    });
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingSource, setEditingSource] = useState<AiTeamCodeSource | null>(
    null,
  );
  const [branchOptions, setBranchOptions] = useState<string[]>([]);
  const [loadingBranches, setLoadingBranches] = useState(false);
  const [branchDraft, setBranchDraft] = useState("");
  const [subDraft, setSubDraft] = useState("");
  const loadedTeamRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (externalSources) {
      setItems(externalSources);
    }
  }, [externalSources]);

  const fetchSources = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await aiTeamApi.codeSources(activeTeamId);
      setItems(res.items ?? []);
      if (res.capabilities) setCapabilities(res.capabilities);
      onSourcesChanged?.(res.items ?? []);
      loadedTeamRef.current = activeTeamId;
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "代码项目加载失败，请重试",
      );
    } finally {
      setLoading(false);
    }
  }, [activeTeamId, onSourcesChanged]);

  useEffect(() => {
    if (openSignal > 0 && !disabled) {
      setOpen(true);
    }
  }, [openSignal, disabled]);

  useEffect(() => {
    if (!open) {
      setApplyError(null);
      return;
    }
    if (loadedTeamRef.current !== activeTeamId || items.length === 0) {
      void fetchSources();
    }
  }, [open, activeTeamId, fetchSources, items.length]);

  const activeSource = useMemo(() => {
    if (!value?.source_id) return null;
    return items.find((item) => item.source_id === value.source_id) ?? null;
  }, [items, value?.source_id]);

  const committedBranch =
    value?.branch ?? boundSummary?.branch ?? activeSource?.default_branch ?? "";
  const committedSub =
    value?.subdirectory ??
    boundSummary?.subdirectory ??
    activeSource?.subdirectory ??
    "";

  useEffect(() => {
    setBranchDraft(committedBranch);
    setSubDraft(committedSub);
    setBranchOptions([]);
  }, [value?.source_id, committedBranch, committedSub]);

  const overridesDirty =
    branchDraft.trim() !== committedBranch.trim() ||
    subDraft.trim() !== committedSub.trim();

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter((s) => {
      const displayLoc = safeLocationDisplay(
        s.source_type,
        s.location_display,
        capabilities.is_admin,
      );
      return (
        s.name.toLowerCase().includes(q) ||
        displayLoc.toLowerCase().includes(q) ||
        s.default_branch.toLowerCase().includes(q)
      );
    });
  }, [items, search, capabilities.is_admin]);

  const recentItems = useMemo(
    () => filteredItems.filter((s) => s.last_used_at > 0).slice(0, 3),
    [filteredItems],
  );
  const recentIds = useMemo(
    () => new Set(recentItems.map((s) => s.source_id)),
    [recentItems],
  );
  const otherItems = useMemo(
    () => filteredItems.filter((s) => !recentIds.has(s.source_id)),
    [filteredItems, recentIds],
  );

  const commitChange = async (next: CodeSourceSelection | null) => {
    setApplying(true);
    setApplyError(null);
    try {
      await onChange(next);
      setOpen(false);
    } catch (err) {
      setApplyError(
        err instanceof Error ? err.message : "保存代码项目关联失败，请重试",
      );
    } finally {
      setApplying(false);
    }
  };

  const handleSelectSource = (src: AiTeamCodeSource) => {
    if (applying) return;
    void commitChange({
      source_id: src.source_id,
      branch: src.default_branch || "",
      subdirectory: src.subdirectory || "",
    });
  };

  const handleApplyOverrides = () => {
    if (!value?.source_id || applying || !overridesDirty) return;
    void commitChange({
      source_id: value.source_id,
      branch: branchDraft.trim(),
      subdirectory: subDraft.trim(),
    });
  };

  const handleLoadBranches = async () => {
    if (!value?.source_id) return;
    setLoadingBranches(true);
    try {
      const res = await aiTeamApi.probeCodeSource({
        source_id: value.source_id,
      });
      if (res.ok && res.branches.length > 0) {
        setBranchOptions(res.branches);
        if (!branchDraft.trim() && res.default_branch) {
          setBranchDraft(res.default_branch);
        }
      } else {
        toast(res.message || "未获取到分支列表", "warn");
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "获取分支列表失败", "error");
    } finally {
      setLoadingBranches(false);
    }
  };

  const displayName = activeSource?.name || boundSummary?.name || "";
  const displayType: AiTeamCodeSourceType =
    activeSource?.source_type || boundSummary?.source_type || "git";
  const displayBranch = committedBranch;
  const displaySub = committedSub;
  const displayLocation = safeLocationDisplay(
    displayType,
    activeSource?.location_display || boundSummary?.location_display || "",
    capabilities.is_admin,
  );
  const isBound = Boolean(value?.source_id || boundSummary?.source_id);

  const renderSourceRow = (src: AiTeamCodeSource) => {
    const selected = value?.source_id === src.source_id;
    const rowDisplayLoc = safeLocationDisplay(
      src.source_type,
      src.location_display,
      capabilities.is_admin,
    );
    return (
      <div
        key={src.source_id}
        role="option"
        aria-selected={selected}
        tabIndex={0}
        className={`${styles.sourceRow} ${
          selected ? styles.sourceRowActive : ""
        }`}
        onClick={() => handleSelectSource(src)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleSelectSource(src);
          }
        }}
      >
        <span className={styles.sourceIcon}>
          <SourceIcon type={src.source_type} size={14} />
        </span>
        <span className={styles.sourceMeta}>
          <span className={styles.sourceTitleLine}>
            <span className={styles.sourceName}>{src.name}</span>
            <span className={styles.sourceKindPill}>
              {sourceTypeLabel(src.source_type, t)}
            </span>
            {src.default_branch && (
              <span className={styles.sourceKindPill}>
                {src.default_branch}
              </span>
            )}
          </span>
          <span className={styles.sourceSubLine} title={rowDisplayLoc}>
            {rowDisplayLoc}
            {src.subdirectory ? ` · /${src.subdirectory}` : ""}
          </span>
        </span>
        {selected && <Check size={14} color="var(--fn-color-brand, #4f46e5)" />}
        {src.can_manage && (
          <button
            type="button"
            className={styles.rowEditBtn}
            aria-label={`编辑 ${src.name}`}
            title="编辑代码项目"
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
              setEditingSource(src);
              setDrawerOpen(true);
            }}
          >
            <Pencil size={12} />
          </button>
        )}
      </div>
    );
  };

  const tooltipText = isBound
    ? [
        `代码项目：${displayName}`,
        displayLocation,
        displayBranch ? `分支：${displayBranch}` : "",
        displaySub ? `分析范围：${displaySub}` : "",
        boundSummary?.sync_message || "",
      ]
        .filter(Boolean)
        .join("；")
    : "关联代码项目后，AI 可读取仓库结构与目标分支（只读分析）";

  return (
    <>
      <Popover
        trigger="click"
        placement="bottomLeft"
        destroyOnHidden
        open={open}
        onOpenChange={(next) => {
          if (disabled || applying) return;
          setOpen(next);
        }}
        zIndex={1040}
        content={
          <div className={styles.popoverBody} data-testid="code-source-popover">
            <div className={styles.popoverHead}>
              <span className={styles.popoverTitle}>
                {applying ? "保存中…" : "选择项目代码地址"}
              </span>
              {isBound &&
                (confirmUnbind ? (
                  <Popconfirm
                    title="取消关联当前代码项目？"
                    description="解除后，后续起草或改稿将不再读取该仓库上下文。"
                    okText="取消关联"
                    cancelText="保留"
                    onConfirm={() => void commitChange(null)}
                  >
                    <Button
                      type="link"
                      size="small"
                      danger
                      disabled={applying}
                      style={{ padding: 0, height: "auto", fontSize: 12 }}
                    >
                      取消关联
                    </Button>
                  </Popconfirm>
                ) : (
                  <Button
                    type="link"
                    size="small"
                    disabled={applying}
                    style={{ padding: 0, height: "auto", fontSize: 12 }}
                    onClick={() => void commitChange(null)}
                  >
                    暂不关联
                  </Button>
                ))}
            </div>

            {applyError && (
              <Alert
                type="error"
                showIcon
                message={applyError}
                style={{ padding: "6px 10px", fontSize: 12 }}
              />
            )}

            {isBound && value?.source_id && (
              <div className={styles.selectedControls}>
                <div className={styles.selectedControlsTop}>
                  <span>当前：{displayName || "已选项目"}</span>
                  <Button
                    type="primary"
                    size="small"
                    loading={applying}
                    disabled={!overridesDirty}
                    style={{ height: 22, fontSize: 11.5, padding: "0 8px" }}
                    onClick={handleApplyOverrides}
                  >
                    保存分支和目录
                  </Button>
                </div>
                <div className={styles.selectedGrid}>
                  <div>
                    <div className={styles.fieldMiniLabel}>
                      <span>目标分支</span>
                      <button
                        type="button"
                        style={{
                          border: "none",
                          background: "transparent",
                          color: "var(--fn-color-brand, #4f46e5)",
                          cursor: "pointer",
                          padding: 0,
                          fontSize: 11,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 2,
                        }}
                        disabled={loadingBranches || applying}
                        onClick={() => void handleLoadBranches()}
                      >
                        <RefreshCw size={10} />
                        {loadingBranches ? "获取中" : "获取分支"}
                      </button>
                    </div>
                    <AutoComplete
                      size="small"
                      style={{ width: "100%" }}
                      disabled={applying}
                      value={branchDraft}
                      options={branchOptions.map((b) => ({
                        value: b,
                        label: b,
                      }))}
                      placeholder="默认分支"
                      onChange={(val) => setBranchDraft(val)}
                    />
                  </div>
                  <div>
                    <div className={styles.fieldMiniLabel}>
                      <span>分析范围（子目录）</span>
                    </div>
                    <Input
                      size="small"
                      disabled={applying}
                      placeholder="如 octop-bot"
                      value={subDraft}
                      onChange={(e) => setSubDraft(e.target.value)}
                      onPressEnter={handleApplyOverrides}
                    />
                  </div>
                </div>
              </div>
            )}

            {items.length >= 2 && (
              <Input
                size="small"
                allowClear
                placeholder="搜索项目名称、仓库地址或分支…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            )}

            <div
              className={styles.sourceList}
              role="listbox"
              aria-label="代码项目列表"
            >
              {loading && items.length === 0 ? (
                <div className={styles.emptyHint}>正在加载代码项目…</div>
              ) : loadError && items.length === 0 ? (
                <div
                  className={styles.emptyHint}
                  data-testid="code-source-load-error"
                >
                  <div style={{ marginBottom: 6 }}>代码项目加载失败</div>
                  <Button
                    size="small"
                    icon={<RefreshCw size={12} />}
                    onClick={() => void fetchSources()}
                  >
                    重新加载
                  </Button>
                </div>
              ) : filteredItems.length === 0 ? (
                <div className={styles.emptyHint}>
                  {items.length === 0 ? (
                    "团队还没有代码项目，添加一次后发任务就能直接选。"
                  ) : (
                    <>
                      <div style={{ marginBottom: 6 }}>
                        没有找到“{search.trim()}”
                      </div>
                      <Button size="small" onClick={() => setSearch("")}>
                        清除搜索
                      </Button>
                    </>
                  )}
                </div>
              ) : (
                <>
                  {recentItems.length > 0 && (
                    <>
                      <div className={styles.sectionLabel}>最近使用</div>
                      {recentItems.map(renderSourceRow)}
                    </>
                  )}
                  {otherItems.length > 0 && (
                    <>
                      <div className={styles.sectionLabel}>
                        {recentItems.length > 0
                          ? "更多团队代码项目"
                          : "团队代码项目"}
                      </div>
                      {otherItems.map(renderSourceRow)}
                    </>
                  )}
                </>
              )}
            </div>

            <div className={styles.popoverFoot}>
              <Button
                type="primary"
                ghost
                size="small"
                block
                disabled={applying}
                icon={<Plus size={13} />}
                onClick={() => {
                  setOpen(false);
                  setEditingSource(null);
                  setDrawerOpen(true);
                }}
              >
                添加代码项目
              </Button>
            </div>
          </div>
        }
      >
        <Tooltip title={tooltipText}>
          <button
            type="button"
            disabled={disabled}
            data-testid="code-source-picker-trigger"
            className={`${styles.pickerChip} ${
              isBound ? styles.pickerChipActive : ""
            }`}
          >
            {isBound ? (
              <SourceIcon type={displayType} size={13} />
            ) : (
              <FolderGit2 size={13} />
            )}
            <span className={styles.pickerChipLabel}>
              {isBound ? displayName : compact ? "关联代码" : placeholderLabel}
            </span>
            {isBound && displayBranch && (
              <span className={styles.pickerChipBranch}>{displayBranch}</span>
            )}
            {isBound && displaySub && !compact && (
              <span className={styles.pickerChipBranch}>/{displaySub}</span>
            )}
            {isBound && allowQuickClear && !disabled ? (
              <span
                role="button"
                tabIndex={0}
                className={styles.pickerChipClear}
                aria-label="取消关联代码项目"
                onClick={(e) => {
                  e.stopPropagation();
                  void commitChange(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    void commitChange(null);
                  }
                }}
              >
                <X size={11} />
              </span>
            ) : (
              <ChevronDown size={12} style={{ opacity: 0.65 }} />
            )}
          </button>
        </Tooltip>
      </Popover>

      {drawerOpen && (
        <CodeSourceDrawer
          open={drawerOpen}
          editing={editingSource}
          activeTeamId={activeTeamId}
          capabilities={capabilities}
          onClose={() => setDrawerOpen(false)}
          onSaved={(saved) => {
            setItems((prev) => {
              const exists = prev.some(
                (item) => item.source_id === saved.source_id,
              );
              const next = exists
                ? prev.map((item) =>
                    item.source_id === saved.source_id ? saved : item,
                  )
                : [saved, ...prev];
              onSourcesChanged?.(next);
              return next;
            });
            void commitChange({
              source_id: saved.source_id,
              branch: saved.default_branch || "",
              subdirectory: saved.subdirectory || "",
            });
          }}
          onDeleted={(deletedId) => {
            setItems((prev) => {
              const next = prev.filter((item) => item.source_id !== deletedId);
              onSourcesChanged?.(next);
              return next;
            });
            if (value?.source_id === deletedId) {
              void commitChange(null);
            }
          }}
          toast={toast}
        />
      )}
    </>
  );
}
