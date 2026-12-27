import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { octopThreadsApi, type OctopThread } from "../api/modules/octopThreads";
import type { OctopAgent } from "../context/AgentContext";
import MobileAiPanel from "./MobileAiPanel";

const { loadHistory, sendMessage } = vi.hoisted(() => ({
  loadHistory: vi.fn(),
  sendMessage: vi.fn(),
}));
vi.mock("../pages/Chat/hooks/useChat", () => ({
  useChat: () => ({ loadHistory, sendMessage, messages: [] }),
}));
vi.mock("../context/AgentContext", () => ({
  useAgent: () => ({ agents: [{ agent_id: "chief", is_main: true }] }),
}));
vi.mock("./AgentSelector", () => ({ default: () => null }));
vi.mock("../pages/Chat/components/MessageList", () => ({
  default: ({ sessionKey }: { sessionKey: string }) => <p>{sessionKey}</p>,
}));

const thread = (id: string): OctopThread => ({
  thread_id: id,
  title: id,
  session_key: id,
  channel_type: "dashboard",
  last_active: 10,
  created_at: 1,
});
function openPhone(attributes: Partial<OctopAgent>) {
  return render(
    <MobileAiPanel
      activeAgent={{ agent_id: "bot", ...attributes } as OctopAgent}
      device={null}
      streamActive={false}
      onClose={vi.fn()}
    />,
  );
}

beforeEach(() => {
  vi.spyOn(octopThreadsApi, "list").mockResolvedValue([
    { ...thread("main"), is_active: true },
  ]);
  vi.spyOn(octopThreadsApi, "create").mockResolvedValue(thread("phone"));
  vi.spyOn(octopThreadsApi, "rebind").mockResolvedValue(thread("main"));
  vi.spyOn(octopThreadsApi, "patch").mockResolvedValue(thread("phone"));
});
afterEach(() => {
  cleanup();
  localStorage.removeItem("octop:remote-android:ai-thread");
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it.each([{ is_main: true }, { is_owner: true, kind: "expert" }])(
  "keeps phone messages and tool policy off the fixed conversation for %o",
  async (attributes) => {
    const panel = openPhone(attributes);
    await screen.findByText("phone");
    expect(octopThreadsApi.create).toHaveBeenCalledWith("bot", {
      rebind: false,
    });
    expect(octopThreadsApi.patch).toHaveBeenCalledExactlyOnceWith(
      "bot",
      "phone",
      expect.objectContaining({ hitl_policy: expect.anything() }),
    );
    expect(loadHistory).toHaveBeenCalledExactlyOnceWith("phone");
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "hello" },
    });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(sendMessage).toHaveBeenCalledWith(
      "hello",
      "",
      "bot",
      undefined,
      "phone",
    );

    panel.unmount();
    vi.mocked(octopThreadsApi.list).mockResolvedValue([
      { ...thread("main"), is_active: true },
      thread("phone"),
    ]);
    openPhone(attributes);
    await screen.findByText("phone");
    expect(octopThreadsApi.create).toHaveBeenCalledTimes(1);
    expect(octopThreadsApi.rebind).not.toHaveBeenCalled();
    expect(octopThreadsApi.patch).toHaveBeenCalledTimes(1);
  },
);

it.each([
  { is_owner: false },
  { is_owner: true, kind: "team" },
  { is_owner: true, bridge: true },
])("continues using the selected conversation for %o", async (attributes) => {
  openPhone(attributes);
  await screen.findByText("main");
  expect(octopThreadsApi.rebind).toHaveBeenCalledWith("bot", "main");
  expect(octopThreadsApi.create).not.toHaveBeenCalled();
});
