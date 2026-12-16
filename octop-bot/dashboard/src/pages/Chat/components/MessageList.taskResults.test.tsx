import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ChatMessage } from "../hooks/useChat";
import MessageList from "./MessageList";

vi.mock("../../../context/AgentContext", () => ({
  useAgent: () => ({ agents: [], activeAgent: null }),
}));
vi.mock("./MessageBubble", () => ({
  default: ({ message }: { message: { content: string } }) => (
    <span>{message.content}</span>
  ),
}));
vi.mock("./TurnTimelineRail", () => ({ default: () => null }));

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
