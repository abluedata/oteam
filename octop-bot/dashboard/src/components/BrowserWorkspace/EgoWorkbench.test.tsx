import { render, screen, waitFor } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import EgoWorkbench, { EgoSettingsEntry } from "./EgoWorkbench";
const state = vi.hoisted(() => vi.fn());
vi.mock("../../api/modules/egoBrowser", () => ({ egoApi: { state } }));
vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 2 }),
}));
vi.mock("../../context/AgentContext", () => ({
  useAgent: () => ({ activeAgentId: "a" }),
}));
vi.mock("../../hooks/useIsMobile", () => ({ useIsMobile: () => false }));
vi.mock("../AgentSelector", () => ({ default: () => null }));
vi.mock("./EgoViewport", () => ({
  default: ({ browser }: { browser: { session: { session_id: string } } }) => (
    <p>{browser.session.session_id}</p>
  ),
}));
vi.mock("./EgoManager", () => ({ default: () => null }));
vi.mock("./BoundBrowserChat", () => ({
  BoundBrowserChat: ({ agent, thread }: { agent: string; thread: string }) => (
    <p>
      {agent}/{thread}
    </p>
  ),
}));
it("hides the entry while the engine is unavailable", async () => {
  state.mockResolvedValueOnce({ available: false, session: null });
  render(<EgoSettingsEntry visible open={vi.fn()} />);
  await waitFor(() => expect(state).toHaveBeenCalled());
  expect(screen.queryByText("ego-lite")).toBeNull();
});
it("checks query hints against the server before mounting the shared chat and viewport", async () => {
  state.mockResolvedValue({
    available: true,
    session: {
      thread_id: "trusted",
      agent_id: "a",
      session_id: "shared",
      access: "control",
      state: "ready",
    },
  });
  const host = (thread: string) => (
    <MemoryRouter>
      <EgoWorkbench agent="a" thread={thread} />
    </MemoryRouter>
  );
  const { rerender } = render(host("other"));
  await screen.findByRole("alert");
  expect(screen.queryByText("a/other")).toBeNull();
  expect(screen.queryByText("shared")).toBeNull();
  rerender(host("trusted"));
  expect(await screen.findByText("a/trusted")).toBeTruthy();
  expect(screen.getByText("shared")).toBeTruthy();
  rerender(host("other"));
  await screen.findByRole("alert");
  expect(screen.queryByText("shared")).toBeNull();
});

it("binds chat and preview to the same selected team member", async () => {
  state.mockResolvedValue({
    available: true,
    session: null,
    members: ["x", "y"].map((agent) => ({
      parent_agent_id: "a",
      parent_thread_id: "room",
      agent_id: agent,
      thread_id: "room~" + agent,
      session_id: "session-" + agent,
      access: "control",
      state: "ready",
    })),
  });
  render(
    <MemoryRouter>
      <EgoWorkbench agent="a" thread="room" initialSession="session-y" />
    </MemoryRouter>,
  );
  expect(await screen.findByText("y/room~y")).toBeTruthy();
  expect(screen.getByText("session-y")).toBeTruthy();
  expect(screen.queryByText("a/room")).toBeNull();
});
