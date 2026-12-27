import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import type { EgoBrowser } from "../../hooks/useEgoBrowser";
import type { Catalog, EgoSession } from "../../api/modules/egoBrowser";
import EgoViewport from "./EgoViewport";

const api = vi.hoisted(() => ({
  catalog: vi.fn(
    async (): Promise<Catalog> => ({
      pages: [
        {
          page_id: "p",
          name: "Portal",
          url: "https://portal.example/app",
          version: 1,
          resource: "Demo",
          access: "control",
          autofill: { configured: true, enabled: true },
        },
      ],
      can_manage: false,
      events: [],
    }),
  ),
  control: vi.fn(),
  targets: vi.fn(),
  handoff: vi.fn(),
  snapshot: vi.fn(),
  send: vi.fn(),
  navigate: vi.fn(),
  fill: vi.fn(async () => ({ filled: true })),
}));
vi.mock("../../api/modules/egoBrowser", () => ({ egoApi: api }));
vi.mock("../../pages/Chat/ChatRouteContext", () => ({
  useChatNavigate: () => api.navigate,
}));
vi.mock("../../pages/Chat/hooks/chatStore", () => ({
  getSnapshot: api.snapshot,
}));
vi.mock("../../pages/Chat/hooks/useSendMessage", () => ({
  useSendMessage: () => api.send,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("./EgoScreen", () => ({ default: () => "preview-image" }));
vi.mock("./EgoManager", () => ({ default: () => null }));
beforeEach(() => {
  vi.clearAllMocks();
  api.snapshot.mockReturnValue({
    isStreaming: false,
    pendingPlanPath: null,
    messages: [],
  });
});

function mount(
  state?: EgoSession["state"],
  access = "control",
  fillPage?: string,
  extra?: Partial<EgoSession>,
) {
  const session = state
    ? ({
        state,
        access,
        page_id: fillPage,
        can_fill: !!fillPage,
        name: "Portal",
        resource: "Demo",
        session_id: "s",
        agent_id: "a",
        thread_id: "t",
        control_epoch: 3,
        ...extra,
      } as EgoSession)
    : null;
  const browser = {
    available: true,
    scope: "scope",
    agent: "a",
    thread: "t",
    refresh: vi.fn(),
    session,
  } as EgoBrowser;
  render(
    <MemoryRouter>
      <EgoViewport browser={browser} />
    </MemoryRouter>,
  );
  return session;
}
it("waits for the agent instead of starting a new page", async () => {
  mount();
  expect(await screen.findByText("ego.waiting")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Portal" })).toBeNull();
});

it.each(["cli_missing", "skill_missing", "skill_disabled"] as const)(
  "explains %s without asking the user to start a task",
  async (setup_issue) => {
    api.catalog.mockResolvedValueOnce({
      pages: [],
      events: [],
      can_manage: false,
      setup_issue,
    });
    mount();
    expect(await screen.findByText("ego." + setup_issue)).toBeTruthy();
    expect(screen.queryByText("ego.waiting")).toBeNull();
    expect(api.send).not.toHaveBeenCalled();
  },
);

it("continues only on an explicit click, after a successful return to the same idle chat", async () => {
  const s = mount("manual", "control", undefined, { can_continue: true });
  api.control.mockResolvedValueOnce({ ...s, state: "ready", control_epoch: 5 });
  expect(api.send).not.toHaveBeenCalled();
  const button = screen.getByText("ego.releaseContinue");
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() =>
    expect(api.send).toHaveBeenCalledWith(
      "ego.resumeTask",
      "",
      "a",
      undefined,
      "t",
    ),
  );
  expect(api.control).toHaveBeenCalledOnce();
  expect(api.send).toHaveBeenCalledOnce();
});

it.each([
  { session_id: "other" },
  { thread_id: "other" },
  { agent_id: "other" },
  { control_epoch: 3 },
  { can_continue: false },
  { state: "paused" },
  { state: "popup" },
  { access: "view" },
])("never prompts again on an unsafe or stale return %j", async (overrides) => {
  const s = mount("manual", "control", undefined, { can_continue: true });
  api.control.mockResolvedValueOnce({
    ...s,
    state: "ready",
    control_epoch: 5,
    ...overrides,
  });
  fireEvent.click(screen.getByText("ego.releaseContinue"));
  await waitFor(() =>
    expect(screen.getByText("ego.release").closest("button")?.disabled).toBe(
      false,
    ),
  );
  expect(api.send).not.toHaveBeenCalled();
});

it("does not send when a new turn started during confirmation", async () => {
  const s = mount("popup", "control", undefined, { can_continue: true });
  api.snapshot.mockReturnValue({ isStreaming: true });
  api.control.mockResolvedValueOnce({ ...s, state: "ready", control_epoch: 5 });
  fireEvent.click(screen.getByText("ego.showContinue"));
  await screen.findByText("ego.notContinued");
  expect(api.send).not.toHaveBeenCalled();
});

it("transfers only the entered instruction after the new binding is verified", async () => {
  const target = { agent_id: "b", name: "Reviewer", grant_version: 7 };
  api.targets.mockResolvedValueOnce([target]);
  const s = mount("ready", "control", "p", { can_handoff: true });
  api.handoff.mockResolvedValueOnce({
    ...s,
    session_id: "next",
    agent_id: "b",
    thread_id: "fresh",
    can_continue: true,
  });
  fireEvent.click(screen.getByText("ego.handoff"));
  fireEvent.click(await screen.findByText("Reviewer"));
  expect(screen.getByText("ego.handoffSend").closest("button")?.disabled).toBe(
    true,
  );
  fireEvent.change(screen.getByLabelText("ego.nextStep"), {
    target: { value: " Check totals " },
  });
  fireEvent.click(screen.getByText("ego.handoffSend"));
  await waitFor(() => expect(api.handoff).toHaveBeenCalledWith(s, target));
  expect(api.send).toHaveBeenCalledWith(
    "Check totals",
    "",
    "b",
    undefined,
    "fresh",
  );
  expect(api.navigate).toHaveBeenCalledWith("/chat/b/fresh");
});
it.each([
  ["ready", "take"],
  ["manual", "release"],
  ["popup", "show"],
] as const)("only offers panel controls in %s", async (state, action) => {
  const s = mount(state);
  if (state === "ready") expect(screen.getByText("preview-image")).toBeTruthy();
  else expect(screen.queryByText("preview-image")).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.click(screen.getByText("ego." + action));
  await waitFor(() => expect(api.control).toHaveBeenCalledWith(s, action));
});
it("does not offer takeover to a viewer", async () => {
  mount("ready", "view");
  expect(await screen.findByText("ego.view")).toBeTruthy();
  expect(screen.queryByText("ego.take")).toBeNull();
});
it("fills only after the owner clicks and keeps the preview hidden", async () => {
  const session = mount("paused", "control", "p");
  const button = await screen.findByText("ego.fill");
  expect(screen.queryByText("preview-image")).toBeNull();
  expect(api.fill).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(await screen.findByText("ego.filled")).toBeTruthy();
  expect(api.fill).toHaveBeenCalledWith(session);
});
it.each([
  ["paused", "view", "p"],
  ["manual", "control", "p"],
  ["paused", "control", "different-page"],
  ["paused", "control", undefined],
] as const)("hides fill for %s %s %s", async (state, access, page) => {
  mount(state, access, page);
  await waitFor(() =>
    expect(screen.getByText("ego.manage").closest("button")?.disabled).toBe(
      false,
    ),
  );
  expect(screen.queryByText("ego.fill")).toBeNull();
});
