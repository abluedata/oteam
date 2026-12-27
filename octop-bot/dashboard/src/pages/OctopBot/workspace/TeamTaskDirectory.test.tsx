import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AiTeamTaskSummary } from "../../../api/modules/octopBot";
import { TeamTaskDirectory } from "./TeamTaskDirectory";
import { buildTaskSummary } from "./__tests__/aiTeamWorkspaceTestFixtures";

function setup() {
  const onSelect = vi.fn();
  const task = (
    name: string,
    pipeline_stage: AiTeamTaskSummary["pipeline_stage"],
    project_id: string,
  ) => buildTaskSummary({ group_id: name, name, pipeline_stage, project_id });
  const tasks = [
    task("核对", "awaiting_human", "规划"),
    task("测试", "executing", "default"),
    task("上线", "approved", "default"),
    task("回访", "awaiting_human", "交付"),
    buildTaskSummary({ group_kind: "chat", group_id: "meeting", name: "群聊" }),
    buildTaskSummary({ archived_at: 10, group_id: "old", name: "旧需求" }),
  ];
  render(
    <TeamTaskDirectory
      tasks={tasks}
      pageMode
      visible
      loading={false}
      onSelect={onSelect}
      showArchived={false}
      onShowArchived={vi.fn()}
    />,
  );
  const search = (value: string) =>
    fireEvent.change(screen.getByRole("searchbox"), { target: { value } });
  return { onSelect, search };
}

describe("team task search", () => {
  it.each([
    ["已完成", ["上线"]],
    ["进行中", ["测试"]],
    ["待确认", ["核对", "回访"]],
    ["待处理", ["核对", "回访"]],
    ["规划", ["核对"]],
    ["交付", ["回访"]],
    ["  回访 ", ["回访"]],
    ["群聊", []],
    ["旧需求", []],
  ] as const)("finds each eligible task once by %s", (query, expected) => {
    const { search } = setup();
    search(query);
    const matches = screen.queryAllByRole("button", {
      name: /^(核对|测试|上线|回访|群聊|旧需求)$/,
    });
    expect(matches.map((button) => button.textContent)).toEqual(expected);
  });
  it("finds a task inside a collapsed section and restores its original state after search", () => {
    const { search, onSelect } = setup();
    fireEvent.click(screen.getByRole("button", { name: "工作区" }));
    search("上线");
    fireEvent.click(screen.getByRole("button", { name: "上线" }));
    expect(onSelect).toHaveBeenCalledWith("上线");
    search("");
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.getByRole("button", { name: "最近任务" })).toBeVisible();
  });
});
