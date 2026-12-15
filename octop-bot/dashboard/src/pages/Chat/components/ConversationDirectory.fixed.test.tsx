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
];
const histories: Record<string, Session[]> = {
  other: [session("other-old", "其他历史")],
  code: [session("code-old", "代码历史", true)],
  "personal-chief": [session("chief-old", "登录问题历史")],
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
      bots={[]}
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
    expect(screen.getByRole("button", { name: "其他历史" })).toBeVisible();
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
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索消息" }), {
      target: { value: "登录问题" },
    });
    expect(screen.getByRole("button", { name: "登录问题历史" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "其他历史" }),
    ).not.toBeInTheDocument();
  });
});
