import { useMemo, useState } from "react";
import { ArrowRight, ChevronDown, ChevronUp, FileText } from "lucide-react";
import type {
  AiTeamDeliverableVersion,
  AiTeamGroupCitation,
} from "../../../../api/modules/octopBot";
import { DeliverableMarkdown } from "../DeliverableMarkdown";
import styles from "../../AiTeamWorkspace.module.less";

export interface ExecutorHandoffCardProps {
  text: string;
  stage?: string;
  curVer: AiTeamDeliverableVersion | null;
  streamingDraft?: string;
  rightCollapsed: boolean;
  groupCitations: AiTeamGroupCitation[];
  onOpenCiteDrawer: (msgPk: number) => void;
  onFocusDeliverable?: () => void;
  onOpenTaskFile?: (path?: string | null) => void;
}

function extractOutlineHeadings(markdown: string): string[] {
  const out: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const match = /^#{1,3}\s+(.+?)\s*$/.exec(line.trim());
    if (!match) continue;
    const cleaned = match[1].replace(/[*`#]/g, "").trim();
    if (cleaned && !out.includes(cleaned)) {
      out.push(cleaned);
    }
    if (out.length >= 4) break;
  }
  return out;
}

export function ExecutorHandoffCard({
  text,
  stage,
  curVer,
  streamingDraft = "",
  rightCollapsed,
  groupCitations,
  onOpenCiteDrawer,
  onFocusDeliverable,
  onOpenTaskFile,
}: ExecutorHandoffCardProps) {
  const [expanded, setExpanded] = useState(false);

  const previewMd = useMemo(() => {
    if (streamingDraft.trim()) return streamingDraft;
    if (curVer?.content_md?.trim()) return curVer.content_md;
    return "";
  }, [streamingDraft, curVer?.content_md]);

  const headings = useMemo(
    () => (previewMd ? extractOutlineHeadings(previewMd) : []),
    [previewMd],
  );
  const charCount = previewMd.replace(/\s+/g, "").length;

  const statusText =
    stage === "checking"
      ? "已移交检查 AI 核对中"
      : curVer
      ? `第 ${curVer.version} 版已生成`
      : stage === "executing"
      ? "初稿已就绪"
      : "";

  return (
    <div
      className={styles.executorHandoffCard}
      role="group"
      aria-label={statusText || text}
    >
      <div className={styles.executorHandoffTop}>
        <span className={styles.executorHandoffTitle}>{text}</span>
        {statusText && (
          <span
            className={
              stage === "checking"
                ? styles.executorHandoffBadgeChecking
                : styles.executorHandoffBadgeReady
            }
          >
            {statusText}
          </span>
        )}
      </div>

      {previewMd && (
        <>
          <div className={styles.executorHandoffMeta}>
            正文约 {charCount} 字
            {headings.length > 0
              ? ` · 共提取 ${headings.length} 个核心章节`
              : ""}
            {rightCollapsed
              ? "（右侧成果栏当前已收起，点击下方按钮可展开查看）"
              : "，可在右侧「成果审阅」栏查看"}
          </div>
          {headings.length > 0 && (
            <div className={styles.executorOutlineRow}>
              {headings.map((title) => (
                <span key={title} className={styles.executorOutlineChip}>
                  {title}
                </span>
              ))}
            </div>
          )}
        </>
      )}

      <div className={styles.executorHandoffActions}>
        {previewMd && onFocusDeliverable && (
          <button
            type="button"
            className={styles.executorPrimaryBtn}
            onClick={onFocusDeliverable}
          >
            <span>
              {rightCollapsed ? "展开右侧查看正文" : "在右侧查看正文"}
            </span>
            <ArrowRight size={12} />
          </button>
        )}
        {previewMd && (
          <button
            type="button"
            className={styles.miniBtn}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            <span>{expanded ? "收起正文预览" : "在此处展开正文"}</span>
          </button>
        )}
        {onOpenTaskFile && (
          <button
            type="button"
            className={styles.miniBtn}
            onClick={() =>
              onOpenTaskFile(curVer ? "deliverables/deliverable.md" : null)
            }
          >
            <FileText size={12} />
            <span>{curVer ? "打开交付文件" : "打开任务文件"}</span>
          </button>
        )}
      </div>

      {expanded && previewMd && (
        <div className={styles.executorInlinePreview}>
          <DeliverableMarkdown
            contentMd={previewMd}
            groupCitations={groupCitations}
            onOpenCiteDrawer={onOpenCiteDrawer}
            onOpenFile={onOpenTaskFile}
          />
        </div>
      )}
    </div>
  );
}
