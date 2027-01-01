import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  SopEdge,
  SopEdgeType,
  SopGraph,
  SopNodeRuntimeState,
} from "../../../../api/modules/octopBot/sop";
import styles from "../../AiTeamWorkspace.module.less";
import { SopCanvasNodeCard } from "./SopCanvasNodeCard";
import {
  computeEdgeGeometry,
  computeFitViewport,
  SOP_MIN_SCALE,
  SOP_NODE_H,
  SOP_NODE_W,
  type CanvasViewport,
} from "./sopCanvasGeometry";

export interface SopFlowCanvasProps {
  mode: "detail" | "studio";
  graph: SopGraph;
  nodeStates?: Record<string, SopNodeRuntimeState>;
  selectedNodeId?: string | null;
  selectedEdgeId?: string | null;
  flashingEdgeId?: string | null;
  connectMode?: SopEdgeType | null;
  topLeftSlot?: React.ReactNode;
  topRightSlot?: React.ReactNode;
  onSelectNode?: (nodeId: string) => void;
  onSelectEdge?: (edgeId: string) => void;
  onClearSelection?: () => void;
  onMoveNodePreview?: (nodeId: string, x: number, y: number) => void;
  onMoveNodeCommit?: (nodeId: string, x: number, y: number) => void;
  onConnectNodes?: (
    fromId: string,
    toId: string,
    edgeType: SopEdgeType,
  ) => void;
}

type DragState =
  | {
      kind: "pan";
      startX: number;
      startY: number;
      origX: number;
      origY: number;
      moved: boolean;
    }
  | {
      kind: "node";
      nodeId: string;
      startX: number;
      startY: number;
      origX: number;
      origY: number;
      lastX: number;
      lastY: number;
      moved: boolean;
    }
  | {
      kind: "connect";
      fromId: string;
      edgeType: SopEdgeType;
      curX: number;
      curY: number;
    };

