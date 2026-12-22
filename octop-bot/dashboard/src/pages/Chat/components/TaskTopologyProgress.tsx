import { Tooltip } from "antd";
import { useTranslation } from "react-i18next";
import type {
  LinkedTaskMessage,
  PersonalStep,
} from "../../../api/modules/organizationMessages";
import {
  describePersonalStep,
  inferTopologyTag,
  stepStatusTone,
} from "./personalStepHelpers";
import styles from "./TaskMessages.module.less";

interface Vertex {
  id: string;
  status: string;
  parents: string[];
  step?: PersonalStep;
  gate?: string;
}

function vertices(item: LinkedTaskMessage): Vertex[] {
  const steps = item.execution_steps ?? [];
  const nodes: Vertex[] = [];
  const add = (step: PersonalStep, parents: string[]) =>
    nodes.push({ id: step.node, status: step.status, parents, step });
  const drafts = steps.filter((s) => /^draft-\d+$/.test(s.node));
  const start = steps.find((s) => s.node === "decompose");
  if (start) add(start, []);
  const ids = drafts.map((s) => s.node);
  for (const step of drafts) {
    const deps = step.after
      ?.map((n) => "draft-" + (n - 1))
      .filter((id) => ids.includes(id) && id !== step.node);
    add(step, deps?.length ? deps : start ? [start.node] : []);
  }
  const dependedOn = new Set(nodes.flatMap((n) => n.parents));
  const leafDrafts = ids.filter((id) => !dependedOn.has(id));
  let ends = leafDrafts.length
    ? leafDrafts
    : ids.length
    ? ids
    : nodes.map((n) => n.id);
  const synthesis = steps.find((s) => s.node === "synthesis");
  if (synthesis) {
    add(synthesis, ends);
    ends = [synthesis.node];
  } else if (
    item.personal_chat &&
    item.strategy === "partition" &&
    ids.length > 1
  ) {
    nodes.push({ id: "synthesis", parents: ends, status: "pending" });
    ends = ["synthesis"];
  }
  for (const step of steps) {
    if (step === start || step === synthesis || drafts.includes(step)) continue;
    add(step, ends);
    ends = [step.node];
  }
  if (!item.personal_chat) {
    // Team messages expose approval tickets, not the private execution steps.
    for (const ticket of item.pending ?? []) {
      nodes.push({
        id: ticket.pending_id,
        gate: ticket.kind,
        status: "waiting",
        parents: ends,
      });
    }
    if (!item.pending?.length)
      nodes.push({
        id: "approval",
        gate: "approval",
        status: item.status,
        parents: ends,
      });
  }
  return nodes.length
    ? nodes
    : [{ id: "task", status: item.status, parents: [] }];
}

export function buildTopologyGraph(item: LinkedTaskMessage) {
  const verticesById = new Map(vertices(item).map((v) => [v.id, v]));
  const layers = new Map<string, number>();
  function layer(v: Vertex): number {
    const known = layers.get(v.id);
    if (known !== undefined) return known;
    layers.set(v.id, 0); // Bound recursion even for malformed cyclic input.
    const depth = v.parents.reduce((max, id) => {
      const parent = verticesById.get(id);
      return parent ? Math.max(max, layer(parent) + 1) : max;
    }, 0);
    layers.set(v.id, depth);
    return depth;
  }
  const columns: Vertex[][] = [];
  for (const v of verticesById.values()) (columns[layer(v)] ??= []).push(v);
  const single = verticesById.size === 1;
  const rows = Math.min(4, Math.max(...columns.map((c) => c.length)));
  const height =
    rows >= 3 ? 34 : rows === 2 || verticesById.has("revision") ? 28 : 22;
  const gap = columns.length >= 5 ? 26 : 32;
  const split = columns[0].length > 1;
  let x = split ? 33 : 9;
  const nodes = columns.flatMap((column, depth) => {
    // Spill wide stages sideways in batches of four, keeping each target distinct.
    const batch = Math.ceil(column.length / 4);
    const placed = column.map((v, i) => {
      const row = i % 4;
      const size = Math.min(4, column.length - i + row);
      return {
        ...v,
        layer: depth,
        x: single
          ? v.status === "completed"
            ? 70
            : 46
          : x + Math.floor(i / 4) * 11,
        y: height / 2 + (row - (size - 1) / 2) * (size === 4 ? 8 : 11),
      };
    });
    x += gap + (batch - 1) * 11;
    return placed;
  });
  const width = single ? 78 : x - gap + 9;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges = nodes.flatMap((to) => {
    const parents =
      split && !to.layer
        ? [{ id: "origin", x: 7, y: height / 2 }]
        : to.parents.flatMap((id) => byId.get(id) ?? []);
    return parents.map((from) => {
      const loop = from.id === "code-review" && to.id === "revision";
      const dx = (to.x - from.x) * 0.52;
      const path = loop
        ? `M${from.x} ${from.y - 2} Q${(from.x + to.x) / 2} ${to.y - 13} ${
            to.x
          } ${to.y - 2}`
        : `M${from.x} ${from.y} C${from.x + dx} ${from.y} ${to.x - dx} ${
            to.y
          } ${to.x} ${to.y}`;
      return { from: from.id, to: to.id, path, loop, status: to.status };
    });
  });
  return { nodes, edges, width, height, single };
}

