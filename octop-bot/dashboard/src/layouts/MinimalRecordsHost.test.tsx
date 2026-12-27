import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { octopThreadsApi } from "../api/modules/octopThreads";
import MinimalRecordsHost from "./MinimalRecordsHost";

const setActiveAgent = vi.hoisted(() => vi.fn());
vi.mock("../context/AgentContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../context/AgentContext")>()),
  useAgent: () => ({
    agents: [
      { agent_id: "personal", state: "running", is_main: true },
      { agent_id: "local", state: "running", is_owner: true },
      { agent_id: "writer", state: "running", is_owner: false },
    ],
    activeAgentId: "personal",
    setActiveAgent,
  }),
}));
vi.mock("../pages/Chat/components/MinimalAgentSessionNav", () => ({
  default: ({
    onNewChat,
    onFork,
  }: {
    onNewChat: (agent: string) => void;
    onFork: (id: string, agent?: string) => void;
  }) => (
    <>
      <button onClick={() => onNewChat("personal")}>personal new</button>
      <button onClick={() => onFork("old")}>active fork</button>
      <button onClick={() => onNewChat("local")}>owned new</button>
      <button onClick={() => onFork("old", "local")}>owned fork</button>
      <button onClick={() => onNewChat("writer")}>expert new</button>
      <button onClick={() => onFork("old", "writer")}>expert fork</button>
    </>
  ),
}));

function Destination() {
  const { pathname, state } = useLocation();
  return (
    <output>
      {pathname}
      {state?.newChat ? " new" : ""}
    </output>
  );
}
beforeEach(() => {
  vi.spyOn(octopThreadsApi, "fork").mockResolvedValue({
    thread_id: "copy",
    session_key: "copy",
    source_thread_id: "old",
    copied_messages: 1,
    title: null,
    created_at: 1,
    last_active: 1,
  });
  render(
    <MemoryRouter initialEntries={["/experts"]}>
      <MinimalRecordsHost />
      <Destination />
    </MemoryRouter>,
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it.each([
  ["personal new", "personal"],
  ["active fork", "personal"],
  ["owned new", "local"],
  ["owned fork", "local"],
])(
  "redirects stale %s actions to the same assistant",
  async (action, agent) => {
    fireEvent.click(screen.getByText(action));
    await screen.findByText(`/chat/${agent}`);
    expect(setActiveAgent).toHaveBeenCalledWith(agent);
    expect(octopThreadsApi.fork).not.toHaveBeenCalled();
  },
);
it("keeps new and fork actions for other experts", async () => {
  fireEvent.click(screen.getByText("expert new"));
  await screen.findByText("/chat/writer new");
  fireEvent.click(screen.getByText("expert fork"));
  await screen.findByText("/chat/writer/copy");
  expect(octopThreadsApi.fork).toHaveBeenCalledWith("writer", "old", {
    assistant_turns_from_end: 1,
  });
});
