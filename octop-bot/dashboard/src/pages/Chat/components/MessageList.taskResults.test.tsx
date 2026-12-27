import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import type { ChatMessage } from "../hooks/useChat";
import MessageList from "./MessageList";

vi.mock("../../../context/AgentContext", () => ({
  useAgent: () => ({
    agents: [{ agent_id: "expert", name: "项目专家" }],
    activeAgent: { agent_id: "expert", name: "项目专家" },
  }),
}));
vi.mock("./MessageBubble", () => ({
  default: ({ message }: { message: { content: string } }) => (
    <span>{message.content}</span>
  ),
}));
vi.mock("./TurnTimelineRail", () => ({ default: () => null }));

it("shows elapsed time for a live expert after the preceding reply and clears it on end", () => {
  const messages: ChatMessage[] = [
    { id: "old", role: "user", content: "上轮", timestamp: 1 },
    {
      id: "prior",
      role: "assistant",
      content: "上轮回复",
      timestamp: 2,
      status: "done",
    },
  ];
  const { rerender } = render(
    <MessageList
      messages={messages}
      agentId="expert"
      isStreaming
      liveSpeakers={["expert"]}
      thinkingStartedAt={Date.now() - 324000}
    />,
  );
  expect(screen.getByRole("status")).toHaveTextContent(/项目专家.*324/);
  rerender(
    <MessageList
      messages={messages}
      agentId="expert"
      isStreaming
      thinkingStartedAt={Date.now() - 324000}
    />,
  );
  expect(screen.getByRole("status")).toHaveTextContent(/324/);
  rerender(<MessageList messages={messages} agentId="expert" />);
  expect(screen.queryByRole("status")).toBeNull();
});

it("keeps task results in the scrollable transcript below chat messages", () => {
  const user = {
    id: "fixture-1",
    role: "user",
    content: "派活：整理待办",
  } as ChatMessage;
  const result = <div>任务结果：整理了两项待办</div>;
  render(
    <MessageList sessionKey="chat-1" messages={[user]} taskResults={result} />,
  );
  const request = screen.getByText("派活：整理待办");
  const response = screen.getByText("任务结果：整理了两项待办");
  expect(response.closest("[data-message-list-inner]")).toBe(
    request.closest("[data-message-list-inner]"),
  );
  expect(
    request.compareDocumentPosition(response) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("renders task results even when a thread has no regular messages", () => {
  render(
    <MessageList
      sessionKey="chat-1"
      messages={[]}
      taskResults={<div>独立派活结果</div>}
    />,
  );
  expect(screen.getByText("独立派活结果")).toBeTruthy();
});

it("anchors linked tasks inline under their originating turn instead of pinning all to the bottom", () => {
  const base = 1_765_580_000;
  const messages = [
    {
      id: "u1",
      role: "user",
      content: "第一轮需求",
      timestamp: (base + 10) * 1000,
    },
    {
      id: "u2",
      role: "user",
      content: "第二轮闲聊",
      timestamp: (base + 60) * 1000,
    },
  ] as ChatMessage[];
  const tasks = [
    {
      group_id: "g1",
      title: "第一轮任务卡",
      source_message_id: "u1",
      created_at: base + 12,
      status: "completed",
      pending: [],
    },
  ] as unknown as LinkedTaskMessage[];

  render(
    <MessageList
      sessionKey="chat-1"
      messages={messages}
      linkedTasks={tasks}
      renderLinkedTasks={(items, inline) => (
        <div data-inline={String(inline)}>
          {items.map((item) => item.title).join(",")}
        </div>
      )}
    />,
  );

  const turn1 = screen.getByText("第一轮需求");
  const card = screen.getByText("第一轮任务卡");
  const turn2 = screen.getByText("第二轮闲聊");
  expect(card).toHaveAttribute("data-inline", "true");
  expect(
    turn1.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    card.compareDocumentPosition(turn2) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("replaces only the verified assignment's initial execution envelope, never a later user message", () => {
  const messages: ChatMessage[] = [
    { id: "turn:request", role: "user", content: "模型内部指令", timestamp: 1 },
    { id: "more", role: "user", content: "腾讯的那个", timestamp: 2 },
  ];
  const { rerender } = render(
    <MessageList
      messages={messages}
      assignmentBrief={<span>小 O 替你交过来的</span>}
    />,
  );
  expect(screen.queryByText("模型内部指令")).toBeNull();
  expect(screen.getByText("小 O 替你交过来的")).toBeVisible();
  expect(screen.getByText("腾讯的那个")).toBeVisible();
  rerender(<MessageList messages={messages} />);
  expect(screen.getByText("模型内部指令")).toBeVisible();
  rerender(
    <MessageList
      messages={messages.slice(1)}
      historyHasMore
      assignmentBrief={<span>小 O 替你交过来的</span>}
    />,
  );
  expect(screen.getByText("腾讯的那个")).toBeVisible();
});
