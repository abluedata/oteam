import { AutoComplete, Button, Input } from "antd";
import { Check, Pencil, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AiTeamCodeSource } from "../../../../api/modules/octopBot";
import styles from "../CodeSourcePicker.module.less";
import {
  safeLocationDisplay,
  SourceIcon,
  sourceTypeLabel,
} from "./codeSourceHelpers";

export interface CodeSourceBranchSubdirFieldsProps {
  displayName: string;
  applying: boolean;
  overridesDirty: boolean;
  loadingBranches: boolean;
  branchDraft: string;
  branchOptions: string[];
  subDraft: string;
  onBranchDraftChange: (val: string) => void;
  onSubDraftChange: (val: string) => void;
  onLoadBranches: () => void;
  onApplyOverrides: () => void;
}

export function CodeSourceBranchSubdirFields({
  displayName,
  applying,
  overridesDirty,
  loadingBranches,
  branchDraft,
  branchOptions,
  subDraft,
  onBranchDraftChange,
  onSubDraftChange,
  onLoadBranches,
  onApplyOverrides,
}: CodeSourceBranchSubdirFieldsProps) {
  return (
    <div className={styles.selectedControls}>
      <div className={styles.selectedControlsTop}>
        <span>当前：{displayName || "已选项目"}</span>
        <Button
          type="primary"
          size="small"
          loading={applying}
          disabled={!overridesDirty}
          style={{ height: 22, fontSize: 11.5, padding: "0 8px" }}
          onClick={onApplyOverrides}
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
              onClick={onLoadBranches}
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
            onChange={(val) => onBranchDraftChange(val)}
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
            onChange={(e) => onSubDraftChange(e.target.value)}
            onPressEnter={onApplyOverrides}
          />
        </div>
      </div>
    </div>
  );
}

export interface CodeSourcePopoverListProps {
  itemsCount: number;
  loading: boolean;
  loadError: string | null;
  search: string;
  selectedSourceId?: string;
  isAdmin: boolean;
  filteredItems: AiTeamCodeSource[];
  recentItems: AiTeamCodeSource[];
  otherItems: AiTeamCodeSource[];
  onRetryLoad: () => void;
  onClearSearch: () => void;
  onSelectSource: (src: AiTeamCodeSource) => void;
  onEditSource: (src: AiTeamCodeSource) => void;
}

export function CodeSourcePopoverList({
  itemsCount,
  loading,
  loadError,
  search,
  selectedSourceId,
  isAdmin,
  filteredItems,
  recentItems,
  otherItems,
  onRetryLoad,
  onClearSearch,
  onSelectSource,
  onEditSource,
}: CodeSourcePopoverListProps) {
  const { t } = useTranslation();

  const renderSourceRow = (src: AiTeamCodeSource) => {
    const selected = selectedSourceId === src.source_id;
    const rowDisplayLoc = safeLocationDisplay(
      src.source_type,
      src.location_display,
      isAdmin,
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
        onClick={() => onSelectSource(src)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelectSource(src);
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
              onEditSource(src);
            }}
          >
            <Pencil size={12} />
          </button>
        )}
      </div>
    );
  };

  return (
    <div className={styles.sourceList} role="listbox" aria-label="代码项目列表">
      {loading && itemsCount === 0 ? (
        <div className={styles.emptyHint}>正在加载代码项目…</div>
      ) : loadError && itemsCount === 0 ? (
        <div className={styles.emptyHint} data-testid="code-source-load-error">
          <div style={{ marginBottom: 6 }}>代码项目加载失败</div>
          <Button
            size="small"
            icon={<RefreshCw size={12} />}
            onClick={onRetryLoad}
          >
            重新加载
          </Button>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className={styles.emptyHint}>
          {itemsCount === 0 ? (
            "团队还没有代码项目，添加一次后发任务就能直接选。"
          ) : (
            <>
              <div style={{ marginBottom: 6 }}>没有找到“{search.trim()}”</div>
              <Button size="small" onClick={onClearSearch}>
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
                {recentItems.length > 0 ? "更多团队代码项目" : "团队代码项目"}
              </div>
              {otherItems.map(renderSourceRow)}
            </>
          )}
        </>
      )}
    </div>
  );
}
