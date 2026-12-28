import { render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import type { OctopAgent } from "../../../context/AgentContext";
import {
  CHAT_SIDEBAR_WIDTH_KEY,
  useChatSidebarState,
} from "../hooks/useChatSidebarState";
import { DirectoryActivityProvider } from "./DirectoryActivityProvider";
import { SingleConversationRow } from "./ConversationDirectoryAssistant";

vi.mock("../../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "Asia/Shanghai",
}));

const expert = {
  agent_id: "dev",
  name: "产品研发",
  description: "研发说明",
  config: {},
  state: "running",
} as OctopAgent;
const review = {
  ...expert,
  agent_id: "qa",
  name: "测试",
  description: "复测说明",
};
const at = Date.parse("2026-03-10T11:29:00Z");
const message = {
  id: "m",
  timestamp: at,
  role: "user" as const,
  content: "核实首页布局",
};
const handoff = {
  link_id: 5,
  group_id: "g1",
  agent_id: "chief",
  source_id: "main",
  source_kind: "chat_thread",
  personal_chat: true,
  title: "优化聊天目录",
  created_at: at / 1000,
  strategy: "partition",
  selected_expert_ids: ["dev", "qa"],
  execution_steps: [{ agent: "dev", expert_name: "产品研发" }],
} as LinkedTaskMessage;

function Rows() {
  return (
    <>
      <SingleConversationRow agent={expert} active onOpen={vi.fn()} />
      <SingleConversationRow agent={review} active={false} onOpen={vi.fn()} />
    </>
  );
}

afterEach(() => {
  vi.useRealTimers();
  localStorage.removeItem(CHAT_SIDEBAR_WIDTH_KEY);
});

describe("message directory preview", () => {
  it("credits an expert's private assignment without naming the chief", () => {
    render(
      <DirectoryActivityProvider
        ownerId={1}
        chiefId="chief"
        linkedTasks={[{ ...handoff, agent_id: "qa" }]}
      >
        <Rows />
      </DirectoryActivityProvider>,
    );
    expect(screen.getByText(/专家任务.*优化聊天目录/)).toBeVisible();
    expect(screen.queryByText(/小o 移交/)).toBeNull();
  });

  it("shows the last visible chat text and server-local time without exposing tool output", () => {
    vi.useFakeTimers();
    vi.setSystemTime(at + 3600000);
    render(
      <DirectoryActivityProvider
        activeAgentId="dev"
        ownerId={1}
        messages={[
          message,
          {
            ...message,
            id: "tool",
            role: "tool",
            content: "private diagnostic",
          },
          {
            ...message,
            id: "thinking",
            role: "assistant",
            content: "hidden reasoning",
            contentBlocks: [{ type: "thinking", content: "hidden reasoning" }],
          },
        ]}
      >
        <Rows />
      </DirectoryActivityProvider>,
    );
    const row = screen.getByRole("button", { name: "产品研发" });
    expect(row).toHaveAttribute("aria-current", "true");
    expect(within(row).getByText(message.content)).toBeVisible();
    expect(within(row).getByText("19:29")).toBeVisible();
    expect(screen.queryByText("private diagnostic")).toBeNull();
    expect(screen.queryByText("hidden reasoning")).toBeNull();
    expect(screen.getByText("复测说明")).toBeVisible();
  });

  it("does not replace a newer handoff with an older conversation on navigation", () => {
    const { rerender } = render(
      <DirectoryActivityProvider
        ownerId={1}
        activeAgentId="chief"
        linkedTasks={[handoff]}
      >
        <Rows />
      </DirectoryActivityProvider>,
    );
    rerender(
      <DirectoryActivityProvider
        ownerId={1}
        activeAgentId="dev"
        messages={[{ ...message, timestamp: at - 10000 }]}
      >
        <Rows />
      </DirectoryActivityProvider>,
    );
    expect(screen.getByText(/小o 移交.*优化聊天目录/)).toBeVisible();
    rerender(
      <DirectoryActivityProvider
        ownerId={1}
        activeAgentId="chief"
        linkedTasks={[{ ...handoff, revoked: true }]}
      >
        <Rows />
      </DirectoryActivityProvider>,
    );
    expect(screen.queryByText(/小o 移交/)).toBeNull();
    expect(screen.getByText(message.content)).toBeVisible();
  });

  it("associates handoffs only with actual recipients and never previews a private execution transcript", () => {
    render(
      <DirectoryActivityProvider
        ownerId={1}
        activeAgentId="dev"
        assignment
        messages={[message]}
        linkedTasks={[handoff]}
      >
        <Rows />
      </DirectoryActivityProvider>,
    );
    expect(
      within(screen.getByRole("button", { name: "产品研发" })).getByText(
        /小o 移交.*优化聊天目录/,
      ),
    ).toBeVisible();
    expect(screen.queryByText(message.content)).toBeNull();
    expect(screen.getByText("复测说明")).toBeVisible();
  });

  it("keeps the latest direct message while switching rows and clears it on account change", () => {
    const { rerender } = render(
      <DirectoryActivityProvider
        ownerId={1}
        activeAgentId="dev"
        messages={[message]}
        linkedTasks={[{ ...handoff, created_at: at / 1000 - 1 }]}
      >
        <Rows />
      </DirectoryActivityProvider>,
    );
    expect(screen.getByText(message.content)).toBeVisible();
    const other = (ownerId: number) => (
      <DirectoryActivityProvider
        ownerId={ownerId}
        activeAgentId="qa"
        messages={[]}
      >
        <Rows />
      </DirectoryActivityProvider>
    );
    rerender(other(1));
    expect(screen.getByText(message.content)).toBeVisible();
    rerender(other(2));
    expect(screen.queryByText(message.content)).toBeNull();
    expect(screen.getByText("研发说明")).toBeVisible();
  });

  it.each([
    [null, 300],
    ["224", 224],
    ["350", 350],
  ])(
    "uses the roomier default without overwriting a saved width %s",
    (stored, expected) => {
      if (stored) localStorage.setItem(CHAT_SIDEBAR_WIDTH_KEY, stored);
      const { result } = renderHook(() => useChatSidebarState(false));
      expect(result.current.sidebarWidth).toBe(expected);
      expect(localStorage.getItem(CHAT_SIDEBAR_WIDTH_KEY)).toBe(stored);
    },
  );
});
