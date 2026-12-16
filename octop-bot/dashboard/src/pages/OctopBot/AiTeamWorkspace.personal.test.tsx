import { fireEvent, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { organizationMessagesApi } from "../../api/modules/organizationMessages";
import { aiTeamApi } from "../../api/modules/octopBot";
import {
  buildOverview,
  buildTaskSummary,
  getMockAuthUser,
  renderWorkspace,
  resetAiTeamWorkspaceTestEnv,
} from "./workspace/__tests__/aiTeamWorkspaceTestFixtures";

vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => getMockAuthUser(),
}));
vi.mock("../../context/AgentContext", () => ({
  useAgent: () => ({ agents: [], refresh: vi.fn() }),
}));
vi.mock("../../hooks/useIsMobile", () => ({ useIsMobile: () => false }));
vi.mock("../../utils/desktopBridge", () => ({
  isDesktopShell: () => false,
  getDesktopBridge: () => null,
}));

beforeEach(() => {
  resetAiTeamWorkspaceTestEnv();
});

it("switches between project tasks and private Xiao O tasks on the same board", async () => {
  vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
    buildOverview({
      tasks: [
        buildTaskSummary({ name: "季度项目汇总", group_id: "project-1" }),
      ],
    }),
  );
  const list = vi
    .spyOn(organizationMessagesApi, "personalTasks")
    .mockResolvedValue({
      items: [
        {
          link_id: 1,
          group_id: "mine",
          source_kind: "chat_thread",
          source_id: "thread-1",
          agent_id: "assistant",
          title: "今日晨会清单",
          workspace_id: "private",
          project_id: "xiao-o",
          status: "running",
          generation: 1,
          requirements_version: 1,
          decider_id: 1,
          revoked: false,
          run_id: "run-1",
          can_stop: true,
          personal_chat: true,
          can_guide: true,
          pending: [],
          created_at: 1,
        },
      ],
    });
  renderWorkspace({
    bots: [
      { agent_id: "assistant", name: "小 O", is_main: true, is_private: true },
    ],
  });
  fireEvent.click(await screen.findByRole("button", { name: "进行中" }));
  expect((await screen.findAllByText("季度项目汇总"))[0]).toBeVisible();
  expect(list).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "小 O 任务" }));
  expect(await screen.findByText("今日晨会清单")).toBeVisible();
  expect(screen.getByRole("link", { name: "去小 O 派活" })).toHaveAttribute(
    "href",
    "/chat/assistant",
  );
  expect(screen.queryByText("季度项目汇总")).toBeNull();
  expect(screen.getByRole("textbox", { name: /引导任务方向/ })).toBeVisible();
  expect(screen.getByText("回原对话")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "项目任务" }));
  expect((await screen.findAllByText("季度项目汇总"))[0]).toBeVisible();
  expect(screen.queryByText("今日晨会清单")).toBeNull();
});
