import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { localSessionsApi } from "../../../api/modules/localSessions";
import { octopBotApi } from "../../../api/modules/octopBot/botWorkspace";
import { octopThreadsApi } from "../../../api/modules/octopThreads";
import { clearSessionCaches } from "../../Sessions/sessionCaches";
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

function setupDirectory(
  historyAgents: OctopAgent[] = agents,
  mainId?: string,
  roster: OctopAgent[] = agents,
) {
  vi.spyOn(octopThreadsApi, "list")
    .mockClear()
    .mockImplementation(async (agentId) => [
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
  const onAgentSelect = vi.fn(),
    onFetchAllSessions = vi.fn(),
    onSelect = vi.fn(),
    onSelectGroup = vi.fn(),
    onCreateGroup = vi.fn(),
    onNewChat = vi.fn();
  render(
    <MemoryRouter>
      <SessionList
        workspaceDirectory
        agents={roster.map((a) =>
          a.agent_id === mainId ? { ...a, is_main: true } : a,
        )}
        historyAgents={historyAgents}
        activeAgentId="expert-0"
        activeId="handoff"
        sessions={[
          toSession({ ...history, turn_active: true, unread_count: 2 }),
        ]}
        hasMore={!!mainId}
        loadingMore={false}
        onLoadMore={vi.fn()}
        onFetchAllSessions={onFetchAllSessions}
        onSelect={onSelect}
        onAgentSelect={onAgentSelect}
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
  return {
    onSelect,
    onSelectGroup,
    onCreateGroup,
    onNewChat,
    onAgentSelect,
    onFetchAllSessions,
  };
}

describe("the conversation workspace", () => {
  it("opens the shared panorama on demand and closes its stream on navigation", async () => {
    const user = userEvent.setup();
    const unsubscribe = vi.fn();
    clearSessionCaches();
    const list = vi.spyOn(localSessionsApi, "list").mockResolvedValue({
      recent: [
        {
          session_key: "oteam:expert-0:remote",
          provider: "oteam",
          provider_label: "Oteam",
          native_id: "remote",
          agent_id: "expert-0",
          thread_id: "remote",
          workspace_id: "ws",
          workspace_name: "工作区",
          workspace_path: "ws",
          cwd: "ws",
          branch: null,
          title: "本地复核",
          preview: "",
          model: "",
          status: "idle",
          is_turn_active: false,
          live_draft_preview: "",
          updated_at: Date.now() / 1000,
          can_resume: true,
          can_cancel: false,
        },
      ],
      workspaces: [],
      engines: [],
      total_sessions: 1,
      running_sessions: 0,
    });
    const subscribe = vi
      .spyOn(localSessionsApi, "subscribe")
      .mockReturnValue(unsubscribe);
    const workspace = vi.spyOn(octopBotApi, "workspace").mockResolvedValue({
      revision: 1,
      pinned: [],
      sections: [],
      chief_id: "expert-0",
      groups: [],
      bots: [bots[0]],
    });
    try {
      setupDirectory();
      expect(list).not.toHaveBeenCalled();
      await user.click(screen.getByRole("button", { name: "会话全景" }));
      const dialog = within(await screen.findByRole("dialog"));
      const original = await dialog.findByRole("link", { name: "原对话" });
      expect(original).toHaveAttribute("href", "/chat/expert-0/remote");
      expect(list).toHaveBeenCalledOnce();
      expect(subscribe).toHaveBeenCalledOnce();
      await user.click(dialog.getByRole("button", { name: "助手全景" }));
      const session = dialog.getByRole("link", { name: /本地复核/ });
      expect(session).toHaveAttribute(
        "href",
        "/sessions/s/oteam%3Aexpert-0%3Aremote",
      );
      await user.click(session);
      expect(unsubscribe).toHaveBeenCalledOnce();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    } finally {
      list.mockRestore();
      subscribe.mockRestore();
      workspace.mockRestore();
      clearSessionCaches();
    }
  });

  it("opens each owned local expert directly while shared and bridge experts keep histories and new chat", async () => {
    const user = userEvent.setup();
    const roster = [
      { ...agents[0], is_owner: true },
      {
        ...agents[1],
        is_owner: true,
        kind: "managed",
        config: { managed_runner: "codex" },
      },
      { ...agents[2], is_owner: true },
      { ...agents[0], agent_id: "chief", name: "小 O" },
      {
        ...agents[1],
        agent_id: "peer",
        name: "共享同事",
        is_owner: false,
        is_shared: true,
      },
      {
        ...agents[1],
        agent_id: "bridge:peer:coder",
        name: "云端同事",
        is_owner: true,
        bridge: true,
      },
    ];
    const { onAgentSelect, onSelect, onFetchAllSessions, onNewChat } =
      setupDirectory(
        [...roster, { ...offline, is_owner: true }],
        "chief",
        roster,
      );
    await screen.findByText("小组协作记录");
    expect(screen.queryByText("加载更多消息")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /展开 (规划|审核)专家/ }),
    ).toBeNull();
    await user.click(screen.getByText("规划专家"));
    await user.click(screen.getByText("审核专家"));
    await user.click(screen.getByText("离线专家"));
    expect(onAgentSelect.mock.calls).toEqual([
      ["expert-0"],
      ["expert-1"],
      ["offline"],
    ]);
    expect(onSelect).not.toHaveBeenCalled();
    await user.type(screen.getByRole("searchbox"), "发版");
    expect(screen.queryByText("规划专家")).toBeNull();
    expect(screen.queryByText("发版交接")).toBeNull();
    expect(onFetchAllSessions).not.toHaveBeenCalled();
    await user.clear(screen.getByRole("searchbox"));
    for (const name of ["共享同事", "云端同事"])
      expect(
        screen.getByRole("button", { name: "展开 " + name + " 的对话历史" }),
      ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "新建消息" }));
    await user.click(await screen.findByText("新建单聊"));
    await waitFor(() =>
      expect(screen.getByRole("menuitem", { name: "云端同事" })).toBeVisible(),
    );
    expect(
      screen.queryByRole("menuitem", { name: /规划专家|审核专家|小 O/ }),
    ).toBeNull();
    await user.click(screen.getByRole("menuitem", { name: "共享同事" }));
    expect(onNewChat).toHaveBeenCalledWith("peer");
    expect(
      vi.mocked(octopThreadsApi.list).mock.calls.map(([id]) => id),
    ).not.toContain("expert-1");
  });

  it("keeps expert management without exposing new chat or old threads in the expert list", async () => {
    const user = userEvent.setup();
    const roster = agents.map((a) => ({ ...a, is_owner: true }));
    const { onAgentSelect } = setupDirectory(roster, "expert-1", roster);
    await user.click(screen.getByTitle("按专家浏览"));
    await user.click(
      await screen.findByRole("menuitem", { name: "按专家浏览" }),
    );
    expect(screen.queryByText("发版交接")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "chatWelcome.newChat" }),
    ).toBeNull();
    await user.click(screen.getByText("规划专家"));
    expect(onAgentSelect).toHaveBeenCalledWith("expert-0");
    await user.click(screen.getByRole("button", { name: "common.more" }));
    await waitFor(() => expect(screen.getByText("编辑专家")).toBeVisible());
    expect(screen.getByText("chat.expertPin")).toBeVisible();
  });

  it("keeps the main assistant when its directory history is not present", async () => {
    const user = userEvent.setup();
    const { onAgentSelect } = setupDirectory(agents.slice(1), "expert-0");
    await user.click(screen.getByRole("button", { name: /规划专家 个人助手/ }));
    expect(onAgentSelect).toHaveBeenCalledWith("expert-0");
  });

  it("skips history lookups when only the history roster identifies the main assistant", async () => {
    const user = userEvent.setup();
    const historyRoster = agents.map((a) =>
      a.agent_id === "expert-1" ? { ...a, is_main: true } : a,
    );
    const { onAgentSelect } = setupDirectory(historyRoster);
    await user.click(screen.getByRole("button", { name: /审核专家 个人助手/ }));
    expect(onAgentSelect).toHaveBeenCalledWith("expert-1");
    expect(
      vi.mocked(octopThreadsApi.list).mock.calls.map(([id]) => id),
    ).not.toContain("expert-1");
  });

  it("excludes the main assistant from new chats and directory history fetches", async () => {
    const user = userEvent.setup();
    const { onNewChat } = setupDirectory(agents, "expert-1");
    expect(await screen.findByText("小组协作记录")).toBeVisible();
    expect(
      vi.mocked(octopThreadsApi.list).mock.calls.map(([id]) => id),
    ).not.toContain("expert-1");
    await user.click(screen.getByRole("button", { name: "新建消息" }));
    await user.click(await screen.findByText("新建单聊"));
    const expert = await screen.findByRole("menuitem", { name: "规划专家" });
    expect(
      screen.queryByRole("menuitem", { name: "审核专家" }),
    ).not.toBeInTheDocument();
    await user.click(expert);
    expect(onNewChat).toHaveBeenCalledWith("expert-0");
  });

  it("keeps one live assistant row when browsing experts, without exposing or paging old sessions", async () => {
    const user = userEvent.setup();
    const { onAgentSelect, onFetchAllSessions, onSelect } = setupDirectory(
      agents,
      "expert-0",
    );
    const assistant = () =>
      screen.getByRole("button", { name: /规划专家 个人助手/ });
    expect(
      within(assistant()).getByLabelText("chat.sessionWorking"),
    ).toBeVisible();
    expect(within(assistant()).getByText("2")).toBeVisible();
    expect(screen.queryByText("加载更多消息")).not.toBeInTheDocument();
    await user.click(assistant());
    await user.click(screen.getByTitle("按专家浏览"));
    await user.click(
      await screen.findByRole("menuitem", { name: "按专家浏览" }),
    );
    await user.click(assistant());
    expect(onAgentSelect.mock.calls).toEqual([["expert-0"], ["expert-0"]]);
    expect(screen.queryByText("发版交接")).not.toBeInTheDocument();
    await user.type(screen.getByRole("searchbox"), "发版");
    expect(screen.queryByText("发版交接")).not.toBeInTheDocument();
    expect(screen.queryByText("规划专家")).not.toBeInTheDocument();
    expect(onFetchAllSessions).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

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
