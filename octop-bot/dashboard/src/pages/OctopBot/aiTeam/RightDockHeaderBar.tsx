import { Space, Tooltip } from "antd";
import {
  Check,
  Copy,
  Download,
  FileText,
  FolderOpen,
  Maximize2,
  Minimize2,
  PanelRightClose,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import type {
  AiTeamDeliverableVersion,
  AiTeamTaskSummary,
} from "../../../api/modules/octopBot";
import styles from "../AiTeamWorkspace.module.less";
import { exportDeliverableMd } from "../aiTeamUtils";

export type RightDockTabId = "deliverable" | "workspace";

export interface RightDockHeaderBarProps {
  activeGroup: AiTeamTaskSummary | null;
  versions: AiTeamDeliverableVersion[];
  curVer: AiTeamDeliverableVersion | null;
  prevVer: AiTeamDeliverableVersion | null;
  isWorking: boolean;
  effectiveDocMode: "doc" | "diff";
  copied: boolean;
  rightDockTab: RightDockTabId;
  workspaceTabOpen: boolean;
  maximized: boolean;
  onSelectTab: (tab: RightDockTabId) => void;
  onOpenWorkspace: () => void;
  onCloseWorkspace: () => void;
  onRefreshWorkspace: () => void;
  onToggleMaximized: () => void;
  onSelectVersion: (v: number | null) => void;
  onChangeDocMode: (mode: "doc" | "diff") => void;
  onCopyDoc: () => void;
  onCollapseRight: () => void;
}

export function RightDockHeaderBar({
  activeGroup,
  versions,
  curVer,
  prevVer,
  isWorking,
  effectiveDocMode,
  copied,
  rightDockTab,
  workspaceTabOpen,
  maximized,
  onSelectTab,
  onOpenWorkspace,
  onCloseWorkspace,
  onRefreshWorkspace,
  onToggleMaximized,
  onSelectVersion,
  onChangeDocMode,
  onCopyDoc,
  onCollapseRight,
}: RightDockHeaderBarProps) {
  return (
    <div className={`${styles.rightHeader} ${styles.detailHeader}`}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
          minWidth: 0,
        }}
      >
        <div className={styles.rightDockTabs} role="tablist">
          <div
            className={`${styles.rightDockTab} ${styles.rightDockTabNoClose} ${
              rightDockTab === "deliverable" ? styles.rightDockTabActive : ""
            }`}
            role="tab"
            aria-selected={rightDockTab === "deliverable"}
          >
            <button
              type="button"
              className={styles.rightDockTabLabel}
              onClick={() => onSelectTab("deliverable")}
            >
              <FileText size={14} />
              <span>成果审阅</span>
            </button>
          </div>

          {workspaceTabOpen ? (
            <div
              className={`${styles.rightDockTab} ${
                rightDockTab === "workspace" ? styles.rightDockTabActive : ""
              }`}
              role="tab"
              aria-selected={rightDockTab === "workspace"}
            >
              <button
                type="button"
                className={styles.rightDockTabLabel}
                onClick={() => onSelectTab("workspace")}
              >
                <FolderOpen size={14} />
                <span>工作区</span>
              </button>
              <button
                type="button"
                className={styles.rightDockTabClose}
                aria-label="关闭工作区"
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseWorkspace();
                }}
              >
                <X size={12} />
              </button>
            </div>
          ) : (
            activeGroup && (
              <Tooltip title="打开任务工作区（查看目录与文件）">
                <button
                  type="button"
                  className={styles.rightDockAddBtn}
                  aria-label="打开工作区"
                  onClick={onOpenWorkspace}
                >
                  <FolderOpen size={13} />
                  <span>工作区</span>
                  <Plus size={12} />
                </button>
              </Tooltip>
            )
          )}
        </div>

        {rightDockTab === "deliverable" && versions.length > 0 && (
          <select
            className={styles.versionSelect}
            aria-label="选择成果版本"
            value={curVer ? String(curVer.version) : ""}
            onChange={(e) => onSelectVersion(Number(e.target.value))}
          >
            {versions.map((v, idx) => (
              <option key={v.version} value={String(v.version)}>
                第 {v.version} 版{idx === 0 ? "（最新）" : ""}
              </option>
            ))}
          </select>
        )}

        {rightDockTab === "deliverable" &&
          versions.length >= 2 &&
          prevVer &&
          !isWorking && (
            <div className={styles.segmentedWrap}>
              <button
                type="button"
                data-tour-target="diff-toggle"
                className={`${styles.segmentedBtn} ${
                  effectiveDocMode === "diff" ? styles.segmentedBtnActive : ""
                }`}
                onClick={() => onChangeDocMode("diff")}
              >
                对比改动
              </button>
              <button
                type="button"
                className={`${styles.segmentedBtn} ${
                  effectiveDocMode === "doc" ? styles.segmentedBtnActive : ""
                }`}
                onClick={() => onChangeDocMode("doc")}
              >
                查看全文
              </button>
            </div>
          )}
      </div>

      <Space size={6}>
        {rightDockTab === "deliverable" && curVer && !isWorking && (
          <>
            <Tooltip title="复制当前版本全文">
              <button
                type="button"
                className={styles.iconChipBtn}
                onClick={onCopyDoc}
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
                <span>{copied ? "已复制" : "复制"}</span>
              </button>
            </Tooltip>
            <Tooltip title="导出 Markdown 文件">
              <button
                type="button"
                className={styles.iconChipBtn}
                onClick={() =>
                  exportDeliverableMd(
                    activeGroup?.name || curVer.title,
                    curVer.version,
                    curVer.content_md,
                  )
                }
              >
                <Download size={13} />
                <span>导出 .md</span>
              </button>
            </Tooltip>
          </>
        )}

        {rightDockTab === "workspace" && (
          <Tooltip title="刷新工作区">
            <button
              type="button"
              className={styles.iconChipBtn}
              aria-label="刷新工作区"
              onClick={onRefreshWorkspace}
            >
              <RefreshCw size={13} />
              <span>刷新</span>
            </button>
          </Tooltip>
        )}

        <Tooltip title={maximized ? "退出全屏预览 (Esc)" : "全屏预览"}>
          <button
            type="button"
            className={`${styles.iconChipBtn} ${
              maximized ? "" : styles.iconSqBtn
            }`}
            aria-label={maximized ? "退出全屏预览" : "全屏预览"}
            aria-pressed={maximized}
            onClick={onToggleMaximized}
          >
            {maximized ? (
              <>
                <Minimize2 size={14} />
                <span>退出全屏</span>
              </>
            ) : (
              <Maximize2 size={14} />
            )}
          </button>
        </Tooltip>

        {!maximized && (
          <Tooltip title="收起右侧面板（Alt+]）">
            <button
              type="button"
              className={`${styles.iconChipBtn} ${styles.iconSqBtn}`}
              aria-label="收起右栏"
              onClick={onCollapseRight}
            >
              <PanelRightClose size={14} />
            </button>
          </Tooltip>
        )}
      </Space>
    </div>
  );
}
