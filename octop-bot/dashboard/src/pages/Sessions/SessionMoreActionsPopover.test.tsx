import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type {
  LocalSessionMessage,
  LocalSessionSummary,
} from "../../api/modules/localSessions";
import { copyText } from "../../utils/copyText";
import { SessionMoreActionsPopover } from "./SessionMoreActionsPopover";

vi.mock("../../utils/copyText", () => ({ copyText: vi.fn(async () => true) }));
vi.mock("../../utils/antdMessage", () => ({
  message: { success: vi.fn(), warning: vi.fn() },
}));

const session = {
  session_key: "codex:root",
  provider: "codex",
  title: "Shared session",
} as LocalSessionSummary;
const user: LocalSessionMessage = {
  role: "user",
  message_id: "u1",
  content: "First",
  thinking: "",
  tool_summary: "",
  model: "",
  created_at: null,
};
const assistant: LocalSessionMessage = {
  ...user,
  role: "assistant",
  message_id: "a1",
  provider: "codex",
  content: "Reply",
  model: "gpt-test",
};

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

it.each([true, false])(
  "attributes overview and Markdown only for mixed assistant providers (mixed=%s)",
  async (mixed) => {
    const messages: LocalSessionMessage[] = [
      user,
      assistant,
      { ...user, message_id: "u2", content: "Second", provider: "antigravity" },
      {
        ...assistant,
        message_id: "a2",
        content: "Review",
        provider: mixed ? "claude_code" : "codex",
        model: "anthropic",
      },
    ];
    render(
      <MemoryRouter>
        <SessionMoreActionsPopover
          session={session}
          messages={messages}
          workspaceId="ws"
          directWorkspace={false}
          narrow={false}
          canSplit={false}
          onOpenWorkspace={vi.fn()}
        />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId("session-more-actions-btn"));
    fireEvent.click(await screen.findByTestId("session-action-overview"));
    const first = await screen.findByTestId("session-overview-turn-1");
    const second = screen.getByTestId("session-overview-turn-2");
    expect(first.textContent?.includes("Codex")).toBe(mixed);
    expect(second.textContent?.includes("Claude Code")).toBe(mixed);
    fireEvent.click(
      within(screen.getByTestId("session-overview-panel")).getByRole("button", {
        name: /返回|common.back/,
      }),
    );
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    fireEvent.click(await screen.findByTestId("session-action-export"));
    const md = vi.mocked(copyText).mock.calls[0][0];
    const headings = md.split("\n").filter((line) => line.startsWith("## "));
    expect(headings).toHaveLength(4);
    expect(headings[0]).not.toContain("(");
    expect(headings[2]).toBe(headings[0]);
    expect(headings[1]).toBe(
      "## workspaceSessions.exportAssistant" +
        (mixed ? " (Codex · gpt-test)" : ""),
    );
    expect(headings[3]).toBe(
      "## workspaceSessions.exportAssistant" + (mixed ? " (Claude Code)" : ""),
    );
  },
);
