import { render, fireEvent, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { BoundBrowserChat } from "./BrowserWorkspace/BoundBrowserChat";
const { loadHistory, sendMessage } = vi.hoisted(() => ({
  loadHistory: vi.fn(),
  sendMessage: vi.fn(),
}));
vi.mock("../pages/Chat/hooks/useChat", () => ({
  useChat: (thread: string, agent: string) => ({
    loadHistory,
    sendMessage,
    messages: [agent, thread],
  }),
}));
vi.mock("../pages/Chat/components/MessageList", () => ({
  default: ({ messages }: { messages: string[] }) => (
    <p>{messages.join("/")}</p>
  ),
}));
it("reuses the original agent and thread for both history and input", () => {
  render(<BoundBrowserChat agent="agent" thread="original" />);
  expect(screen.getByText("agent/original")).toBeTruthy();
  expect(loadHistory).toHaveBeenCalledWith("original");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "hello" } });
  fireEvent.click(screen.getByRole("button"));
  expect(sendMessage).toHaveBeenCalledWith(
    "hello",
    "",
    "agent",
    undefined,
    "original",
  );
});
