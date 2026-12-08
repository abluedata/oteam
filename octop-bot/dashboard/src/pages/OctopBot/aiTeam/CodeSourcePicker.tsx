import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Input, Popconfirm, Popover, Tooltip } from "antd";
import { ChevronDown, FolderGit2, Plus, X } from "lucide-react";
import {
  aiTeamApi,
  type AiTeamCodeSource,
  type AiTeamCodeSourceCapabilities,
  type AiTeamCodeSourceType,
  type AiTeamTaskCodeBinding,
} from "../../../api/modules/octopBot";
import type { ToastFn } from "../TeamAndRoleModals";
import styles from "./CodeSourcePicker.module.less";
import {
  CodeSourceBranchSubdirFields,
  CodeSourcePopoverList,
} from "./codeSource/CodeSourceBranchSubdirFields";
import {
  CodeSourceDrawer,
  type CodeSourceDrawerProps,
} from "./codeSource/CodeSourceDrawer";
import {
  buildCodeSourceTooltipText,
  DEFAULT_CODE_SOURCE_CAPABILITIES,
  filterCodeSources,
  looksLikeCodeTask,
  safeLocationDisplay,
  SourceIcon,
  sourceTypeLabel,
  upsertSavedCodeSource,
  type CodeSourceSelection,
} from "./codeSource/codeSourceHelpers";

export {
  CodeSourceBranchSubdirFields,
  CodeSourceDrawer,
  CodeSourcePopoverList,
  looksLikeCodeTask,
  safeLocationDisplay,
  SourceIcon,
  sourceTypeLabel,
  type CodeSourceDrawerProps,
  type CodeSourceSelection,
};

export interface CodeSourcePickerProps {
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
}: CodeSourcePickerProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<AiTeamCodeSource[]>(externalSources ?? []);
  const [capabilities, setCapabilities] =
    useState<AiTeamCodeSourceCapabilities>(DEFAULT_CODE_SOURCE_CAPABILITIES);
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

  const { filteredItems, recentItems, otherItems } = useMemo(
    () => filterCodeSources(items, search, capabilities.is_admin),
    [items, search, capabilities.is_admin],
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

  const tooltipText = buildCodeSourceTooltipText({
    isBound,
    displayName,
    displayLocation,
    displayBranch,
    displaySub,
    syncMessage: boundSummary?.sync_message,
  });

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
              <CodeSourceBranchSubdirFields
                displayName={displayName}
                applying={applying}
                overridesDirty={overridesDirty}
                loadingBranches={loadingBranches}
                branchDraft={branchDraft}
                branchOptions={branchOptions}
                subDraft={subDraft}
                onBranchDraftChange={setBranchDraft}
                onSubDraftChange={setSubDraft}
                onLoadBranches={() => void handleLoadBranches()}
                onApplyOverrides={handleApplyOverrides}
              />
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

            <CodeSourcePopoverList
              itemsCount={items.length}
              loading={loading}
              loadError={loadError}
              search={search}
              selectedSourceId={value?.source_id}
              isAdmin={capabilities.is_admin}
              filteredItems={filteredItems}
              recentItems={recentItems}
              otherItems={otherItems}
              onRetryLoad={() => void fetchSources()}
              onClearSearch={() => setSearch("")}
              onSelectSource={handleSelectSource}
              onEditSource={(src) => {
                setOpen(false);
                setEditingSource(src);
                setDrawerOpen(true);
              }}
            />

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
              const next = upsertSavedCodeSource(prev, saved);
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
