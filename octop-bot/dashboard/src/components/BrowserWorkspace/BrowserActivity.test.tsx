import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { request } from "../../api/request";
import { egoApi } from "../../api/modules/egoBrowser";
import BrowserActivity from "./BrowserActivity";
import PageGrants from "./PageGrants";

vi.mock("../../api/request", () => ({ request: vi.fn(async () => ({})) }));
vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

it("starts collapsed and scrolls five events per page", () => {
  const events = Array.from({ length: 6 }, (_, i) => ({
    action: "event-" + i,
    status: "ok",
    created_at: "2026-01-01T00:00:00Z",
  }));
  render(<BrowserActivity events={events} />);
  const summary = screen.getByText("ego.events");
  expect(summary.closest("details")?.open).toBe(false);
  fireEvent.click(summary);
  expect(summary.closest("details")?.open).toBe(true);
  expect((summary.nextElementSibling as HTMLElement).style.overflowY).toBe(
    "auto",
  );
  expect(screen.getAllByText(/^event-/)).toHaveLength(5);
  fireEvent.click(screen.getByText("2"));
  expect(screen.getByText("event-5")).toBeTruthy();
  expect(screen.queryByText("event-0")).toBeNull();
});

it("requires explicit upgrade and never includes password permission", async () => {
  vi.mocked(request).mockClear();
  const page = {
    page_id: "p",
    name: "Portal",
    resource: "demo",
    url: "https://example.org/",
    access: "control" as const,
    continuous: false,
    version: 1,
  };
  render(
    <PageGrants
      agent="a"
      catalog={{ pages: [page], events: [], can_manage: true }}
      write={(fn) => void fn()}
    />,
  );
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("ego.upgrade"));
  await egoApi.grant("a", page, "view");
  await egoApi.grant("a", page, "deny");
  const bodies = vi
    .mocked(request)
    .mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
  expect(bodies).toEqual(
    ["control", "view", "deny"].map((access) => ({
      agent_id: "a",
      page_id: "p",
      access,
      continuous: access === "control",
    })),
  );
});

it("keeps the old grant format when the running server predates continuous access", async () => {
  vi.mocked(request).mockClear();
  const page = {
    page_id: "v39",
    name: "Older host",
    resource: "",
    url: "https://example.org/",
    access: "control" as const,
    version: 1,
  };
  render(
    <PageGrants
      agent="a"
      catalog={{ pages: [page], events: [], can_manage: true }}
      write={(fn) => void fn()}
    />,
  );
  expect(screen.queryByText("ego.upgrade")).toBeNull();
  expect(screen.getByText("ego.oldServer")).toBeVisible();
  await egoApi.grant("a", page, "view");
  expect(JSON.parse(String(vi.mocked(request).mock.calls[0][1]?.body))).toEqual(
    {
      agent_id: "a",
      page_id: "v39",
      access: "view",
    },
  );
});
