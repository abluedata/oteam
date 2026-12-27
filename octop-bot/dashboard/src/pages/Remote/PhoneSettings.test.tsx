import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OctopUser } from "../../api/modules/auth";
import { devicesApi } from "../../api/modules/remote/desktop";
import type { Target } from "../../api/modules/remote/types";
import { buildNavSections, isGroupedNavKey } from "../../layouts/sidebarNav";
import { editorFromCatalog } from "../../layouts/sidebarNavLayout";
import { routeConfigs } from "../../routes";
import { pathPermissionKeys, PERM } from "../../utils/permissions";
import { DeviceManager } from "./DeviceManager";

vi.mock("../../api/modules/remote/desktop", () => ({
  devicesApi: {
    list: vi.fn(),
    cloud: vi.fn(),
    targets: vi.fn(),
    invite: vi.fn(),
    approve: vi.fn(),
    revoke: vi.fn(),
    cancel: vi.fn(),
  },
}));
vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));

const task: Target = {
  target_type: "team_task",
  target_id: "a",
  title: "Review order",
  status: "waiting",
  capabilities: ["pair", "pause", "append"],
};
const archived = {
  ...task,
  target_id: "b",
  status: "completed",
  title: "Archived order",
  capabilities: ["pair"],
};
const device = {
  name: "Pixel",
  device_id: "first",
  verification_code: "012345",
  status: "pending" as const,
  last_seen_at: null,
  targets: [task],
};
const online = { available: true, enabled: true, online: true };
const invite = {
  pairing_id: "invite",
  device_id: "first",
  code: "TEMPORARY",
  phone_route: "test-route",
  phone_origin: "https://oteam.ablue.top",
  expires_at: Date.now() / 1000 + 120,
};
const button = (name: string) => screen.getByRole("button", { name });
const toggle = () =>
  screen.getByRole("checkbox", { name: "remote.cloudToggle" });

beforeEach(() => {
  vi.mocked(devicesApi.cloud).mockResolvedValue(online);
  vi.mocked(devicesApi.list).mockResolvedValue({ devices: [] });
  vi.mocked(devicesApi.targets).mockResolvedValue({ items: [task, archived] });
  vi.mocked(devicesApi.invite).mockResolvedValue(invite);
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("links desktop settings under the same permissions as task control, including saved layouts", () => {
  const user = { role: "user", permissions: ["octop_bot"] } as OctopUser;
  const path = "/settings/phone";
  const key = "phone-settings";
  const keys = (u: OctopUser) =>
    buildNavSections(u).flatMap((s) => s.items.map((i) => i.key));
  expect(keys(user)).not.toContain(key);
  vi.stubGlobal("octopDesktop", { isDesktop: true });
  expect(isGroupedNavKey(key)).toBe(true);
  expect(
    buildNavSections(user).find((s) => s.id === "settings")?.items,
  ).toContainEqual(expect.objectContaining({ key, path }));
  expect(routeConfigs.some((r) => r.path === path)).toBe(true);
  expect(pathPermissionKeys(path)).toEqual(PERM.octopBotGroups);
  expect(keys({ ...user, permissions: [] })).not.toContain(key);
  const layout = { groups: [{ id: "settings" }], items: [{ key: "chat" }] };
  expect(
    editorFromCatalog(buildNavSections(user), layout).itemsByGroup.settings,
  ).toContain(key);
  expect(
    editorFromCatalog(buildNavSections(user), {
      ...layout,
      items: [{ key, hidden: true }],
    }).hidden,
  ).toContain(key);
});

it("waits for opt-in and an online host, then fetches current tasks without granting any", async () => {
  vi.mocked(devicesApi.cloud).mockResolvedValue({
    ...online,
    online: false,
    enabled: false,
  });
  render(<DeviceManager />);
  await screen.findByText("remote.cloudHint");
  expect(toggle()).not.toBeChecked();
  expect(screen.queryByRole("button", { name: "remote.invite" })).toBeNull();
  vi.mocked(devicesApi.cloud).mockResolvedValue({ ...online, online: false });
  fireEvent.click(toggle());
  await screen.findByText("remote.cloudConnecting");
  expect(devicesApi.cloud).toHaveBeenCalledWith(true);
  expect(button("remote.invite")).toBeDisabled();
  vi.mocked(devicesApi.cloud).mockResolvedValue(online);
  fireEvent.click(button("remote.refreshDevices"));
  await screen.findByText("remote.cloudOnline");
  expect(button("remote.invite")).toBeEnabled();
  expect(devicesApi.invite).not.toHaveBeenCalled();
});

it("shows only pairable items, keeps a checked task visible across filters and never silently adds matches", async () => {
  render(
    <DeviceManager
      targets={[
        archived,
        task,
        { ...task, title: "Forbidden", target_id: "x", capabilities: [] },
      ]}
    />,
  );
  await screen.findByText("remote.cloudOnline");
  fireEvent.click(screen.getByLabelText("remote.limitPhone"));
  expect(screen.queryByText(/Forbidden/)).toBeNull();
  expect(screen.getByText("remote.viewOnly")).toBeVisible();
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: " REVIEW " } });
  expect(screen.queryByText("Archived order")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: /Review order/ }));
  fireEvent.change(search, { target: { value: "Archived" } });
  expect(screen.getByRole("checkbox", { name: /Review order/ })).toBeChecked();
  expect(
    screen.getByRole("checkbox", { name: /Archived order/ }),
  ).not.toBeChecked();
  fireEvent.click(button("remote.invite"));
  await screen.findByText("https://oteam.ablue.top/phone");
  expect(devicesApi.invite).toHaveBeenCalledWith([task]);
  expect(screen.queryByText("TEMPORARY")).toBeNull();
  expect(screen.getByText("Review order")).toBeVisible();
  fireEvent.click(button("remote.cancelInvite"));
  await waitFor(() => expect(devicesApi.cancel).toHaveBeenCalledWith("invite"));
});

