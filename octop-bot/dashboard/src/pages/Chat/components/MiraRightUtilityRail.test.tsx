import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { ChiefFrame } from "./ChiefFrame";
import { MiraRightUtilityRail } from "./MiraRightUtilityRail";

const task: LinkedTaskMessage = {
  link_id: 1,
  group_id: "review",
  source_kind: "chat_thread",
  source_id: "thread",
  agent_id: "chief",
  title: "复核文档",
  workspace_id: "ws",
  project_id: "project",
  status: "waiting",
  generation: 1,
  requirements_version: 1,
  decider_id: 1,
  revoked: false,
  run_id: "run",
  can_stop: false,
  pending: [],
  created_at: 1,
};

it("keeps actionable and completed tasks in one queue without an inbox", async () => {
  const onSelectTask = vi.fn();
  render(
    <MiraRightUtilityRail
      tasks={[
        {
          ...task,
          selected_expert_ids: ["writer"],
          question_text: "需要附录吗？",
        },
        { ...task, group_id: "done", title: "已归档", status: "completed" },
        { ...task, group_id: "old", title: "已撤销", revoked: true },
      ]}
      onSelectTask={onSelectTask}
      onOpenDetail={vi.fn()}
    />,
  );
  expect(screen.queryByLabelText("收件箱")).not.toBeInTheDocument();
  const queue = screen.getByRole("button", { name: "任务队列" });
  expect(queue).toHaveTextContent("1/2");
  fireEvent.click(queue);
  expect(await screen.findByText("已归档")).toBeInTheDocument();
  expect(screen.queryByText("已撤销")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /需要附录吗/ }));
  expect(onSelectTask).toHaveBeenCalledWith("review", "writer");
});

it("opens task details when no expert is assigned", async () => {
  const onOpenDetail = vi.fn();
  render(
    <MiraRightUtilityRail
      tasks={[task]}
      onSelectTask={vi.fn()}
      onOpenDetail={onOpenDetail}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "任务队列" }));
  fireEvent.click(await screen.findByRole("button", { name: /复核文档/ }));
  expect(onOpenDetail).toHaveBeenCalledWith("review");
});

it("shows the queue empty state when all tasks were revoked", async () => {
  render(
    <MiraRightUtilityRail
      tasks={[{ ...task, revoked: true }]}
      onSelectTask={vi.fn()}
      onOpenDetail={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "任务队列" }));
  expect(await screen.findByText("暂无任务")).toBeInTheDocument();
});

it("explains recipient, archive and per-round scope in Xiao O's own help", async () => {
  render(
    <MiraRightUtilityRail
      tasks={[]}
      onSelectTask={vi.fn()}
      onOpenDetail={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByLabelText("帮助"));
  expect(await screen.findByText("小o双栏协作")).toBeInTheDocument();
  expect(screen.getByText(/收件人.*仅.*下一轮.*全局/)).toBeInTheDocument();
  expect(screen.queryByText(/Mira/)).toBeNull();
});

it("keeps the utility rail at the far right after the workspace dock panel", () => {
  const { container } = render(
    <MemoryRouter>
      <div data-testid="chat-page">
        <ChiefFrame
          className="chat-main"
          threadId="thread"
          showUtilityRail
          dockOpen
          onCloseDock={vi.fn()}
          openDetail={vi.fn()}
          rememberLinkedTask={vi.fn()}
          refreshLinks={vi.fn()}
          railLaunchers={{ dockOpen: true, onOpenWorkspace: vi.fn() }}
          dockSlot={<div data-testid="workspace-dock">工作区面板</div>}
        >
          <div data-testid="main-chat">主对话</div>
        </ChiefFrame>
      </div>
    </MemoryRouter>,
  );

  const page = screen.getByTestId("chat-page");
  const children = Array.from(page.children);
  const dock = screen.getByTestId("workspace-dock");
  const rail = screen.getByTestId("mira-right-utility-rail");

  expect(children.indexOf(dock)).toBeGreaterThan(0);
  expect(children.indexOf(rail)).toBe(children.length - 1);
  expect(
    dock.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(container.querySelector('[aria-label="工作台工具"]')).toHaveAttribute(
    "data-active",
    "true",
  );
});