export function SopFlowCanvas({
  mode,
  graph,
  nodeStates,
  selectedNodeId,
  selectedEdgeId,
  flashingEdgeId,
  connectMode = null,
  topLeftSlot,
  topRightSlot,
  onSelectNode,
  onSelectEdge,
  onClearSelection,
  onMoveNodePreview,
  onMoveNodeCommit,
  onConnectNodes,
}: SopFlowCanvasProps) {
  const editable = mode === "studio";
  const stageRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<CanvasViewport>({
    x: 24,
    y: 44,
    scale: 0.9,
  });
  const [panning, setPanning] = useState(false);
  const [tempEdge, setTempEdge] = useState<{
    path: string;
    rework: boolean;
  } | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const justDraggedRef = useRef(false);

  const nodesRef = useRef(graph.nodes);
  const fitCanvas = useCallback(() => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width < 40 || rect.height < 40) return;
    setViewport(computeFitViewport(nodesRef.current, rect.width, rect.height));
  }, []);

  useEffect(() => {
    const previous = nodesRef.current;
    nodesRef.current = graph.nodes;
    if (dragRef.current?.kind === "node") return;
    if (
      previous.length !== graph.nodes.length ||
      graph.nodes.some(
        ({ id, x, y }, i) =>
          previous[i].id !== id || previous[i].x !== x || previous[i].y !== y,
      )
    ) {
      fitCanvas();
    }
  }, [graph.nodes, fitCanvas]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const observer = new ResizeObserver(fitCanvas);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [mode, fitCanvas]);

  const zoom = (delta: number) => {
    setViewport((prev) => ({
      ...prev,
      scale: Number(
        Math.min(1.5, Math.max(SOP_MIN_SCALE, prev.scale + delta)).toFixed(2),
      ),
    }));
  };

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      const ctx = dragRef.current;
      if (!ctx) return;
      if (ctx.kind === "pan") {
        const dx = e.clientX - ctx.startX;
        const dy = e.clientY - ctx.startY;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) ctx.moved = true;
        setViewport((prev) => ({
          ...prev,
          x: ctx.origX + dx,
          y: ctx.origY + dy,
        }));
      } else if (ctx.kind === "node") {
        const dx = (e.clientX - ctx.startX) / viewport.scale;
        const dy = (e.clientY - ctx.startY) / viewport.scale;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) ctx.moved = true;
        if (!ctx.moved) return;
        const nx = Math.round(ctx.origX + dx);
        const ny = Math.round(ctx.origY + dy);
        ctx.lastX = nx;
        ctx.lastY = ny;
        onMoveNodePreview?.(ctx.nodeId, nx, ny);
      } else if (ctx.kind === "connect") {
        const rect = stageRef.current?.getBoundingClientRect();
        const fromNode = graph.nodes.find((n) => n.id === ctx.fromId);
        if (!rect || !fromNode) return;
        const mx = (e.clientX - rect.left - viewport.x) / viewport.scale;
        const my = (e.clientY - rect.top - viewport.y) / viewport.scale;
        const sx = fromNode.x + SOP_NODE_W;
        const sy =
          fromNode.y +
          (ctx.edgeType === "rework" ? SOP_NODE_H * 0.74 : SOP_NODE_H * 0.44);
        setTempEdge({
          path: `M ${sx} ${sy} C ${sx + 56} ${sy}, ${
            mx - 56
          } ${my}, ${mx} ${my}`,
          rework: ctx.edgeType === "rework",
        });
      }
    };

    const handleMouseUp = (e: MouseEvent) => {
      const ctx = dragRef.current;
      if (!ctx) return;
      dragRef.current = null;
      setPanning(false);
      if (ctx.kind === "pan" || ctx.kind === "node") {
        if (ctx.moved) {
          justDraggedRef.current = true;
          window.setTimeout(() => {
            justDraggedRef.current = false;
          }, 50);
        }
        if (ctx.kind === "node" && ctx.moved) {
          onMoveNodeCommit?.(ctx.nodeId, ctx.lastX, ctx.lastY);
        }
      } else if (ctx.kind === "connect") {
        setTempEdge(null);
        const target = (e.target as HTMLElement | null)?.closest(
          "[data-sop-node-id]",
        ) as HTMLElement | null;
        const targetId = target?.dataset.sopNodeId;
        if (targetId && targetId !== ctx.fromId) {
          onConnectNodes?.(ctx.fromId, targetId, ctx.edgeType);
        }
      }
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [
    graph.nodes,
    onConnectNodes,
    onMoveNodeCommit,
    onMoveNodePreview,
    viewport.scale,
    viewport.x,
    viewport.y,
  ]);

  const handleStageMouseDown = (e: React.MouseEvent) => {
    const el = e.target as HTMLElement;
    if (
      el.closest("[data-sop-node-id]") ||
      el.closest("[data-sop-toolbar]") ||
      el.closest("[data-sop-edge-label]")
    ) {
      return;
    }
    if (editable && !connectMode) onClearSelection?.();
    dragRef.current = {
      kind: "pan",
      startX: e.clientX,
      startY: e.clientY,
      origX: viewport.x,
      origY: viewport.y,
      moved: false,
    };
    setPanning(true);
  };

  const handleNodeMouseDown = (e: React.MouseEvent, nodeId: string) => {
    if ((e.target as HTMLElement).closest("[data-port]")) return;
    if (editable && connectMode) return;
    e.stopPropagation();
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    dragRef.current = {
      kind: "node",
      nodeId,
      startX: e.clientX,
      startY: e.clientY,
      origX: node.x,
      origY: node.y,
      lastX: node.x,
      lastY: node.y,
      moved: false,
    };
  };

  const handleNodeClick = (e: React.MouseEvent, nodeId: string) => {
    e.stopPropagation();
    if (justDraggedRef.current) return;
    onSelectNode?.(nodeId);
  };

  const handleStartConnect = (
    e: React.MouseEvent,
    fromId: string,
    edgeType: SopEdgeType,
  ) => {
    dragRef.current = {
      kind: "connect",
      fromId,
      edgeType,
      curX: e.clientX,
      curY: e.clientY,
    };
  };

  const markerId = (kind: string) => `sop-arr-${mode}-${kind}`;

  const renderEdge = (edge: SopEdge) => {
    const fn = graph.nodes.find((n) => n.id === edge.from);
    const tn = graph.nodes.find((n) => n.id === edge.to);
    if (!fn || !tn) return null;
    const geom = computeEdgeGeometry(fn, tn, edge.type);
    const isSel = editable && selectedEdgeId === edge.id;
    const isFlashing = !editable && flashingEdgeId === edge.id;
    const fromSt = nodeStates?.[fn.id]?.status;
    const isDone =
      !editable &&
      edge.type !== "rework" &&
      (fromSt === "done" || fromSt === "overridden" || fromSt === "skipped");

    let pathCls = styles.sopEdgePath;
    let marker = `url(#${markerId("default")})`;
    if (isFlashing) {
      pathCls = `${styles.sopEdgePath} ${styles.sopEdgeFlashing}`;
      marker = `url(#${markerId("rework")})`;
    } else if (isSel) {
      pathCls = `${styles.sopEdgePath} ${styles.sopEdgeSelected}`;
      marker = `url(#${markerId("brand")})`;
    } else if (edge.type === "rework") {
      pathCls = `${styles.sopEdgePath} ${styles.sopEdgeRework}`;
      marker = `url(#${markerId("rework")})`;
    } else if (edge.type === "cond") {
      pathCls = `${styles.sopEdgePath} ${styles.sopEdgeCond}`;
      marker = `url(#${markerId("cond")})`;
    } else if (isDone) {
      pathCls = `${styles.sopEdgePath} ${styles.sopEdgeDone}`;
      marker = `url(#${markerId("done")})`;
    }

    return { edge, geom, pathCls, marker, isSel };
  };

  const renderedEdges = graph.edges
    .map(renderEdge)
    .filter((item): item is NonNullable<typeof item> => item !== null);

  return (
    <div
      ref={stageRef}
      data-testid={`sop-canvas-stage-${mode}`}
      className={`${styles.sopCanvasStage} ${
        panning ? styles.sopCanvasStagePanning : ""
      } ${editable && connectMode ? styles.sopCanvasStageConnecting : ""}`}
      onMouseDown={handleStageMouseDown}
      onWheel={(e) => {
        e.preventDefault();
        zoom(e.deltaY < 0 ? 0.08 : -0.08);
      }}
    >
      <div className={styles.sopCanvasTopBar} data-sop-toolbar="top">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {topLeftSlot}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {topRightSlot}
        </div>
      </div>

      <div
        className={styles.sopCanvasViewport}
        style={{
          transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`,
        }}
      >
        <svg className={styles.sopCanvasEdgesSvg}>
          <defs>
            <marker
              id={markerId("default")}
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="6.5"
              markerHeight="6.5"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="var(--text-muted)" />
            </marker>
            <marker
              id={markerId("done")}
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="6.5"
              markerHeight="6.5"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="var(--accent-green)" />
            </marker>
            <marker
              id={markerId("rework")}
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="6.5"
              markerHeight="6.5"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="var(--accent-red)" />
            </marker>
            <marker
              id={markerId("cond")}
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="6.5"
              markerHeight="6.5"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="var(--accent-amber)" />
            </marker>
            <marker
              id={markerId("brand")}
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="6.5"
              markerHeight="6.5"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="var(--accent-blue)" />
            </marker>
          </defs>

          {renderedEdges.map(({ edge, geom, pathCls, marker }) => (
            <g key={edge.id}>
              <path
                className={styles.sopEdgeHit}
                d={geom.path}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectEdge?.(edge.id);
                }}
              />
              <path className={pathCls} d={geom.path} markerEnd={marker} />
            </g>
          ))}

          {tempEdge && (
            <path
              className={`${styles.sopEdgePath} ${
                tempEdge.rework ? styles.sopEdgeRework : styles.sopEdgeSelected
              }`}
              d={tempEdge.path}
            />
          )}
        </svg>

        {renderedEdges.map(({ edge, geom, isSel }) =>
          edge.label ? (
            <button
              key={`lbl-${edge.id}`}
              type="button"
              data-sop-edge-label={edge.id}
              className={`${styles.sopEdgeLabel} ${
                edge.type === "rework"
                  ? styles.sopEdgeLabelRework
                  : edge.type === "cond"
                  ? styles.sopEdgeLabelCond
                  : ""
              } ${isSel ? styles.sopEdgeLabelSelected : ""}`}
              style={{ left: geom.labelX, top: geom.labelY }}
              onClick={(e) => {
                e.stopPropagation();
                onSelectEdge?.(edge.id);
              }}
            >
              {edge.type === "rework" ? "↺ " : ""}
              {edge.label}
            </button>
          ) : null,
        )}

        {graph.nodes.map((node) => (
          <SopCanvasNodeCard
            key={node.id}
            node={node}
            editable={editable}
            selected={selectedNodeId === node.id}
            runtimeState={nodeStates?.[node.id]}
            onMouseDownNode={handleNodeMouseDown}
            onClickNode={handleNodeClick}
            onStartConnect={handleStartConnect}
          />
        ))}
      </div>

      <div className={styles.sopCanvasBottomBar} data-sop-toolbar="bottom">
        <div className={styles.sopCanvasPillBar}>
          <button
            type="button"
            className={`${styles.btnSecondary} ${styles.btnSm}`}
            aria-label="缩小画布"
            onClick={() => zoom(-0.12)}
          >
            −
          </button>
          <span style={{ minWidth: 42, textAlign: "center", fontWeight: 600 }}>
            {Math.round(viewport.scale * 100)}%
          </span>
          <button
            type="button"
            className={`${styles.btnSecondary} ${styles.btnSm}`}
            aria-label="放大画布"
            onClick={() => zoom(0.12)}
          >
            +
          </button>
          <button
            type="button"
            className={`${styles.btnSecondary} ${styles.btnSm}`}
            onClick={fitCanvas}
          >
            居中适应
          </button>
        </div>

        <div className={styles.sopCanvasPillBar}>
          <span>── 通过流转</span>
          <span style={{ color: "var(--accent-red)" }}>- - 失败打回环</span>
          <span style={{ color: "var(--accent-amber)" }}>··· 条件路由</span>
        </div>
      </div>
    </div>
  );
}