it("retires the matching QR when claimed, verifies the pending device and confirms revocation separately", async () => {
  render(<DeviceManager targets={[task]} selected={task} />);
  await screen.findByText("remote.cloudOnline");
  fireEvent.click(button("remote.invite"));
  await screen.findByText("https://oteam.ablue.top/phone");
  vi.mocked(devicesApi.list).mockResolvedValue({
    devices: [{ ...device, device_id: "other" }],
  });
  fireEvent.click(button("remote.refreshDevices"));
  await screen.findByText("012345");
  expect(button("remote.cloudCopy")).toBeVisible();
  vi.mocked(devicesApi.list).mockResolvedValue({ devices: [device] });
  fireEvent.click(button("remote.refreshDevices"));
  await waitFor(() =>
    expect(screen.queryByText("remote.cloudCopy")).toBeNull(),
  );
  expect(devicesApi.approve).not.toHaveBeenCalled();
  vi.mocked(devicesApi.list).mockResolvedValue({
    devices: [{ ...device, status: "approved", verification_code: "" }],
  });
  fireEvent.click(button("remote.approve"));
  await screen.findByText(/remote.device.approved/);
  expect(devicesApi.approve).toHaveBeenCalledWith(device);
  fireEvent.click(button("remote.revoke"));
  expect(devicesApi.revoke).not.toHaveBeenCalled();
  fireEvent.click(button("remote.confirmRevoke"));
  await waitFor(() =>
    expect(devicesApi.revoke).toHaveBeenCalledWith(device.device_id),
  );
});

it("keeps revocation available if target lookup fails and withholds cloud administration from members", async () => {
  vi.mocked(devicesApi.cloud).mockResolvedValue({
    ...online,
    available: false,
  });
  vi.mocked(devicesApi.list).mockResolvedValue({
    devices: [{ ...device, status: "approved" }],
  });
  vi.mocked(devicesApi.targets).mockRejectedValue(new Error("unavailable"));
  render(<DeviceManager />);
  await screen.findByText("remote.listError");
  expect(
    screen.queryByRole("checkbox", { name: "remote.cloudToggle" }),
  ).toBeNull();
  expect(button("remote.revoke")).toBeEnabled();
});

