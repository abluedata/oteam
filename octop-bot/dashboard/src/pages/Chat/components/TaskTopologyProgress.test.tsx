import { fireEvent, render, screen } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import type {
  LinkedTaskMessage,
  PersonalStep,
} from "../../../api/modules/organizationMessages";
import {
  TaskTopologyProgress,
  buildTopologyGraph,
} from "./TaskTopologyProgress";

function step(node: string, after?: number[]): PersonalStep {
  return {
    node,
    agent: "ai-executor",
    status: "running",
    model: "m",
    runner: "direct",
    after,
  };
}
function task(...execution_steps: PersonalStep[]) {
  return {
    execution_steps,
    personal_chat: true,
    strategy: "partition",
    pending: [],
    status: "running",
  } as LinkedTaskMessage;
}

it("draws the direct track, shows a tooltip and selects the real step without bubbling", async () => {
  const select = vi.fn(),
    open = vi.fn();
  const item = task({ ...step("draft-0"), expert_name: "接口专家" });
  item.strategy = "single";
  render(
    <div onClick={open}>
      <TaskTopologyProgress item={item} onSelectStep={select} />
    </div>,
  );
  expect(screen.getByText("独立执行")).toBeVisible();
  expect(buildTopologyGraph(item)).toMatchObject({ single: true, height: 22 });
  const node = screen.getByRole("button", { name: /接口专家/ });
  fireEvent.mouseOver(node);
  expect(await screen.findByRole("tooltip")).toHaveTextContent(
    "接口专家 · 执行 · running",
  );
  fireEvent.click(node);
  expect(select).toHaveBeenCalledExactlyOnceWith("draft-0");
  expect(open).not.toHaveBeenCalled();
});

it("splits after planning and converges at a pending or actual synthesis", () => {
  const item = task(step("decompose"), step("draft-0"), step("draft-1"));
  render(<TaskTopologyProgress item={item} />);
  expect(screen.getByText("2 路并行")).toBeVisible();
  const graph = buildTopologyGraph(item);
  expect(graph.nodes.map((n) => n.layer)).toEqual([0, 1, 1, 2]);
  expect(graph.nodes.at(-1)).toMatchObject({
    id: "synthesis",
    status: "pending",
  });
  expect(graph.edges.filter((e) => e.from === "decompose")).toHaveLength(2);
  expect(
    graph.edges.filter((e) => e.to === "synthesis" && e.path.includes("C")),
  ).toHaveLength(2);
  item.execution_steps?.push(step("synthesis"));
  expect(buildTopologyGraph(item).nodes.map((n) => n.status)).toEqual(
    Array(4).fill("running"),
  );
});

it("caps fan-out height and keeps all steps reachable even without a planner", () => {
  const item = task(...Array.from({ length: 9 }, (_, i) => step("draft-" + i)));
  const graph = buildTopologyGraph(item);
  expect(graph.height).toBeLessThanOrEqual(34);
  expect(new Set(graph.nodes.map((n) => n.x + "," + n.y)).size).toBe(10);
  expect(graph.edges.filter((e) => e.from === "origin")).toHaveLength(9);
});

it("layers out-of-order steps after the deepest one-based dependency", () => {
  const item = task(
    step("draft-2", [1, 2]),
    step("draft-0"),
    step("draft-1", [1]),
  );
  render(<TaskTopologyProgress item={item} />);
  expect(screen.getByText("接力依赖")).toBeVisible();
  const { nodes, edges } = buildTopologyGraph(item);
  expect(nodes.map((n) => [n.id, n.layer])).toEqual([
    ["draft-0", 0],
    ["draft-1", 1],
    ["draft-2", 2],
    ["synthesis", 3],
  ]);
  expect(edges).toContainEqual(
    expect.objectContaining({ from: "draft-1", to: "draft-2" }),
  );
  expect(edges.filter((e) => e.to === "synthesis")).toEqual([
    expect.objectContaining({ from: "draft-2", to: "synthesis" }),
  ]);
});

it("marks the review to revision edge with a dashed arc before recheck", () => {
  const item = task(step("code-review"), step("revision"), step("recheck"));
  const { container } = render(<TaskTopologyProgress item={item} />);
  expect(screen.getByText("审阅返工")).toBeVisible();
  expect(
    container.querySelector("path[stroke-dasharray]")?.getAttribute("d"),
  ).toContain("Q");
  expect(buildTopologyGraph(item).edges.map((e) => e.loop)).toEqual([
    true,
    false,
  ]);
});

it("maps an actionable team gate to the human plan action", () => {
  const item = {
    ...task(),
    personal_chat: false,
    run_id: "run",
    status: "waiting",
    pending: [{ kind: "prototype", can_act: true, pending_id: "ticket" }],
  } as LinkedTaskMessage;
  const select = vi.fn();
  const { container } = render(
    <TaskTopologyProgress item={item} onSelectStep={select} />,
  );
  expect(screen.getByText("待你审批")).toBeVisible();
  expect(container.querySelector("rect")).toHaveAttribute(
    "transform",
    "rotate(45)",
  );
  fireEvent.keyDown(screen.getByRole("button"), { key: "Enter" });
  expect(select).toHaveBeenCalledWith("prototype");
});
