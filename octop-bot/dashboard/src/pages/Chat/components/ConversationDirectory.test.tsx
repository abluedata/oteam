import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { octopThreadsApi } from "../../../api/modules/octopThreads";
import type { WorkspaceBot } from "../../../api/modules/octopBot";
import type { OctopAgent } from "../../../context/AgentContext";
import { toSession } from "../hooks/useSessions";
import SessionList from "./SessionList";

vi.mock("../../Experts/components/EditAgentDrawer", () => ({
  default: () => null,
}));
vi.mock("../../Experts/components/TeamDrawer", () => ({ default: () => null }));
vi.mock("../../Experts/components/CreateFromExpertDrawer", () => ({
  default: () => null,
}));
vi.mock("../../Settings/AdvancedSettings/BridgeSettings", () => ({
  default: () => null,
}));

const agents = ["规划专家", "审核专家", "协作小组"].map(
  (name, i) =>
    ({
      id: i + 1,
      agent_id: "expert-" + i,
      name,
      kind: i === 2 ? "team" : "expert",
      state: "running",
      description: null,
      persona_mbti: null,
      default_model: null,
      system_prompt: null,
      template_name: null,
      last_error: null,
      icon: null,
      icon_name: null,
      icon_url: null,
      color: null,
      config: {},
    }) satisfies OctopAgent,
);
const bots = agents.map(
  (a) =>
    ({
      agent_id: a.agent_id,
      name: a.name,
      is_main: false,
      is_private: false,
    }) satisfies WorkspaceBot,
);
const shared = {
  admin_id: "expert-0",
  member_ids: ["expert-0", "expert-1"],
  reply_mode: "admin_first" as const,
};
const history = {
  thread_id: "handoff",
  title: "发版交接",
  last_active: 1700000000,
  created_at: 1700000000,
  channel_type: "dashboard",
  session_key: "handoff",
  pinned: true,
};

const offline = {
  ...agents[0],
  agent_id: "offline",
  name: "离线专家",
  state: "stopped",
};

function setupDirectory(historyAgents = agents) {
  vi.spyOn(octopThreadsApi, "list").mockImplementation(async (agentId) => [
    agentId === "offline"
      ? {
          ...history,
          thread_id: "retained",
          title: "离线时仍可读",
          has_messages: false,
          last_active: 0,
        }
      : agentId === "expert-2"
      ? {
          ...history,
          thread_id: "team-chat",
          title: "小组协作记录",
          pinned: false,
        }
      : { ...history, thread_id: "remote", title: "合规复核", pinned: false },
  ]);
  const onSelect = vi.fn(),
    onSelectGroup = vi.fn(),
    onCreateGroup = vi.fn(),
    onNewChat = vi.fn();
  render(
    <MemoryRouter>
      <SessionList
        workspaceDirectory
        agents={agents}
        historyAgents={historyAgents}
        activeAgentId="expert-0"
        activeId="handoff"
        sessions={[toSession(history)]}
        hasMore={false}
        loadingMore={false}
        onLoadMore={vi.fn()}
        onFetchAllSessions={vi.fn()}
        onSelect={onSelect}
        onAgentSelect={vi.fn()}
        onNewChat={onNewChat}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        onPin={vi.fn()}
        onFork={vi.fn()}
        freeGroupBots={bots}
        freeGroups={[
          {
            ...shared,
            group_id: "group-1",
            name: "验收讨论",
            group_kind: "chat",
          },
          { ...shared, group_id: "legacy", name: "早期群聊" },
          {
            ...shared,
            group_id: "task-1",
            name: "团队交付任务",
            group_kind: "task",
          },
        ]}
        onSelectGroup={onSelectGroup}
        onCreateGroup={onCreateGroup}
        onEditGroup={vi.fn()}
        onDeleteGroup={vi.fn()}
      />
    </MemoryRouter>,
  );
  return { onSelect, onSelectGroup, onCreateGroup, onNewChat };
}

describe("the conversation workspace", () => {
  it("opens an unavailable expert's named empty history without offering that expert for a new chat", async () => {
    const user = userEvent.setup();
    const { onSelect } = setupDirectory([...agents, offline]);
    await user.type(screen.getByRole("searchbox"), "离线时");
    await user.click(await screen.findByText("离线时仍可读"));
    expect(onSelect).toHaveBeenCalledWith("retained", "offline");
    await user.click(screen.getByRole("button", { name: "新建消息" }));
    await user.click(await screen.findByText("新建单聊"));
    expect(
      await screen.findByRole("menuitem", { name: "审核专家" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "离线专家" }),
    ).not.toBeInTheDocument();
  });

  it("opens real threads with their expert and keeps task groups out of every filter", async () => {
    const user = userEvent.setup();
    const { onSelect, onSelectGroup } = setupDirectory();
    expect(screen.getByRole("heading", { name: "消息" })).toBeInTheDocument();
    expect(screen.queryByText("发版交接")).not.toBeInTheDocument();
    expect(screen.queryByText("合规复核")).not.toBeInTheDocument();
    const experts = within(screen.getByRole("region", { name: "专家" }));
    await user.click(
      experts.getByRole("button", { name: "展开 规划专家 的对话历史" }),
    );
    expect(experts.getByText("发版交接")).toBeVisible();
    await user.click(
      await experts.findByRole("button", { name: "展开 审核专家 的对话历史" }),
    );
    await user.click(experts.getByText("合规复核"));
    expect(onSelect).toHaveBeenCalledWith("remote", "expert-1");
    expect(screen.queryByText("团队交付任务")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "群聊", exact: true }));
    expect(screen.queryByText("发版交接")).not.toBeInTheDocument();
    await user.click(screen.getByText("小组协作记录"));
    expect(onSelect).toHaveBeenCalledWith("team-chat", "expert-2");
    await user.click(screen.getByText("早期群聊"));
    expect(onSelectGroup).toHaveBeenCalledWith("legacy");
    await user.click(screen.getByRole("button", { name: "单聊", exact: true }));
    expect(screen.queryByText("验收讨论")).not.toBeInTheDocument();
    expect(screen.queryByText("小组协作记录")).not.toBeInTheDocument();
    const search = screen.getByRole("searchbox");
    await user.type(search, "审核专家");
    expect(screen.getByText("合规复核")).toBeInTheDocument();
    expect(screen.queryByText("发版交接")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "全部", exact: true }));
    expect(screen.getByText("验收讨论")).toBeInTheDocument();
  });
  it("routes both new-conversation actions to the existing composers", async () => {
    const user = userEvent.setup();
    const { onNewChat, onCreateGroup } = setupDirectory();
    await user.click(screen.getByRole("button", { name: "新建消息" }));
    const direct = await screen.findByText("新建单聊");
    await user.click(direct);
    await user.click(await screen.findByRole("menuitem", { name: "审核专家" }));
    expect(onNewChat).toHaveBeenCalledWith("expert-1");
    await user.click(screen.getByRole("button", { name: "新建消息" }));
    await user.click(
      await screen.findByRole("menuitem", { name: /新建.*群聊/ }),
    );
    expect(onCreateGroup).toHaveBeenCalledOnce();
  });
});
