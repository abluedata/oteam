import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { expect, it, vi } from "vitest";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { ExpertHandoffBrief } from "./ExpertHandoffBrief";

function round(n: number): LinkedTaskMessage {
  return {
    group_id: "private-group-" + n,
    link_id: n,
    source_kind: "chat_thread",
    source_id: "private/thread",
    agent_id: "main user",
    title: "internal-title",
    personal_chat: true,
    decider_id: 6,
    revoked: false,
    ...(n > 1 ? { parent_task_id: "private-group-" + (n - 1) } : {}),
    strategy: "single",
    selected_expert_ids: ["writer"],
    request_text: "用户原话" + n,
    guidance: "补充要求" + n,
    result_excerpt: "答复" + n,
    status: "completed",
    pending: [],
    generation: 1,
    requirements_version: 1,
    run_id: "internal-run-" + n,
    can_stop: false,
    created_at: n,
    workspace_id: "w",
    project_id: "p",
    execution_steps: [
      {
        agent: "writer",
        expert_name: "文案专家",
        session_id: "thr_" + n,
        node: "draft-1",
        assignment: "分工" + n,
        status: "completed",
        runner: "direct",
        model: "backend-model",
      },
    ],
  };
}
const openDetail = vi.fn();
function Location() {
  const loc = useLocation();
  return (
    <output>
      {loc.pathname}|{loc.state?.focusTask}
    </output>
  );
}
function page(
  rounds: LinkedTaskMessage[],
  threadId = "thr_2",
  expertId = "writer",
) {
  return (
    <MemoryRouter initialEntries={["/chat/writer/" + threadId]}>
      <ExpertHandoffBrief
        conversation={
          rounds.length
            ? { root: rounds[0], latest: rounds[rounds.length - 1], rounds }
            : undefined
        }
        threadId={threadId}
        expertId={expertId}
        onOpenDetail={openDetail}
      />
      <Location />
    </MemoryRouter>
  );
}

it("shows the selected expert's original request and instructions in order, without the current answer or internal fields", () => {
  const { container } = render(page([round(1), round(2)]));
  expect(container.textContent).toMatch(
    /用户原话1.*分工1.*补充要求1.*答复1.*用户原话2.*分工2.*补充要求2/,
  );
  expect(container.textContent).not.toMatch(
    /答复2|internal-|draft-1|private-group|backend-model/,
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: /小 O 替你交过来的.*来自与小 O 的对话/,
    }),
  );
  expect(
    screen.getByText("/chat/main%20user/private%2Fthread|private-group-2"),
  ).toBeVisible();
});

it("does not display another expert's assignment or duplicate repeated fields", () => {
  const item = round(1);
  const step = item.execution_steps![0];
  item.strategy = "partition";
  item.selected_expert_ids = ["writer", "qa"];
  item.execution_steps = [
    {
      ...step,
      agent: "qa",
      assignment: "其他专家的内部要求",
      session_id: "thr_qa",
    },
    { ...step, assignment: item.request_text },
  ];
  item.guidance = " 用户原话1 ";
  render(page([item], "thr_1"));
  expect(screen.getAllByText("用户原话1")).toHaveLength(1);
  expect(screen.queryByText("其他专家的内部要求")).toBeNull();
  expect(screen.queryByText("答复1")).toBeNull();
});

it("opens the verified earlier thread for a long answer and provides a path back to the latest round", () => {
  const old = { ...round(1), result_excerpt: "省略的长答复…" };
  const rounds = [old, round(2), round(3)];
  const view = render(page(rounds, "thr_3"));
  fireEvent.click(screen.getByRole("button", { name: /查看完整结果/ }));
  expect(screen.getByText("/chat/writer/thr_1|")).toBeVisible();
  view.rerender(page(rounds, "thr_1"));
  expect(screen.queryByText("省略的长答复…")).toBeNull();
  expect(screen.queryByText("用户原话2")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /转到最新一轮/ }));
  expect(screen.getByText("/chat/writer/thr_3|")).toBeVisible();
});

it("uses task details when an older or pending latest round has no Oteam thread", () => {
  openDetail.mockClear();
  const old = { ...round(1), result_excerpt: "长答复…", execution_steps: [] };
  const pending = {
    ...round(3),
    execution_steps: [],
    status: "running",
    result_excerpt: null,
  };
  render(page([old, round(2), pending]));
  fireEvent.click(screen.getByRole("button", { name: /查看进度/ }));
  expect(openDetail).toHaveBeenCalledWith(old.group_id);
  fireEvent.click(screen.getByRole("button", { name: /转到最新一轮/ }));
  expect(openDetail).toHaveBeenCalledWith(pending.group_id);
});

it("only shows generic provenance for absent, ambiguous, mismatched, or revoked content", () => {
  const current = round(2);
  const view = render(page([round(1), current]));
  expect(screen.getByText("用户原话2")).toBeVisible();
  const cases = [
    page([]),
    page([current], "thr_2", "qa"),
    page([current], "thr_unknown"),
    page([{ ...current, personal_chat: false }]),
    page([{ ...current, revoked: true }]),
    page([{ ...round(1), revoked: true }, current]),
    page([{ ...round(1), source_id: "elsewhere" }, current]),
    page([
      {
        ...current,
        execution_steps: [
          ...current.execution_steps!,
          ...current.execution_steps!,
        ],
      },
    ]),
    page(
      [
        {
          ...current,
          execution_steps: [
            { ...current.execution_steps![0], session_id: "external-id" },
          ],
        },
      ],
      "external-id",
    ),
  ];
  for (const scenario of cases) {
    view.rerender(scenario);
    expect(screen.getByText("小 O 替你交过来的")).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
    expect(view.container.textContent).not.toMatch(
      /用户原话|分工|答复|补充要求|private-group|internal-/,
    );
  }
});
