import { FileText, FolderOpen } from "lucide-react";
import type {
  AiTeamGroupCitation,
  AiTeamTaskSummary,
} from "../../../api/modules/octopBot";
import { DeliverableMarkdown } from "./DeliverableMarkdown";
import styles from "../AiTeamWorkspace.module.less";

export interface LiveToolActivityItem {
  id: string;
  stage: string;
  roleName?: string;
  title: string;
  status: "running" | "completed" | "failed";
  ts: number;
}

export interface LiveExecutionActivity {
  requestId?: string;
  seq?: number;
  runner?: string;
  engineLabel?: string;
  stage?: string;
  roleName?: string;
  thinking?: string;
  tools: LiveToolActivityItem[];
  totalToolEvents: number;
}

export interface DeliverableDraftPreviewProps {
  stage?: string;
  streamingDraft: string;
  streamingDraftRoleName?: string;
  streamingDraftComplete?: boolean;
  liveActivity?: LiveExecutionActivity | null;
  groupCitations: AiTeamGroupCitation[];
  staleReqSet: Set<string>;
  onOpenCiteDrawer: (msgPk: number) => void;
  onOpenTaskFile?: (path?: string | null) => void;
}

export function DeliverableDraftPreview({
  stage,
  streamingDraft,
  streamingDraftRoleName,
  streamingDraftComplete = false,
  liveActivity,
  groupCitations,
  staleReqSet,
  onOpenCiteDrawer,
  onOpenTaskFile,
}: DeliverableDraftPreviewProps) {
  const isCheckingWithDraft = stage === "checking" && Boolean(streamingDraft);
  const showCaret = !streamingDraftComplete || !streamingDraft;

  return (
    <>
      {liveActivity &&
        (liveActivity.engineLabel ||
          liveActivity.runner ||
          liveActivity.thinking ||
          liveActivity.tools.length > 0) && (
          <div
            className={styles.liveActivityCard}
            role="status"
            aria-label="实时执行动态"
          >
            <div className={styles.liveActivityHeader}>
              <span>
                {liveActivity.roleName || "AI 引擎"}
                {liveActivity.engineLabel
                  ? ` · ${liveActivity.engineLabel}`
                  : liveActivity.runner
                  ? ` · ${liveActivity.runner}`
                  : ""}
              </span>
              <span className={styles.liveActivityCount}>
                {liveActivity.totalToolEvents > 0
                  ? `已调用 ${liveActivity.totalToolEvents} 步工具`
                  : "正在分析任务…"}
              </span>
            </div>
            {liveActivity.thinking && (
              <div className={styles.liveThinkingLine}>
                {liveActivity.thinking}
              </div>
            )}
            {liveActivity.tools.length > 0 && (
              <div className={styles.liveToolList}>
                {liveActivity.tools.slice(-6).map((item) => (
                  <div key={item.id} className={styles.liveToolRow}>
                    <span
                      className={
                        item.status === "completed"
                          ? styles.liveToolDotDone
                          : item.status === "failed"
                          ? styles.liveToolDotFailed
                          : styles.liveToolDotRunning
                      }
                    />
                    <span className={styles.liveToolTitle}>{item.title}</span>
                    <span
                      className={`${styles.liveToolStatus} ${
                        item.status === "failed"
                          ? styles.liveToolStatusFailed
                          : ""
                      }`}
                    >
                      {item.status === "completed"
                        ? "完成"
                        : item.status === "failed"
                        ? "失败"
                        : "进行中"}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

      <div id="ai-team-deliverable-view" className={styles.streamingDraftCard}>
        {streamingDraft ? (
          <>
            <div className={styles.draftPreviewHeader}>
              <span
                className={
                  isCheckingWithDraft
                    ? styles.draftPreviewBadgeChecking
                    : styles.draftPreviewBadgeLive
                }
              >
                {isCheckingWithDraft
                  ? "初稿正文已保留 · 检查 AI 正在核对中（可边看边等）"
                  : `${streamingDraftRoleName || "执行 AI"} · 正在实时起草正文`}
              </span>
              {onOpenTaskFile && (
                <button
                  type="button"
                  className={styles.draftOpenFileBtn}
                  onClick={() => onOpenTaskFile(null)}
                >
                  <FolderOpen size={12} />
                  <span>打开任务文件</span>
                </button>
              )}
            </div>
            <DeliverableMarkdown
              contentMd={streamingDraft}
              groupCitations={groupCitations}
              staleReqSet={staleReqSet}
              onOpenCiteDrawer={onOpenCiteDrawer}
              onOpenFile={onOpenTaskFile}
            />
          </>
        ) : (
          <span style={{ color: "var(--text-muted)" }}>
            {liveActivity &&
            (liveActivity.tools.length > 0 || liveActivity.thinking)
              ? stage === "planning"
                ? "正在结合目录代码生成规划大纲…"
                : stage === "checking"
                ? "正在核对交付内容与代码细节…"
                : "正在结合项目代码起草交付正文…"
              : "正在整理要求并生成内容…"}
          </span>
        )}
        {showCaret && <span className={styles.caret} />}
      </div>
    </>
  );
}

export interface WorkspaceFilesStripProps {
  activeGroup: AiTeamTaskSummary;
  hasDeliverableVersion: boolean;
  onOpenTaskFile?: (path?: string | null) => void;
}

export function WorkspaceFilesStrip({
  activeGroup,
  hasDeliverableVersion,
  onOpenTaskFile,
}: WorkspaceFilesStripProps) {
  if (!onOpenTaskFile) return null;
  const outcome = activeGroup.task_workspace?.last_outcome;
  const rawPaths: string[] = [];
  if (hasDeliverableVersion) {
    rawPaths.push("deliverables/deliverable.md");
  }
  for (const item of outcome?.artifacts ?? []) {
    if (item.path && !rawPaths.includes(item.path)) {
      rawPaths.push(item.path);
    }
  }
  for (const filePath of outcome?.changed_files ?? []) {
    if (filePath && !rawPaths.includes(filePath)) {
      rawPaths.push(filePath);
    }
  }
  if (rawPaths.length === 0) return null;

  return (
    <div className={styles.workspaceFilesStrip}>
      <span className={styles.workspaceFilesLabel}>产出文件：</span>
      <div className={styles.workspaceFilesChips}>
        {rawPaths.slice(0, 6).map((filePath) => (
          <button
            key={filePath}
            type="button"
            className={styles.workspaceFileChip}
            title={`打开 ${filePath}`}
            onClick={() => onOpenTaskFile(filePath)}
          >
            <FileText size={12} />
            <span>{filePath}</span>
          </button>
        ))}
        <button
          type="button"
          className={styles.workspaceFileBrowseBtn}
          onClick={() => onOpenTaskFile(null)}
        >
          <FolderOpen size={12} />
          <span>全部文件</span>
        </button>
      </div>
    </div>
  );
}
