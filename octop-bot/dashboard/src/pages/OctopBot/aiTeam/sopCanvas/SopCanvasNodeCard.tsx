import type React from "react";
import type {
  SopEdgeType,
  SopNode,
  SopNodeRuntimeState,
} from "../../../../api/modules/octopBot/sop";
import styles from "../../AiTeamWorkspace.module.less";
import { SOP_NODE_KIND_META } from "./sopCanvasGeometry";

export interface SopCanvasNodeCardProps {
  node: SopNode;
  editable: boolean;
  selected: boolean;
  runtimeState?: SopNodeRuntimeState;
  onMouseDownNode: (e: React.MouseEvent, nodeId: string) => void;
  onClickNode: (e: React.MouseEvent, nodeId: string) => void;
  onStartConnect?: (
    e: React.MouseEvent,
    fromNodeId: string,
    edgeType: SopEdgeType,
  ) => void;
}

export function runtimeStatusMeta(
  kind: SopNode["kind"],
  status?: SopNodeRuntimeState["status"],
): {
  label: string;
  pillClass: string;
  cardClass: string;
} {
  switch (status) {
    case "done":
      return {
        label: "已通过",
        pillClass: styles.sopPillSuccess,
        cardClass: styles.sopNodeDone,
      };
    case "failed":
      return {
        label: kind === "check" ? "检查拦截" : "执行失败",
        pillClass: styles.sopPillDanger,
        cardClass: styles.sopNodeFailed,
      };
    case "waiting":
      return {
        label: kind === "human" ? "等待人工处理" : "待执行",
        pillClass: styles.sopPillAmber,
        cardClass: styles.sopNodeWaiting,
      };
    case "running":
      return {
        label: "运行中…",
        pillClass: styles.sopPillBrand,
        cardClass: styles.sopNodeRunning,
      };
    case "skipped":
      return {
        label: "已跳过",
        pillClass: styles.sopPillNeutral,
        cardClass: "",
      };
    case "overridden":
      return {
        label: "例外放行",
        pillClass: styles.sopPillAmber,
        cardClass: styles.sopNodeWaiting,
      };
    default:
      return {
        label: "待触发",
        pillClass: styles.sopPillNeutral,
        cardClass: "",
      };
  }
}

function kindStyleClasses(kind: SopNode["kind"]): {
  accentClass: string;
  badgeClass: string;
} {
  switch (kind) {
    case "check":
      return {
        accentClass: styles.sopAccentInfo,
        badgeClass: styles.sopKindCheck,
      };
    case "human":
      return {
        accentClass: styles.sopAccentAmber,
        badgeClass: styles.sopKindHuman,
      };
    case "preview":
      return {
        accentClass: styles.sopAccentSky,
        badgeClass: styles.sopKindPreview,
      };
    case "sub":
      return {
        accentClass: styles.sopAccentPurple,
        badgeClass: styles.sopKindSub,
      };
    default:
      return {
        accentClass: styles.sopAccentBrand,
        badgeClass: styles.sopKindAgent,
      };
  }
}

export function SopCanvasNodeCard({
  node,
  editable,
  selected,
  runtimeState,
  onMouseDownNode,
  onClickNode,
  onStartConnect,
}: SopCanvasNodeCardProps) {
  const meta = SOP_NODE_KIND_META[node.kind] ?? SOP_NODE_KIND_META.agent;
  const { accentClass, badgeClass } = kindStyleClasses(node.kind);
  const st = runtimeStatusMeta(node.kind, runtimeState?.status);
  const roleDisplay = runtimeState?.role || node.role || meta.defaultRole;
  const exitCode = runtimeState?.exit_code;
  const hasExitCode =
    !editable && node.kind === "check" && typeof exitCode === "number";

  return (
    <div
      role="button"
      tabIndex={0}
      data-sop-node-id={node.id}
      className={`${styles.sopFlowNode} ${!editable ? st.cardClass : ""} ${
        selected ? styles.sopFlowNodeSelected : ""
      }`}
      style={{ left: node.x, top: node.y }}
      onMouseDown={(e) => onMouseDownNode(e, node.id)}
      onClick={(e) => onClickNode(e, node.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClickNode(e as unknown as React.MouseEvent, node.id);
        }
      }}
    >
      <div className={`${styles.sopNodeAccent} ${accentClass}`} />
      <div className={styles.sopNodeInner}>
        <div className={styles.sopNodeHead}>
          <span className={`${styles.sopKindTag} ${badgeClass}`}>
            {meta.label}
          </span>
          {editable ? (
            <span className={styles.sopNodeShortTag}>{meta.short}</span>
          ) : (
            <span className={`${styles.sopStatusPill} ${st.pillClass}`}>
              {st.label}
            </span>
          )}
        </div>

        <div className={styles.sopNodeTitle}>{node.name}</div>
        <div className={styles.sopNodeSub}>
          {editable
            ? node.rule || meta.desc
            : runtimeState?.summary || node.rule || meta.desc}
        </div>

        <div className={styles.sopNodeFoot}>
          <span className={styles.sopNodeRole}>{roleDisplay}</span>
          {hasExitCode ? (
            <span
              className={`${styles.sopCodeChip} ${
                exitCode === 0 ? styles.sopCodeChipOk : styles.sopCodeChipErr
              }`}
            >
              exit {exitCode}
            </span>
          ) : (
            <span className={styles.sopCodeChip}>
              {(node.check_id || node.executor || meta.short).slice(0, 16)}
            </span>
          )}
        </div>
      </div>

      {editable && (
        <>
          <div
            className={`${styles.sopPort} ${styles.sopPortIn}`}
            data-port="in"
            data-node={node.id}
            title="输入端口"
          />
          <div
            className={`${styles.sopPort} ${styles.sopPortOut}`}
            data-port="out"
            data-node={node.id}
            title="拖出正常流转连线"
            onMouseDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              onStartConnect?.(e, node.id, "normal");
            }}
          />
          <div
            className={`${styles.sopPort} ${styles.sopPortFail}`}
            data-port="fail"
            data-node={node.id}
            title="拖出失败打回连线"
            onMouseDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              onStartConnect?.(e, node.id, "rework");
            }}
          />
        </>
      )}
    </div>
  );
}
