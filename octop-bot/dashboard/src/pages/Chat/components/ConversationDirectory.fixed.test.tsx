import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { OctopAgent } from "../../../context/AgentContext";
import type { Session } from "../hooks/useSessions";
import ConversationDirectory from "./ConversationDirectory";

function agent(id: number, agent_id: string, name: string): OctopAgent {
  return {
    id,
    agent_id,
    name,
    description: null,
    persona_mbti: null,
    default_model: null,
    system_prompt: null,
    template_name: null,
    state: "running",
    last_error: null,
    icon: null,
    icon_name: null,
    icon_url: null,
    color: null,
    config: {},
  };
}

function session(id: string, name: string, pinned = false): Session {
  return {
    id,
    threadId: id,
    name,
    pinned,
    updatedAt: null,
    channelType: "dashboard",
  };
}

const agents = [
  agent(1, "other", "其他专家"),
  agent(2, "code", "代码专家"),
  agent(3, "personal-chief", "小 O"),
  agent(4, "new", "新专家"),
];
const histories: Record<string, Session[]> = {
  other: [
    session("other-old", "其他历史"),
    session("other-pinned", "置顶的其他历史", true),
  ],
  code: [session("code-old", "代码历史", true)],
  "personal-chief": [
    session("chief-old", "登录问题历史"),
    session("chief-pinned", "置顶的个人记录", true),
  ],
};

function Fixture({ onOpenExpert }: { onOpenExpert: (id: string) => void }) {
  const [query, onQuery] = useState("");
  return (
    <ConversationDirectory
      agents={agents}
      availableAgents={agents}
      personalAssistantId="personal-chief"
      pinnedExpertIds={["code", "personal-chief", "missing"]}
      activeAgentId="personal-chief"
      onOpenExpert={onOpenExpert}
      sessionsFor={(id) => histories[id] ?? []}
      groups={[]}
      bots={[
        {
          agent_id: "personal-chief",
          name: "小 O",
          is_main: true,
          is_private: true,
        },
        {
          agent_id: "other",
          name: "其他专家",
          is_main: false,
          is_private: true,
          avatar: { shape: "gumdrop", color: "blue", source: "character" },
        },
      ]}
      pinnedGroupIds={[]}
      activeGroupId={null}
      query={query}
      onQuery={onQuery}
      loading={false}
      hasMore={false}
      loadingMore={false}
      onLoadMore={vi.fn()}
      onNewDirect={vi.fn()}
      onBrowseExperts={vi.fn()}
      renderSession={(owner, thread) => (
        <button key={thread.id} type="button" data-agent={owner.agent_id}>
          {thread.name}
        </button>
      )}
    />
  );
}

describe("ConversationDirectory fixed chats", () => {
  it("matches assistant and expert avatars by id", () => {
    render(<Fixture onOpenExpert={vi.fn()} />);
    expect(
      screen
        .getByText("小 O")
        .closest("button")
        ?.querySelector('[data-bot-avatar="personal-chief"]'),
    ).toHaveAttribute("data-chief", "true");
    expect(
      screen
        .getByText("其他专家")
        .closest("button")
        ?.querySelector('[data-bot-avatar="other"]'),
    ).toHaveAttribute("data-shape", "gumdrop");
  });

  it("puts the personal assistant first and opens each recipient by its stable id", () => {
    const open = vi.fn();
    render(<Fixture onOpenExpert={open} />);
    const fixed = within(screen.getByRole("region", { name: "固定对话" }));
    const buttons = fixed.getAllByRole("button");
    expect(buttons[0]).toHaveTextContent("小 O");
    expect(buttons[0]).toHaveAttribute("aria-current", "true");
    expect(
      fixed.getAllByRole("button", { name: /小 O 个人助手/ }),
    ).toHaveLength(1);
    fireEvent.click(buttons[0]);
    fireEvent.click(fixed.getByRole("button", { name: "代码专家" }));
    expect(open.mock.calls).toEqual([["personal-chief"], ["code"]]);
    expect(screen.getByRole("button", { name: "新专家" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "其他历史" }),
    ).not.toBeInTheDocument();
  });

  it("opens only one personal chat even with several matching and pinned threads", () => {
    const open = vi.fn();
    render(<Fixture onOpenExpert={open} />);
    expect(
      screen.queryByRole("button", { name: /展开 小 O/ }),
    ).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "小 O" },
    });
    expect(screen.queryByText("登录问题历史")).not.toBeInTheDocument();
    expect(screen.queryByText("置顶的个人记录")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /小 O 个人助手/ }));
    expect(open).toHaveBeenCalledWith("personal-chief");
  });

  it("keeps every ordinary expert on one row and expands only that expert's history", () => {
    const open = vi.fn();
    render(<Fixture onOpenExpert={open} />);
    const experts = within(screen.getByRole("region", { name: "专家" }));
    expect(experts.getAllByRole("button", { name: "其他专家" })).toHaveLength(
      1,
    );
    expect(screen.queryByText("置顶的其他历史")).not.toBeInTheDocument();

    fireEvent.click(experts.getByRole("button", { name: "其他专家" }));
    expect(open).toHaveBeenCalledWith("other");
    fireEvent.click(
      experts.getByRole("button", { name: "展开 其他专家 的对话历史" }),
    );
    expect(experts.getByText("其他历史")).toBeVisible();
    expect(experts.getByText("置顶的其他历史")).toBeVisible();
    expect(screen.queryByText("代码历史")).not.toBeInTheDocument();

    fireEvent.click(
      experts.getByRole("button", { name: "收起 其他专家 的对话历史" }),
    );
    expect(screen.queryByText("其他历史")).not.toBeInTheDocument();
    expect(experts.getByRole("button", { name: "其他专家" })).toBeVisible();
  });

  it("keeps pinned history under its expert and still searches collapsed history", () => {
    render(<Fixture onOpenExpert={vi.fn()} />);
    expect(
      screen.queryByRole("button", { name: "代码历史" }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "展开 代码专家 的对话历史" }),
    );
    expect(screen.getAllByRole("button", { name: "代码历史" })).toHaveLength(1);
    fireEvent.click(
      screen.getByRole("button", { name: "收起 代码专家 的对话历史" }),
    );
    expect(
      screen.queryByRole("button", { name: "代码历史" }),
    ).not.toBeInTheDocument();
    const search = screen.getByRole("searchbox", { name: "搜索消息" });
    fireEvent.change(search, { target: { value: "其他历史" } });
    const experts = within(screen.getByRole("region", { name: "专家" }));
    expect(experts.getByRole("button", { name: "其他历史" })).toBeVisible();
    expect(experts.getByRole("button", { name: "其他专家" })).toBeVisible();
    fireEvent.change(search, { target: { value: "" } });
    expect(
      screen.queryByRole("button", { name: "其他历史" }),
    ).not.toBeInTheDocument();
    fireEvent.change(search, { target: { value: "登录问题" } });
    expect(screen.queryByText("登录问题历史")).not.toBeInTheDocument();
    expect(screen.queryByText("小 O")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "其他历史" }),
    ).not.toBeInTheDocument();
  });
});
