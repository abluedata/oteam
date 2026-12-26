import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import ChatComposerChrome from "./ChatComposerChrome";
import { sendTurn } from "../hooks/chatStore";
import { message } from "@/utils/antdMessage";

vi.mock("../hooks/chatStore", () => ({ sendTurn: vi.fn() }));
vi.mock("@/utils/antdMessage", () => ({ message: { warning: vi.fn() } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const props = {
  agent: { agent_id: "agent" },
  threadId: "thread",
  sessionUsage: null,
  outcome: {
    id: "previous",
    phase: "ended",
    status: "failed" as const,
    provider_status: 524,
    resume_count: 1,
    can_resume: true,
  },
};

it("offers a single manual continuation only when both the thread and checkpoint permit it", () => {
  const { rerender } = render(
    <ChatComposerChrome {...props} canResume={false} />,
  );
  expect(screen.getByText(/HTTP 524/)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  rerender(
    <ChatComposerChrome
      {...props}
      canResume
      outcome={{ ...props.outcome, can_resume: false }}
    />,
  );
  expect(screen.queryByRole("button")).toBeNull();
  rerender(<ChatComposerChrome {...props} canResume />);
  fireEvent.click(screen.getByRole("button", { name: "chat.turn.resume" }));
  expect(sendTurn).toHaveBeenCalledTimes(1);
  const [thread, request, agent] = vi.mocked(sendTurn).mock.calls[0];
  expect([thread, agent]).toEqual(["thread", "agent"]);
  if (typeof request === "string") throw new Error("Expected resume_turn");
  expect(request.resumeTurnId).toBe("previous");
  request.onRejected?.();
  expect(message.warning).toHaveBeenCalledWith("chat.turn.rejected");
});

it("keeps usage and failure details but never offers a bridge resume", () => {
  render(
    <ChatComposerChrome
      {...props}
      canResume
      sessionUsage={{ total_tokens: 42 }}
      agent={{ ...props.agent, bridge: true }}
    />,
  );
  expect(screen.getByText(/42 chatUsage.total/)).toBeTruthy();
  expect(screen.getByText(/HTTP 524/)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

it("only offers a new iteration budget for a resumable checkpoint", () => {
  const outcome = {
    ...props.outcome,
    status: "limit_reached" as const,
    recursion_limit: 100,
    provider_status: undefined,
  };
  const { rerender } = render(
    <ChatComposerChrome {...props} canResume outcome={outcome} />,
  );
  expect(screen.getByText("chat.turn.limit_reached (100)")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "chat.turn.newBudget" }),
  ).toBeTruthy();
  rerender(
    <ChatComposerChrome
      {...props}
      canResume
      outcome={{ ...outcome, can_resume: false }}
    />,
  );
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByText("chat.turn.limitHint")).toBeTruthy();
});

it("leaves approval pauses to the normal card and distinguishes interrupted history", () => {
  const outcome = {
    ...props.outcome,
    status: "running" as const,
    can_resume: false,
  };
  const { rerender } = render(
    <ChatComposerChrome
      {...props}
      outcome={{ ...outcome, phase: "waiting_approval" }}
    />,
  );
  expect(screen.queryByRole("alert")).toBeNull();
  for (const phase of ["waiting", "resuming", "unconfirmed"]) {
    rerender(<ChatComposerChrome {...props} outcome={{ ...outcome, phase }} />);
    expect(screen.getByText("chat.turn." + phase)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  }
});