export function TaskTopologyProgress({
  item,
  onSelectStep,
}: {
  item: LinkedTaskMessage;
  onSelectStep?: (stepId: string) => void;
}) {
  const { t } = useTranslation();
  if (item.revoked) return null;
  const { nodes, edges, width, height, single } = buildTopologyGraph(item);
  const tag = inferTopologyTag(item, t);
  return (
    <span className={styles.topology}>
      {tag}
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        strokeLinecap="round"
      >
        {single && (
          <>
            <path
              d="M8 11 H70"
              stroke="var(--fn-border-primary)"
              strokeWidth={2}
            />
            <path
              d={`M8 11 H${nodes[0].x}`}
              stroke="currentColor"
              strokeWidth={2}
              data-tone={stepStatusTone(nodes[0].status)}
            />
          </>
        )}
        {edges.map((edge) => (
          <path
            key={edge.from + ":" + edge.to}
            d={edge.path}
            fill="none"
            stroke="currentColor"
            strokeWidth={1.5}
            data-tone={edge.loop ? "warning" : stepStatusTone(edge.status)}
            strokeDasharray={edge.loop ? "2.5 2" : undefined}
          />
        ))}
        {nodes.map(({ id, x, y, step, gate, status }) => {
          const label = step
            ? describePersonalStep(step, item.strategy, t)
            : gate && gate !== "approval"
            ? t("controlledGoal.actions." + gate, gate)
            : id === "synthesis"
            ? t("chat.publishTask.execution.synthesis", "汇总结果")
            : tag;
          const tip = label + " · " + t("remote.status." + status, status);
          const select = () => onSelectStep?.(step?.node ?? gate ?? id);
          return (
            <Tooltip key={id} title={tip} trigger={["hover", "focus"]}>
              <g
                transform={`translate(${x} ${y})`}
                data-tone={stepStatusTone(status)}
                className={styles.node}
                role="button"
                tabIndex={0}
                aria-label={tip}
                onClick={(e) => {
                  e.stopPropagation();
                  select();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    select();
                  }
                }}
              >
                <circle r={single ? 10 : 5} fill="transparent" />
                {(status === "running" || status === "waiting") && (
                  <circle className={styles.halo} r={6} fill="currentColor" />
                )}
                {gate ? (
                  <rect
                    x={-4}
                    y={-4}
                    width={8}
                    height={8}
                    rx={1.6}
                    transform="rotate(45)"
                    fill="currentColor"
                    stroke="var(--fn-bg-primary)"
                  />
                ) : (
                  <circle
                    r={single ? 4.4 : 3.8}
                    fill={
                      status === "pending"
                        ? "var(--fn-bg-primary)"
                        : "currentColor"
                    }
                    stroke={
                      status === "pending"
                        ? "currentColor"
                        : "var(--fn-bg-primary)"
                    }
                    strokeWidth={1.4}
                  />
                )}
              </g>
            </Tooltip>
          );
        })}
      </svg>
    </span>
  );
}
