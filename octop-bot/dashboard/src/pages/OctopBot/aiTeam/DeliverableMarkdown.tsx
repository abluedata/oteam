import { memo, useCallback, type ReactNode } from "react";
import type { PluggableList } from "unified";
import type { AiTeamGroupCitation } from "../../../api/modules/octopBot";
import Markdown from "../../../components/Markdown";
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
  if (node.type === "code" || node.type === "inlineCode" || node.type === "link") {
    return;
  }
  const nextChildren: MdAstNode[] = [];
  for (const child of node.children) {
    if (child.type === "text" && typeof child.value === "string" && child.value.includes("#M-")) {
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
  groupCitations: AiTeamGroupCitation[];
  staleReqSet: Set<string>;
  onOpenCiteDrawer: (msgPk: number) => void;
}

export const DeliverableMarkdown = memo(function DeliverableMarkdown({
  contentMd,
  groupCitations,
  staleReqSet,
  onOpenCiteDrawer,
}: DeliverableMarkdownProps) {
  const renderCustomLink = useCallback(
    (href: string, children: ReactNode): ReactNode | null => {
      const match = CITE_HREF_RE.exec(href);
      if (!match) return null;
      const pk = Number(match[1]);
      const cite = groupCitations.find((c) => c.msg_pk === pk);
      const isStale = Boolean(
        cite?.requirement_id && staleReqSet.has(cite.requirement_id),
      );
      return (
        <button
          type="button"
          className={`${styles.docCitePill} ${
            isStale ? styles.docCitePillStale : ""
          }`}
          onClick={() => onOpenCiteDrawer(pk)}
        >
          {isStale ? "⚠️ " : ""}
          {children}
        </button>
      );
    },
    [groupCitations, staleReqSet, onOpenCiteDrawer],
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