it("distinguishes tasks with the same title in both the invitation and the grant", async () => {
  const first = {
    ...task,
    target_id: "task-12345678",
    updated_at: "2026-12-10T08:00:00Z",
  };
  const second = {
    ...task,
    target_id: "task-87654321",
    updated_at: "2026-12-10T09:00:00Z",
  };
  const { container } = render(<DeviceManager targets={[first, second]} />);
  await screen.findByText("remote.cloudOnline");
  fireEvent.click(screen.getByLabelText("remote.limitPhone"));
  fireEvent.click(screen.getByRole("checkbox", { name: /87654321/ }));
  fireEvent.click(button("remote.invite"));
  await screen.findByText("https://oteam.ablue.top/phone");
  expect(screen.getByText(/87654321/)).toBeVisible();
  expect(screen.queryByText(/12345678/)).toBeNull();
  vi.mocked(devicesApi.list).mockResolvedValue({
    devices: [{ ...device, targets: [second] }],
  });
  fireEvent.click(button("remote.refreshDevices"));
  await screen.findByText("012345");
  const card = container.querySelector('[data-status="pending"]');
  expect(card).toHaveTextContent("87654321");
  expect(card).toHaveTextContent("remote.kind.team_task");
  expect(card).not.toHaveTextContent("12345678");
});

it("does not approve an item that has disappeared from the current account", async () => {
  vi.mocked(devicesApi.list).mockResolvedValue({ devices: [device] });
  const view = render(<DeviceManager targets={[task]} />);
  await screen.findByText("012345");
  expect(button("remote.approve")).toBeEnabled();
  view.rerender(<DeviceManager targets={[archived]} />);
  expect(button("remote.approve")).toBeDisabled();
  expect(button("remote.revoke")).toBeEnabled();
});

it("caps the invitation at 64 scopes even when the next row is found by search", async () => {
  const rows = Array.from({ length: 65 }, (_, i) => ({
    ...task,
    title: "Task " + i,
    target_id: "id-" + i,
  }));
  render(<DeviceManager targets={rows} />);
  await screen.findByText("remote.cloudOnline");
  fireEvent.click(screen.getByLabelText("remote.limitPhone"));
  const boxes = screen.getAllByRole("checkbox", { name: /^Task / });
  for (const box of boxes.slice(0, 64)) fireEvent.click(box);
  expect(boxes[64]).toBeDisabled();
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "Task 64" },
  });
  expect(screen.getByRole("checkbox", { name: /^Task 64/ })).toBeDisabled();
  fireEvent.click(button("remote.clearSelection"));
  const last = screen.getByRole("checkbox", { name: /^Task 64/ });
  expect(last).toBeEnabled();
  expect(button("remote.invite")).toBeDisabled();
  fireEvent.click(last);
  fireEvent.click(button("remote.invite"));
  await waitFor(() =>
    expect(devicesApi.invite).toHaveBeenCalledWith([rows[64]]),
  );
});

it("removes an expired QR and requires a fresh scope choice", async () => {
  vi.useFakeTimers();
  vi.mocked(devicesApi.invite).mockResolvedValue({
    ...invite,
    expires_at: Date.now() / 1000 + 2,
  });
  await act(async () => {
    render(<DeviceManager targets={[task]} selected={task} />);
  });
  await act(async () => {
    fireEvent.click(screen.getByLabelText("remote.limitPhone"));
    fireEvent.click(button("remote.invite"));
  });
  expect(button("remote.cloudCopy")).toBeVisible();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(button("remote.cloudCopy")).toBeVisible();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(screen.queryByText("remote.cloudCopy")).toBeNull();
  expect(button("remote.invite")).toBeDisabled();
  expect(devicesApi.approve).not.toHaveBeenCalled();
});

it("cancels a displayed invitation when the administrator turns off access", async () => {
  render(<DeviceManager targets={[task]} selected={task} />);
  await screen.findByText("remote.cloudOnline");
  fireEvent.click(button("remote.invite"));
  await screen.findByText("https://oteam.ablue.top/phone");
  vi.mocked(devicesApi.cloud).mockResolvedValue({
    ...online,
    enabled: false,
    online: false,
  });
  fireEvent.click(toggle());
  await screen.findByText("remote.cloudHint");
  expect(devicesApi.cloud).toHaveBeenCalledWith(false);
  expect(devicesApi.cancel).toHaveBeenCalledWith(invite.pairing_id);
  expect(screen.queryByText("remote.cloudCopy")).toBeNull();
  expect(devicesApi.revoke).not.toHaveBeenCalled();
});
