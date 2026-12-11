import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { octopBotApi, type BotGroup } from "../../api/modules/octopBot";
import OctopBotPage from "./index";
import type { AiTeamWorkspaceProps } from "./workspace/workspaceSelectors";

vi.mock("../../context/AgentContext", () => ({
  useAgent: () => ({ agents: [], refresh: vi.fn() }),
}));
vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 1, role: "admin", username: "user" }),
}));
vi.mock("./AiTeamWorkspace", () => ({
  default: ({ urlGroupId, taskDirectory }: AiTeamWorkspaceProps) => (
    <div>
      {urlGroupId
        ? "原生任务详情 " + urlGroupId
        : taskDirectory
        ? "任务目录"
        : "组织看板"}
    </div>
  ),
}));

function GroupChatRoute() {
  return <div>原生群聊 {useParams().groupId}</div>;
}
function openRoute(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/octop-bot" element={<OctopBotPage />} />
        <Route path="/octop-bot/groups/:groupId" element={<OctopBotPage />} />
        <Route path="/team-tasks/:groupId?" element={<OctopBotPage />} />
        <Route path="/chat/groups/:groupId" element={<GroupChatRoute />} />
      </Routes>
    </MemoryRouter>,
  );
}
beforeEach(() => {
  const group: BotGroup = {
    group_id: "chat",
    name: "讨论",
    admin_id: "bot",
    member_ids: [],
    reply_mode: "admin_first",
  };
  vi.spyOn(octopBotApi, "workspace").mockResolvedValue({
    revision: 1,
    chief_id: "",
    pinned: [],
    sections: [],
    bots: [],
    groups: [group, { ...group, group_id: "task", group_kind: "task" }],
  });
});
it.each([
  ["/octop-bot", "组织看板"],
  ["/team-tasks", "任务目录"],
  ["/team-tasks/task", "原生任务详情 task"],
  ["/octop-bot/groups/task", "原生任务详情 task"],
  ["/octop-bot/groups/external", "原生任务详情 external"],
  ["/octop-bot/groups/chat", "原生群聊 chat"],
])("routes %s to %s", async (path, expected) => {
  openRoute(path);
  expect(await screen.findByText(expected)).toBeInTheDocument();
});
