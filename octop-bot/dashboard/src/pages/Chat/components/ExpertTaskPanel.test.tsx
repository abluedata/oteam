import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { expect, it, vi } from "vitest";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { ChatToolDockProvider } from "../ChatToolDockContext";
import { useChatDockPanel } from "../hooks/useChatDockPanel";
import { PersonalExecutionProgress } from "./PersonalExecutionProgress";
import ExpertTaskPanel from "./ExpertTaskPanel";

vi.mock("../index", () => ({
  default: ({
    routeParams,
  }: {
    routeParams: { agentId: string; threadId: string };
  }) => (
    <output>
      {routeParams.agentId}/{routeParams.threadId}
    </output>
  ),
}));

const item = {
  link_id: 42,
  title: "首页改版",
  status: "completed",
  result_excerpt: "首页方案已汇总",
  execution_steps: ["设计", "研发"].map((name, i) => ({
    node: "draft-" + i,
    agent: name,
    expert_name: name + "专家",
    session_id: "thr_" + i,
    status: "completed",
    runner: "direct",
    model: "",
    assignment: name + "分工",
    feedback: name + "反馈",
  })),
} as LinkedTaskMessage;

function Page({ task }: { task: LinkedTaskMessage }) {
  const dock = useChatDockPanel(false);
  const active = dock.activeTab;
  return (
    <ChatToolDockProvider
      dockOpen={dock.dockOpen}
      activeTabId={dock.activeTabId}
      openTabs={dock.openTabs}
      openExpertTab={dock.openExpertTab}
      expertTasks={[task]}
      openToolUiPanel={vi.fn()}
      closeToolUiPanel={vi.fn()}
      focusToolUiPanel={vi.fn()}
    >
      <output>
        {useLocation().pathname} · {dock.openTabs.length} · {dock.dockMode}
      </output>
      <button onClick={dock.openWorkspaceTab}>工作区</button>
      <PersonalExecutionProgress item={task} />
      {active?.kind === "expert" && <ExpertTaskPanel target={active} />}
    </ChatToolDockProvider>
  );
}
it("opens distinct expert tabs beside the same chat, keeps workspace and drops revoked content", async () => {
  const view = (task: LinkedTaskMessage) => (
    <MemoryRouter initialEntries={["/chat/main"]}>
      <Page task={task} />
    </MemoryRouter>
  );
  const { rerender } = render(view(item));
  fireEvent.click(screen.getByText("工作区"));
  fireEvent.click(screen.getByText("设计专家"));
  expect(await screen.findByText("设计/thr_0")).toBeVisible();
  fireEvent.click(screen.getByText("研发专家"));
  fireEvent.click(screen.getByText("研发专家"));
  expect(screen.getByText("/chat/main · 3 · right")).toBeVisible();
  expect(screen.queryByText("设计反馈")).toBeNull();
  expect(await screen.findByText("研发/thr_1")).toBeVisible();
  rerender(view({ ...item, link_id: 43 }));
  expect(screen.queryByText("研发分工")).toBeNull();
  fireEvent.click(screen.getByText("研发专家"));
  expect(screen.getByText("/chat/main · 4 · right")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /独立页打开/ }));
  expect(screen.getByText(/\/chat\/%E7%A0%94%E5%8F%91\/thr_1/)).toBeVisible();
  rerender(view({ ...item, link_id: 43, revoked: true }));
  expect(screen.queryByText("研发/thr_1")).toBeNull();
});
