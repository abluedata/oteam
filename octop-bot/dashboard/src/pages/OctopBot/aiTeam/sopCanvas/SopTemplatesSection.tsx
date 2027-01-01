import { GitBranch, Play, Plus } from "lucide-react";
import type {
  SopGraph,
  SopTemplate,
} from "../../../../api/modules/octopBot/sop";
import styles from "../../AiTeamWorkspace.module.less";
import {
  computeEdgeGeometry,
  computeMiniViewBox,
  SOP_NODE_H,
  SOP_NODE_KIND_META,
  SOP_NODE_W,
} from "./sopCanvasGeometry";

function miniNodeColor(kind: string): string {
  switch (kind) {
    case "check":
      return "var(--accent-info)";
    case "human":
      return "var(--accent-amber)";
    case "preview":
      return "var(--accent-sky)";
    case "sub":
      return "var(--accent-purple)";
    default:
      return "var(--accent-blue)";
  }
}

export function SopMiniTopologySvg({ graph }: { graph: SopGraph }) {
  if (!graph.nodes.length) return null;
  const viewBox = computeMiniViewBox(graph.nodes);

  return (
    <svg
      viewBox={viewBox}
      width="100%"
      height="88"
      style={{ display: "block" }}
      aria-hidden="true"
    >
      {graph.edges.map((edge) => {
        const fn = graph.nodes.find((n) => n.id === edge.from);
        const tn = graph.nodes.find((n) => n.id === edge.to);
        if (!fn || !tn) return null;
        const g = computeEdgeGeometry(fn, tn, edge.type);
        const stroke =
          edge.type === "rework"
            ? "var(--accent-red)"
            : edge.type === "cond"
            ? "var(--accent-amber)"
            : "var(--text-muted)";
        const dash =
          edge.type === "rework"
            ? "7 5"
            : edge.type === "cond"
            ? "4 3"
            : undefined;
        return (
          <path
            key={edge.id}
            d={g.path}
            fill="none"
            stroke={stroke}
            strokeWidth={3}
            strokeDasharray={dash}
          />
        );
      })}
      {graph.nodes.map((node) => (
        <g key={node.id} transform={`translate(${node.x}, ${node.y})`}>
          <rect
            width={SOP_NODE_W}
            height={SOP_NODE_H}
            rx={12}
            fill="var(--bg-surface)"
            stroke="var(--border-strong)"
            strokeWidth={2.2}
          />
          <rect
            width={SOP_NODE_W}
            height={12}
            rx={5}
            fill={miniNodeColor(node.kind)}
          />
          <text
            x={16}
            y={54}
            fontSize={21}
            fontWeight={700}
            fill="var(--text-primary)"
          >
            {node.name.slice(0, 10)}
          </text>
          <text x={16} y={96} fontSize={16} fill="var(--text-muted)">
            {(SOP_NODE_KIND_META[node.kind]?.label ?? node.kind) +
              " · " +
              (node.role || "")}
          </text>
        </g>
      ))}
    </svg>
  );
}

export interface SopTemplatesSectionProps {
  templates: SopTemplate[];
  compact?: boolean;
  canManage?: boolean;
  onCreateNew: () => void;
  onOpenStudio: (sopId: string) => void;
  onLaunchWithSop: (sop: SopTemplate) => void;
  onToggleEnabled?: (sop: SopTemplate) => Promise<void>;
  onOpenAll?: () => void;
}

export function SopTemplatesSection({
  templates,
  compact = false,
  canManage = true,
  onCreateNew,
  onOpenStudio,
  onLaunchWithSop,
  onToggleEnabled,
  onOpenAll,
}: SopTemplatesSectionProps) {
  const visible = compact
    ? templates.filter((item) => item.enabled).slice(0, 4)
    : templates;

  return (
    <section className={styles.sopSectionWrap}>
      <div className={styles.boardSectionHead}>
        <div className={styles.boardSectionTitle}>
          <GitBranch size={15} />
          <span>团队 SOP 画布模板</span>
          <span className={styles.boardSectionSub}>
            点击缩略画布直接编排节点与失败打回环，或一键发起看板任务
          </span>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {canManage && (
            <button
              type="button"
              className={`${styles.btnSecondary} ${styles.btnSm}`}
              onClick={onCreateNew}
            >
              <Plus size={13} />
              <span>新建 SOP 画布</span>
            </button>
          )}
          {compact && onOpenAll && (
            <button
              type="button"
              className={`${styles.btnSecondary} ${styles.btnSm}`}
              onClick={onOpenAll}
            >
              管理全部流程 ›
            </button>
          )}
        </div>
      </div>

      {visible.length === 0 ? (
        <div className={styles.emptyBox}>
          暂无团队 SOP 画布模板，点击「新建 SOP 画布」即可开始可视化编排。
        </div>
      ) : (
        <div className={styles.sopTemplatesGrid}>
          {visible.map((sop) => {
            const graph = sop.published_graph || sop.draft;
            const checkCnt = graph.nodes.filter(
              (n) => n.kind === "check",
            ).length;
            const reworkCnt = graph.edges.filter(
              (e) => e.type === "rework",
            ).length;
            const versionLabel =
              sop.published_version > 0
                ? `v${sop.published_version}`
                : "未发布草稿";
            return (
              <div
                key={sop.sop_id}
                className={`${styles.sopTemplateCard} ${
                  sop.enabled ? "" : styles.sopTemplateDisabled
                }`}
              >
                <div className={styles.sopTemplateHead}>
                  <div>
                    <div className={styles.sopTemplateTitle}>
                      <span>{sop.name}</span>
                      <span
                        className={`${styles.sopStatusPill} ${styles.sopPillNeutral}`}
                      >
                        {versionLabel}
                      </span>
                    </div>
                    <div className={styles.sopTemplateDesc}>
                      {sop.description ||
                        sop.source_label ||
                        "团队标准协作流程"}
                    </div>
                  </div>
                  <span
                    className={`${styles.sopStatusPill} ${
                      sop.enabled ? styles.sopPillBrand : styles.sopPillNeutral
                    }`}
                  >
                    {graph.nodes.length} 节点 · {reworkCnt} 回退环
                  </span>
                </div>

                <div
                  role="button"
                  tabIndex={0}
                  className={styles.sopMiniSvgWrap}
                  title="点击进入可视化画布编排"
                  onClick={() => onOpenStudio(sop.sop_id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onOpenStudio(sop.sop_id);
                    }
                  }}
                >
                  <SopMiniTopologySvg graph={graph} />
                </div>

                <div className={styles.sopTemplateFoot}>
                  <span>
                    {checkCnt} 处自动检查 · 复用 {sop.used_count} 次
                  </span>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {!compact && onToggleEnabled && (
                      <button
                        type="button"
                        className={`${styles.btnSecondary} ${styles.btnSm}`}
                        onClick={() => void onToggleEnabled(sop)}
                      >
                        {sop.enabled ? "停用" : "启用"}
                      </button>
                    )}
                    <button
                      type="button"
                      className={`${styles.btnSecondary} ${styles.btnSm}`}
                      onClick={() => onOpenStudio(sop.sop_id)}
                    >
                      画布编排
                    </button>
                    {sop.enabled && sop.published_version > 0 && (
                      <button
                        type="button"
                        className={`${styles.btnPrimary} ${styles.btnSm}`}
                        onClick={() => onLaunchWithSop(sop)}
                      >
                        <Play size={12} />
                        <span>用此流程发起</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
