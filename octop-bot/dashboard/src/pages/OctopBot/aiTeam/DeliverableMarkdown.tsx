import { memo, useCallback, useMemo, type ReactNode } from "react";
import type { PluggableList } from "unified";
import type { AiTeamGroupCitation } from "../../../api/modules/octopBot";
import Markdown from "../../../components/Markdown";
import { decodeFileUriHref } from "../../../utils/workspaceIoPath";
import { buildMarkdownDiffSummary } from "../aiTeamUtils";
import styles from "../AiTeamWorkspace.module.less";

interface MdAstNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdAstNode[];
}

const CITE_TOKEN_RE = /(#M-\d+)/g;
const CITE_EXACT_RE = /^#M-(\d+)$/;
const CITE_HREF_RE = /^#cite-m-(\d+)$/;

function transformTextNodes(node: MdAstNode): void {
  if (!node.children || !Array.isArray(node.children)) return;
  if (
    node.type === "code" ||
    node.type === "inlineCode" ||
    node.type === "link"
  ) {
    return;
  }
  const nextChildren: MdAstNode[] = [];
  for (const child of node.children) {
    if (
      child.type === "text" &&
      typeof child.value === "string" &&
      child.value.includes("#M-")
    ) {
      const parts = child.value.split(CITE_TOKEN_RE);
      for (const part of parts) {
        if (!part) continue;
        const m = CITE_EXACT_RE.exec(part);
        if (m) {
          nextChildren.push({
            type: "link",
            url: `#cite-m-${m[1]}`,
            children: [{ type: "text", value: part }],
          });
        } else {
          nextChildren.push({ type: "text", value: part });
        }
      }
    } else {
      transformTextNodes(child);
      nextChildren.push(child);
    }
  }
  node.children = nextChildren;
}

function remarkCitationPills() {
  return (tree: MdAstNode) => {
    transformTextNodes(tree);
  };
}

const CITATION_REMARK_PLUGINS: PluggableList = [remarkCitationPills];

export interface DeliverableMarkdownProps {
  contentMd: string;
  groupCitations?: AiTeamGroupCitation[];
  staleReqSet?: Set<string>;
  onOpenCiteDrawer?: (msgPk: number) => void;
  onOpenFile?: (path: string) => void;
}

const LINE_HASH_RE = /(#L\d+(?:-L?\d+)?)$/i;

function resolveTaskFileHref(href: string): string | null {
  const trimmed = href.trim();
  if (!trimmed) return null;
  const lineHash = LINE_HASH_RE.exec(trimmed)?.[1] ?? "";
  const fromFileUri = decodeFileUriHref(trimmed);
  if (fromFileUri) return `${fromFileUri}${lineHash}`;
  if (
    /^(?:https?:|mailto:|tel:|javascript:|data:|#)/i.test(trimmed) ||
    trimmed.startsWith("/api/")
  ) {
    return null;
  }
  const clean = trimmed.split("#", 1)[0].split("?", 1)[0].trim();
  if (!clean) return null;
  if (clean.includes("/") || /\.[a-z0-9]{1,10}$/i.test(clean)) {
    return `${clean}${lineHash}`;
  }
  return null;
}

export const DeliverableMarkdown = memo(function DeliverableMarkdown({
  contentMd,
  groupCitations = [],
  staleReqSet,
  onOpenCiteDrawer,
  onOpenFile,
}: DeliverableMarkdownProps) {
  const renderCustomLink = useCallback(
    (href: string, children: ReactNode): ReactNode | null => {
      const match = CITE_HREF_RE.exec(href);
      if (match) {
        const pk = Number(match[1]);
        const cite = groupCitations.find((c) => c.msg_pk === pk);
        const isStale = Boolean(
          cite?.requirement_id && staleReqSet?.has(cite.requirement_id),
        );
        return (
          <button
            type="button"
            className={`${styles.docCitePill} ${
              isStale ? styles.docCitePillStale : ""
            }`}
            onClick={() => onOpenCiteDrawer?.(pk)}
          >
            {isStale ? "⚠️ " : ""}
            {children}
          </button>
        );
      }
      if (onOpenFile) {
        const fileTarget = resolveTaskFileHref(href);
        if (fileTarget) {
          return (
            <a
              href={href}
              className={styles.docFileLink}
              title={`打开文件：${fileTarget}`}
              onClick={(e) => {
                e.preventDefault();
                onOpenFile(fileTarget);
              }}
            >
              {children}
            </a>
          );
        }
      }
      return null;
    },
    [groupCitations, staleReqSet, onOpenCiteDrawer, onOpenFile],
  );

  return (
    <Markdown
      content={contentMd || ""}
      className={styles.mdRender}
      extraRemarkPlugins={CITATION_REMARK_PLUGINS}
      renderCustomLink={renderCustomLink}
    />
  );
});

export interface DeliverableMarkdownDiffProps {
  oldVersion: number;
  newVersion: number;
  oldMd: string;
  newMd: string;
  onlyChanges: boolean;
  onToggleOnlyChanges: () => void;
  rejectionReason?: string;
  groupCitations?: AiTeamGroupCitation[];
  staleReqSet?: Set<string>;
  onOpenCiteDrawer?: (msgPk: number) => void;
  onOpenFile?: (path: string) => void;
}

export const DeliverableMarkdownDiff = memo(function DeliverableMarkdownDiff({
  oldVersion,
  newVersion,
  oldMd,
  newMd,
  onlyChanges,
  onToggleOnlyChanges,
  rejectionReason,
  groupCitations = [],
  staleReqSet,
  onOpenCiteDrawer,
  onOpenFile,
}: DeliverableMarkdownDiffProps) {
  const summary = useMemo(
    () => buildMarkdownDiffSummary(oldMd, newMd, onlyChanges),
    [oldMd, newMd, onlyChanges],
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {rejectionReason && (
        <div className={styles.rejectBanner}>
          本次修改原因：<strong>「{rejectionReason}」</strong>
        </div>
      )}
      <div className={styles.mdDiffWrap}>
        <div className={styles.mdDiffToolbar}>
          <div className={styles.mdDiffStats}>
            <strong style={{ color: "var(--text-primary)" }}>
              第 {oldVersion} 版 → 第 {newVersion} 版
            </strong>
            {summary.modBlocks > 0 && (
              <span className={styles.mdDiffStatAdd}>
                修改 {summary.modBlocks} 处
              </span>
            )}
            {summary.addBlocks > 0 && (
              <span className={styles.mdDiffStatAdd}>
                新增 {summary.addBlocks} 处
              </span>
            )}
            {summary.delBlocks > 0 && (
              <span className={styles.mdDiffStatDel}>
                删去 {summary.delBlocks} 处
              </span>
            )}
          </div>
          <button
            type="button"
            className={styles.iconChipBtn}
            onClick={onToggleOnlyChanges}
          >
            {onlyChanges ? "看完整对比" : "只看改动"}
          </button>
        </div>

        <div className={styles.mdDiffBody}>
          {summary.addLines === 0 && summary.delLines === 0 ? (
            <div className={styles.mdDiffCollapsed}>
              两个版本内容相同，没有文字改动
            </div>
          ) : (
            summary.segments.map((seg, idx) => {
              if (seg.kind === "collapsed") {
                return (
                  <div key={idx} className={styles.mdDiffCollapsed}>
                    已折叠 {seg.collapsedCount} 行未变动的上下文
                  </div>
                );
              }
              if (seg.kind === "same") {
                return (
                  <DeliverableMarkdown
                    key={idx}
                    contentMd={seg.markdown}
                    groupCitations={groupCitations}
                    staleReqSet={staleReqSet}
                    onOpenCiteDrawer={onOpenCiteDrawer}
                    onOpenFile={onOpenFile}
                  />
                );
              }
              const isAdd = seg.kind === "add";
              return (
                <div
                  key={idx}
                  className={`${styles.mdDiffBlock} ${
                    isAdd ? styles.mdDiffBlockAdd : styles.mdDiffBlockDel
                  }`}
                >
                  <span
                    className={`${styles.mdDiffBadge} ${
                      isAdd ? styles.mdDiffBadgeAdd : styles.mdDiffBadgeDel
                    }`}
                  >
                    {seg.badge}
                  </span>
                  <DeliverableMarkdown
                    contentMd={seg.markdown}
                    groupCitations={groupCitations}
                    staleReqSet={staleReqSet}
                    onOpenCiteDrawer={onOpenCiteDrawer}
                    onOpenFile={onOpenFile}
                  />
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
});
