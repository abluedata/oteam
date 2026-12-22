import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import type { EgoBrowser } from "../../hooks/useEgoBrowser";
import type { EgoSession } from "../../api/modules/egoBrowser";
import EgoViewport from "./EgoViewport";

const api = vi.hoisted(() => ({
  catalog: vi.fn(async () => ({
    pages: [
      {
        page_id: "p",
        name: "Portal",
        resource: "Demo",
        access: "control",
        autofill: { configured: true, enabled: true },
      },
    ],
    can_manage: false,
    events: [],
  })),
  control: vi.fn(async () => ({})),
  fill: vi.fn(async () => ({ filled: true })),
}));
vi.mock("../../api/modules/egoBrowser", () => ({ egoApi: api }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("./EgoScreen", () => ({ default: () => "preview-image" }));
vi.mock("./EgoManager", () => ({ default: () => null }));

function mount(
  state?: EgoSession["state"],
  access = "control",
  fillPage?: string,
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
