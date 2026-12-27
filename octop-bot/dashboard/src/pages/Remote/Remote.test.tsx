import { webcrypto } from "node:crypto";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { it, expect, vi, beforeEach, afterEach } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { RemoteWorkspace } from "./RemoteWorkspace";
import { DeviceManager } from "./DeviceManager";
import PhonePage from "./PhonePage";
import { devicesApi } from "../../api/modules/remote/desktop";
import { identityStore } from "../../api/modules/remote/identity";
import { connectPhone } from "../../api/modules/remote/phone";
import { pathPermissionKeys, PERM } from "../../utils/permissions";
import { routeConfigs } from "../../routes";

vi.mock("../../api/modules/remote/desktop", () => ({
  devicesApi: {
    invite: vi.fn(),
    list: vi.fn(),
    approve: vi.fn(),
    revoke: vi.fn(),
    cancel: vi.fn(),
  },
}));
vi.mock("../../api/modules/remote/identity", () => ({
  identityStore: { read: vi.fn(), clear: vi.fn(), save: vi.fn() },
  createKeys: vi.fn(),
  journalKey: vi.fn().mockImplementation(async () => testKey),
  forgetJournalKey: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../api/modules/remote/phone", () => ({ connectPhone: vi.fn() }));
vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));

let testKey: CryptoKey;
beforeEach(async () => {
  localStorage.clear();
  vi.stubGlobal("crypto", webcrypto);
  testKey = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
});

const target = {
  target_type: "team_task",
  target_id: "T1",
  run_id: "R3",
  title: "Spring review",
  status: "waiting",
  capabilities: ["append", "stop", "confirm_prototype", "pair"],
  pending_count: 1,
};
const pending = {
  kind: "prototype",
  pending_id: "P1",
  seat_id: "owner",
  revision: 2,
  summary: "Check these changes",
  assignee_id: 4,
  expires_at: Math.floor(Date.now() / 1000) + 600,
};
const snapshot = {
  ...target,
  generation: 7,
  requirements_version: 2,
  through_seq: 40,
  stream_id: "one",
  epoch: 1,
  messages: [
    { message_id: "M1", speaker_id: "Developer", text: "Read 4 files." },
  ],
  pending: [pending],
  steps: [],
  appends: [],
};
function channel() {
  return {
    snapshot: vi.fn().mockResolvedValue(snapshot),
    command: vi.fn().mockImplementation(async (command) => ({
      ...snapshot,
      command_id: command.command_id,
    })),
    subscribe: vi.fn(),
    lookup: vi.fn(),
  };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

it("guards both desktop pages, links goal creation and sends the pending revision for the same seat", async () => {
  for (const path of ["/remote", "/remote/replay"]) {
    expect(routeConfigs.some((r) => r.path === path)).toBe(true);
    expect(pathPermissionKeys(path)).toEqual(PERM.octopBotGroups);
  }
  const api = channel();
  render(
    <MemoryRouter>
      <RemoteWorkspace
        api={api}
        identity="desktop:4"
        targets={[target]}
        onDenied={vi.fn()}
        onManage={vi.fn()}
      />
    </MemoryRouter>,
  );
  expect(screen.getByRole("link", { name: "remote.newGoal" })).toHaveAttribute(
    "href",
    "/octop-bot?new=controlled",
  );
  expect(await screen.findByText("Read 4 files.")).toBeVisible();
  expect(screen.getByText("Check these changes")).toBeVisible();
  fireEvent.click(
    screen.getByRole("button", { name: "remote.action.confirm_prototype" }),
  );
  expect(api.command).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "remote.confirm" }));
  await waitFor(() =>
    expect(api.command).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "confirm_prototype",
        target_id: "T1",
        run_id: "R3",
        generation: 7,
        revision: 2,
        pending_id: "P1",
        seat_id: "owner",
      }),
    ),
  );
});

it("withholds controls from read-only users, including on a legacy task without a run", async () => {
  const api = channel();
  const view = render(
    <RemoteWorkspace
      api={api}
      identity="phone:D"
      targets={[{ ...target, capabilities: [] }]}
      onDenied={vi.fn()}
    />,
  );
  expect(await screen.findByText("Read 4 files.")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "remote.action.stop" }),
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: "remote.action.confirm_prototype" }),
  ).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
  view.rerender(
    <RemoteWorkspace
      api={api}
      identity="phone:D"
      targets={[{ ...target, capabilities: [], run_id: undefined }]}
      onDenied={vi.fn()}
    />,
  );
  expect(screen.queryByText("Read 4 files.")).toBeNull();
  expect(screen.getByText("remote.readOnly")).toBeVisible();
  await waitFor(() => expect(screen.queryByText("remote.syncing")).toBeNull());
});

it("keeps stop immediately available while append is in flight", async () => {
  const api = channel();
  api.command.mockImplementation(() => new Promise(() => {}));
  render(
    <RemoteWorkspace
      api={api}
      identity="phone:D"
      targets={[target]}
      onDenied={vi.fn()}
    />,
  );
  await screen.findByText("Read 4 files.");
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Read only" },
  });
  fireEvent.click(screen.getByRole("button", { name: "remote.action.append" }));
  fireEvent.click(screen.getByRole("button", { name: "remote.action.stop" }));
  await waitFor(() => expect(api.command).toHaveBeenCalledTimes(2));
  expect(
    api.command.mock.calls.map(([command]) => command.kind).sort(),
  ).toEqual(["append", "stop"]);
});

it("scopes invitations to checked items and requires a deliberate desktop confirmation", async () => {
  const device = {
    device_id: "D7",
    name: "My phone",
    verification_code: "471009",
    status: "pending",
    targets: [target],
  };
  vi.mocked(devicesApi.list).mockResolvedValue({ devices: [device] });
  vi.mocked(devicesApi.invite).mockResolvedValue({
    code: "ABCD2345EFGH",
    pairing_id: "I1",
    expires_at: Date.now() / 1000 + 90,
  });
  render(
    <DeviceManager
      targets={[target, { ...target, target_id: "T2", title: "Other" }]}
      selected={target}
    />,
  );
  expect(await screen.findByText("471009")).toBeVisible();
  expect(devicesApi.approve).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "remote.approve" }));
  expect(devicesApi.approve).toHaveBeenCalledWith(device);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "remote.invite" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "remote.invite" }));
  expect(await screen.findByText("ABCD2345EFGH")).toBeVisible();
  expect(devicesApi.invite).toHaveBeenCalledWith([target]);
});

it("does not show login or task content before ready, clears the view and key on revocation", async () => {
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", {
    ...crypto,
    subtle: {},
    getRandomValues: crypto.getRandomValues.bind(crypto),
  });
  vi.mocked(identityStore.read).mockResolvedValue({
    device_id: "D",
    privateKey: {},
  });
  vi.mocked(identityStore.clear).mockResolvedValue(undefined);
  vi.mocked(connectPhone).mockReturnValue(() => {});
  render(<PhonePage />);
  await waitFor(() => expect(connectPhone).toHaveBeenCalledOnce());
  expect(screen.queryByText(target.title)).toBeNull();
  const notify = vi.mocked(connectPhone).mock.calls[0][1];
  await act(async () =>
    notify({ type: "ready", api: channel(), targets: [target] }),
  );
  expect(await screen.findByText("Read 4 files.")).toBeVisible();
  await act(async () => notify({ type: "revoked" }));
  expect(identityStore.clear).toHaveBeenCalled();
  expect(screen.queryByText("Read 4 files.")).toBeNull();
  expect(screen.getByText("remote.revoked")).toBeVisible();
});

it("erases unresolved content when a task disappears from the authorized list", async () => {
  const api = channel();
  api.command.mockRejectedValue(new Error("offline"));
  const props = { api, identity: "phone:D7", onDenied: vi.fn() };
  const view = render(<RemoteWorkspace {...props} targets={[target]} />);
  await screen.findByText("Read 4 files.");
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "confidential update" },
  });
  fireEvent.click(screen.getByRole("button", { name: "remote.action.append" }));
  await screen.findByText("confidential update");
  await waitFor(() => expect(api.lookup).toHaveBeenCalled());
  expect(JSON.stringify(sessionStorage)).not.toContain("confidential update");
  expect(JSON.stringify(localStorage)).not.toContain("confidential update");
  expect(
    Object.keys(localStorage).some((k) => k.startsWith("oteam:remote:[")),
  ).toBe(true);
  view.rerender(<RemoteWorkspace {...props} targets={[]} />);
  expect(screen.queryByText("Read 4 files.")).toBeNull();
  expect(
    Object.keys(localStorage).some((k) => k.startsWith("oteam:remote:[")),
  ).toBe(false);
});

it("shows completed decisions even after the pending card is removed", async () => {
  const api = channel();
  api.snapshot.mockResolvedValue({
    ...snapshot,
    pending: [],
    confirmations: [pending],
  });
  render(
    <RemoteWorkspace
      api={api}
      identity="phone:D"
      targets={[target]}
      onDenied={vi.fn()}
    />,
  );
  await screen.findByText("Read 4 files.");
  expect(screen.getByText("Check these changes")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "remote.action.confirm_prototype" }),
  ).toBeNull();
});

it("keeps the same selected task and draft when summaries reorder", async () => {
  const api = channel();
  const props = { api, identity: "phone:D7", onDenied: vi.fn() };
  const other = {
    ...target,
    target_id: "T2",
    run_id: undefined,
    capabilities: [],
    title: "Different",
  };
  const view = render(<RemoteWorkspace {...props} targets={[target, other]} />);
  await screen.findByText("Read 4 files.");
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Keep this draft" },
  });
  view.rerender(<RemoteWorkspace {...props} targets={[other, target]} />);
  expect(screen.getByDisplayValue("Keep this draft")).toBeVisible();
});

it("requires explicit desktop review before adopting withdrawn phone amendments", async () => {
  const api = channel();
  const stopped = {
    ...target,
    status: "stopped",
    capabilities: ["resume", "append"],
  };
  api.snapshot.mockResolvedValue({
    ...snapshot,
    ...stopped,
    review_required: true,
    review_append_ids: ["C7"],
    appends: [
      {
        command_id: "C7",
        text: "Please keep this request",
        requirements_version: 2,
        applied_step_id: "",
      },
    ],
  });
  render(
    <MemoryRouter>
      <RemoteWorkspace
        api={api}
        identity="desktop:4"
        targets={[stopped]}
        onDenied={vi.fn()}
        onManage={vi.fn()}
      />
    </MemoryRouter>,
  );
  expect(await screen.findByText("remote.reviewWithdrawn")).toBeVisible();
  expect(screen.queryByText("remote.pendingCount")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "remote.action.resume" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "remote.action.resume" }));
  fireEvent.click(screen.getByRole("button", { name: "remote.confirm" }));
  await waitFor(() =>
    expect(api.command).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "resume",
        reviewed_appends: ["C7"],
        generation: 7,
        requirements_version: 2,
      }),
    ),
  );
});

it("remembers only the last allowed selection when the phone window closes", async () => {
  const api = channel();
  const other = { ...target, target_id: "T2", title: "Second task" };
  api.snapshot.mockImplementation(async (row) => ({ ...snapshot, ...row }));
  const props = {
    api,
    identity: "phone:D",
    onDenied: vi.fn(),
    targets: [target, other],
  };
  const view = render(<RemoteWorkspace {...props} />);
  fireEvent.click(screen.getByRole("button", { name: /Second task/ }));
  await waitFor(() =>
    expect(api.snapshot).toHaveBeenCalledWith(other, expect.any(Function)),
  );
  view.unmount();
  sessionStorage.clear();
  api.snapshot.mockClear();
  const second = render(<RemoteWorkspace {...props} />);
  await waitFor(() => expect(api.snapshot).toHaveBeenCalledOnce());
  expect(api.snapshot.mock.calls[0][0]).toEqual(other);
  second.unmount();
  api.snapshot.mockClear();
  render(<RemoteWorkspace {...props} identity="phone:another" />);
  await waitFor(() => expect(api.snapshot).toHaveBeenCalledOnce());
  expect(api.snapshot.mock.calls[0][0]).toEqual(target);
});

it("offers only stop and manual recovery after exceeding the snapshot bound", async () => {
  const api = channel();
  api.snapshot.mockImplementation(async (item, preview) => {
    preview({ ...snapshot, messages: [], pending: [] });
    throw { status: 413 };
  });
  render(
    <RemoteWorkspace
      api={api}
      targets={[target]}
      identity="phone:D"
      onDenied={vi.fn()}
    />,
  );
  await screen.findByText("remote.snapshotError");
  expect(screen.queryByText("remote.syncing")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "remote.action.stop" }));
  await waitFor(() =>
    expect(api.command).toHaveBeenCalledWith(
      expect.objectContaining({ generation: 7, kind: "stop" }),
    ),
  );
});

it("rechecks inactive authorized targets on a new connection without resending or losing missing commands", async () => {
  const { loadCommands, storeCommand } = await import(
    "../../api/modules/remote/journal"
  );
  const identity = "phone:D";
  const other = { ...target, target_id: "T2", title: "Second" };
  const missing = { ...target, target_id: "T3", title: "Third" };
  const active = () => true;
  const pending = {
    ...missing,
    text: "stored only",
    kind: "append",
    command_id: "C3",
  };
  await storeCommand(
    identity,
    { ...other, kind: "stop", command_id: "C2" },
    active,
  );
  await storeCommand(identity, pending, active);
  const api = channel();
  api.lookup.mockImplementation(async (item, id) =>
    id === "C2" ? { ...item, command_id: id } : null,
  );
  render(
    <RemoteWorkspace
      api={api}
      targets={[target, other, missing]}
      identity={identity}
      onDenied={vi.fn()}
    />,
  );
  await screen.findByText("Read 4 files.");
  await waitFor(() => expect(api.lookup).toHaveBeenCalledTimes(2), {
    timeout: 1000,
  });
  expect(await loadCommands(identity, other, active)).toEqual([]);
  expect(await loadCommands(identity, missing, active)).toEqual([pending]);
  expect(screen.queryByText("stored only")).toBeNull();
  expect(api.command).not.toHaveBeenCalled();
});

const unsent = "  只处理初审\n保留其余内容  ";
function submitAppend() {
  fireEvent.change(
    screen.getByRole("textbox", { name: "remote.input.append" }),
    { target: { value: unsent } },
  );
  fireEvent.click(screen.getByRole("button", { name: "remote.action.append" }));
}

it.each(["completed", "failed"])(
  "keeps the exact rejected text when the run becomes %s before append arrives",
  async (status) => {
    const api = channel();
    api.snapshot.mockResolvedValueOnce(snapshot).mockResolvedValue({
      ...snapshot,
      status,
      pending: [],
      capabilities: [],
    });
    api.command.mockRejectedValue({ status: 409 });
    const props = {
      api,
      identity: "phone:D",
      targets: [target],
      onDenied: vi.fn(),
    };
    const view = render(<RemoteWorkspace {...props} />);
    await screen.findByText("Read 4 files.");
    submitAppend();
    await screen.findByText("remote.conflict");
    await waitFor(() =>
      expect(
        screen.queryByRole("textbox", { name: "remote.input.append" }),
      ).toBeNull(),
    );
    const copy = screen.getByRole("textbox", { name: "remote.notApplied" });
    expect(copy).toHaveValue(unsent);
    expect(copy).toHaveAttribute("readonly");
    expect(screen.getByText("remote.newRoundHint")).toBeVisible();
    expect(api.command).toHaveBeenCalledOnce();
    expect(api.lookup).not.toHaveBeenCalled();
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain(
      "只处理初审",
    );
    view.rerender(<RemoteWorkspace {...props} targets={[]} />);
    expect(
      screen.queryByRole("textbox", { name: "remote.notApplied" }),
    ).toBeNull();
  },
);

it("keeps an unencrypted draft in the task pane after local key failure without dispatch or storage", async () => {
  const { journalKey } = await import("../../api/modules/remote/identity");
  vi.mocked(journalKey).mockRejectedValueOnce(new Error("storage"));
  const api = channel();
  const props = {
    api,
    identity: "phone:D",
    targets: [target],
    onDenied: vi.fn(),
  };
  const view = render(<RemoteWorkspace {...props} />);
  await screen.findByText("Read 4 files.");
  submitAppend();
  await screen.findByText("remote.storage");
  expect(
    screen.getByRole("textbox", { name: "remote.notApplied" }),
  ).toHaveValue(unsent);
  expect(api.command).not.toHaveBeenCalled();
  expect(api.lookup).not.toHaveBeenCalled();
  expect(JSON.stringify([localStorage, sessionStorage])).not.toContain(
    "只处理初审",
  );
  view.rerender(<RemoteWorkspace {...props} identity="phone:D2" />);
  await screen.findByText("Read 4 files.");
  expect(
    screen.queryByRole("textbox", { name: "remote.notApplied" }),
  ).toBeNull();
});

const originalStop = {
  target_type: target.target_type,
  target_id: target.target_id,
  run_id: target.run_id,
  generation: 7,
  kind: "stop",
  command_id: "C7",
};

it("Q11 requires a completed lookup attempt, a fresh snapshot and explicit confirmation before resending C7", async () => {
  const { storeCommand } = await import("../../api/modules/remote/journal");
  await storeCommand("phone:D", originalStop, () => true);
  const api = channel();
  let fail!: (err: unknown) => void;
  api.lookup.mockImplementation(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  render(
    <RemoteWorkspace
      api={api}
      identity="phone:D"
      targets={[target]}
      onDenied={vi.fn()}
    />,
  );
  await waitFor(() => expect(api.lookup).toHaveBeenCalledWith(target, "C7"));
  const resend = () => screen.getByRole("button", { name: "remote.resend" });
  expect(resend()).toBeDisabled();
  expect(api.snapshot).not.toHaveBeenCalled();
  await act(async () => fail({ status: 408 }));
  await screen.findByText("Read 4 files.");
  expect(resend()).toBeEnabled();
  expect(api.command).not.toHaveBeenCalled();
  fireEvent.click(resend());
  expect(screen.getByText("remote.review.retryStop")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "remote.cancel" }));
  expect(api.command).not.toHaveBeenCalled();
  fireEvent.click(resend());
  fireEvent.click(screen.getByRole("button", { name: "remote.confirm" }));
  await waitFor(() => expect(api.command).toHaveBeenCalledOnce());
  expect(api.command).toHaveBeenCalledWith(originalStop);
});

it.each([{ generation: 8 }, { capabilities: [] }, { status: "completed" }])(
  "blocks an uncertain stop against a changed snapshot %j",
  async (change) => {
    const { storeCommand } = await import("../../api/modules/remote/journal");
    await storeCommand("phone:D", originalStop, () => true);
    const api = channel();
    api.lookup.mockRejectedValue({ status: 408 });
    api.snapshot.mockResolvedValue({ ...snapshot, ...change });
    render(
      <RemoteWorkspace
        api={api}
        identity="phone:D"
        targets={[target]}
        onDenied={vi.fn()}
      />,
    );
    await screen.findByText("Read 4 files.");
    expect(
      screen.getByRole("button", { name: "remote.resend" }),
    ).toBeDisabled();
    expect(api.command).not.toHaveBeenCalled();
  },
);

it("keeps the new editor contents while a prior append is rejected and lets the user discard only the rejected draft", async () => {
  const api = channel();
  let rejectRequest!: (reason: unknown) => void;
  api.command.mockImplementation(
    () =>
      new Promise((_, reject) => {
        rejectRequest = reject;
      }),
  );
  render(
    <RemoteWorkspace
      api={api}
      identity="phone:D"
      targets={[target]}
      onDenied={vi.fn()}
    />,
  );
  await screen.findByText("Read 4 files.");
  submitAppend();
  await waitFor(() => expect(api.command).toHaveBeenCalledOnce());
  const editor = screen.getByRole("textbox", { name: "remote.input.append" });
  fireEvent.change(editor, { target: { value: "next draft" } });
  await act(async () => rejectRequest({ status: 409 }));
  expect(editor).toHaveValue("next draft");
  expect(
    screen.getByRole("textbox", { name: "remote.notApplied" }),
  ).toHaveValue(unsent);
  fireEvent.click(screen.getByRole("button", { name: "remote.discardDraft" }));
  expect(
    screen.queryByRole("textbox", { name: "remote.notApplied" }),
  ).toBeNull();
  expect(editor).toHaveValue("next draft");
  expect(api.command).toHaveBeenCalledOnce();
});

it("does not offer a resend of an uncertain append after lookup times out", async () => {
  const { storeCommand } = await import("../../api/modules/remote/journal");
  await storeCommand(
    "phone:D",
    { ...originalStop, kind: "append", text: "check me" },
    () => true,
  );
  const api = channel();
  api.lookup.mockRejectedValue({ status: 408 });
  render(
    <RemoteWorkspace
      api={api}
      identity="phone:D"
      targets={[target]}
      onDenied={vi.fn()}
    />,
  );
  await screen.findByText("Read 4 files.");
  expect(screen.getByRole("button", { name: "remote.resend" })).toBeDisabled();
  expect(api.command).not.toHaveBeenCalled();
});

const reviewer = {
  ...target,
  capabilities: [...target.capabilities, "reject"],
};
const reviewSnapshot = { ...snapshot, ...reviewer };
const rejected = {
  ...pending,
  confirmed_at: 0,
  rejected_at: 1750000000,
  requirements_version: 2,
};
const rejectButton = () =>
  screen.getByRole("button", { name: "remote.action.reject" });
const approveButton = () =>
  screen.getByRole("button", { name: "remote.action.confirm_prototype" });

it("Q12 explicitly rejects the displayed version and seat only after reviewing the impact", async () => {
  const api = channel();
  api.snapshot.mockResolvedValueOnce(reviewSnapshot).mockResolvedValue({
    ...reviewSnapshot,
    pending: [],
    rejections: [rejected],
    server_timezone: "Asia/Shanghai",
    capabilities: ["append", "stop"],
  });
  render(
    <RemoteWorkspace
      api={api}
      identity="phone:D"
      targets={[reviewer]}
      onDenied={vi.fn()}
    />,
  );
  await screen.findByText(pending.summary);
  fireEvent.click(rejectButton());
  expect(screen.getByText("remote.review.reject")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "remote.action.confirm_prototype" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "remote.cancel" }));
  expect(approveButton()).toBeEnabled();
  expect(api.command).not.toHaveBeenCalled();
  fireEvent.click(rejectButton());
  expect(api.command).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "remote.confirmReject" }));
  await screen.findByText("remote.awaitingRevision");
  expect(api.command).toHaveBeenCalledOnce();
  expect(api.command).toHaveBeenCalledWith({
    target_type: "team_task",
    target_id: "T1",
    run_id: "R3",
    generation: 7,
    requirements_version: 2,
    kind: "reject",
    command_id: expect.any(String),
    pending_id: "P1",
    revision: 2,
    seat_id: "owner",
  });
  expect(screen.getByText("remote.rejected")).toBeVisible();
  expect(screen.getByText(/Asia\/Shanghai/)).toBeVisible();
  expect(screen.getByText(pending.summary)).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "remote.action.reject" }),
  ).toBeNull();
  expect(
    screen.getByRole("textbox", { name: "remote.input.append" }),
  ).toBeEnabled();
});

it.each([
  { caps: ["reject"], kind: "prototype" },
  { caps: ["reject", "confirm_decision"], kind: "prototype" },
  { caps: ["reject", "confirm_prototype"], kind: "delivery" },
  { caps: ["confirm_prototype"], kind: "prototype" },
  { caps: ["reject", "confirm_prototype"], kind: "prototype", expires_at: 1 },
])(
  "requires both rejection and exact approval permissions for a live card %j",
  async ({ caps, kind, expires_at }) => {
    const api = channel();
    api.snapshot.mockResolvedValue({
      ...reviewSnapshot,
      capabilities: caps,
      pending: [
        { ...pending, kind, expires_at: expires_at ?? pending.expires_at },
      ],
    });
    render(
      <RemoteWorkspace
        api={api}
        identity="phone:D"
        targets={[reviewer]}
        onDenied={vi.fn()}
      />,
    );
    await screen.findByText(pending.summary);
    expect(
      screen.queryByRole("button", { name: "remote.action.reject" }),
    ).toBeNull();
    expect(api.command).not.toHaveBeenCalled();
  },
);

it("discards an open rejection when access is withdrawn before the second click", async () => {
  const api = channel();
  api.snapshot.mockResolvedValue(reviewSnapshot);
  const props = { api, identity: "phone:D", onDenied: vi.fn() };
  const view = render(<RemoteWorkspace {...props} targets={[reviewer]} />);
  await screen.findByText(pending.summary);
  fireEvent.click(rejectButton());
  view.rerender(<RemoteWorkspace {...props} targets={[target]} />);
  expect(screen.queryByText("remote.review.reject")).toBeNull();
  expect(approveButton()).toBeEnabled();
  view.rerender(<RemoteWorkspace {...props} targets={[reviewer]} />);
  expect(
    screen.queryByRole("button", { name: "remote.confirmReject" }),
  ).toBeNull();
  expect(api.command).not.toHaveBeenCalled();
});

it("does not offer to resume a stopped rejected version, even with a stale resume grant", async () => {
  const api = channel();
  const stopped = {
    ...reviewer,
    status: "stopped",
    capabilities: ["append", "resume"],
  };
  api.snapshot.mockResolvedValue({
    ...snapshot,
    ...stopped,
    pending: [],
    rejections: [rejected],
  });
  render(
    <RemoteWorkspace
      api={api}
      identity="phone:D"
      targets={[stopped]}
      onDenied={vi.fn()}
    />,
  );
  await screen.findByText("Read 4 files.");
  expect(
    screen.queryByRole("button", { name: "remote.action.resume" }),
  ).toBeNull();
  expect(screen.getByText("remote.rejected")).toBeVisible();
  expect(screen.getByText("remote.revisionHint")).toBeVisible();
});

it("refreshes a remote rejection and retains its history beside a later approval request", async () => {
  const api = channel();
  api.snapshot
    .mockResolvedValueOnce(reviewSnapshot)
    .mockResolvedValueOnce({
      ...reviewSnapshot,
      pending: [],
      rejections: [rejected],
      through_seq: 41,
    })
    .mockResolvedValue({
      ...reviewSnapshot,
      through_seq: 42,
      requirements_version: 3,
      rejections: [rejected],
      pending: [
        {
          ...pending,
          requirements_version: 3,
          revision: 3,
          summary: "New version",
        },
      ],
    });
  render(
    <RemoteWorkspace
      api={api}
      identity="phone:D"
      targets={[reviewer]}
      onDenied={vi.fn()}
    />,
  );
  await screen.findByText(pending.summary);
  const rejectEvent = {
    ...snapshot,
    kind: "reject",
    seq: 41,
    pending: rejected,
  };
  await act(async () => api.subscribe.mock.calls[0][2](rejectEvent));
  expect(screen.getByText("remote.awaitingRevision")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "remote.action.reject" }),
  ).toBeNull();
  await act(async () =>
    api.subscribe.mock.calls[1][2]({ ...rejectEvent, seq: 42, kind: "append" }),
  );
  expect(screen.getByText("New version")).toBeVisible();
  expect(screen.getByText(pending.summary)).toBeVisible();
  expect(screen.getByText("remote.rejected")).toBeVisible();
  expect(screen.queryByText("remote.awaitingRevision")).toBeNull();
  fireEvent.click(approveButton());
  fireEvent.click(screen.getByRole("button", { name: "remote.confirm" }));
  await waitFor(() =>
    expect(api.command).toHaveBeenCalledWith(
      expect.objectContaining({
        revision: 3,
        requirements_version: 3,
        kind: "confirm_prototype",
      }),
    ),
  );
});

it("blocks resending an unreceived rejection if approval for that type was removed", async () => {
  const { storeCommand } = await import("../../api/modules/remote/journal");
  await storeCommand(
    "phone:D",
    {
      ...originalStop,
      kind: "reject",
      seat_id: "owner",
      pending_id: "P1",
      revision: 2,
      requirements_version: 2,
    },
    () => true,
  );
  const api = channel();
  api.snapshot.mockResolvedValue({
    ...reviewSnapshot,
    capabilities: ["reject", "confirm_decision"],
  });
  api.lookup.mockResolvedValue(null);
  render(
    <RemoteWorkspace
      api={api}
      identity="phone:D"
      targets={[reviewer]}
      onDenied={vi.fn()}
    />,
  );
  await screen.findByText(pending.summary);
  expect(screen.getByRole("button", { name: "remote.resend" })).toBeDisabled();
  expect(api.command).not.toHaveBeenCalled();
});

it("keeps a completed follow-up distinct and navigates only between authorized tasks", async () => {
  const api = channel();
  const parent = { ...target, status: "completed", capabilities: [] };
  const child = {
    ...parent,
    target_id: "T2",
    run_id: "R4",
    parent_task_id: "T1",
    title: "Continue T1",
  };
  api.snapshot.mockImplementation(async (row) => ({
    ...snapshot,
    ...row,
    generation: 1,
    requirements_version: 1,
    pending: [],
    messages: [{ ...snapshot.messages[0], text: "Result of " + row.target_id }],
  }));
  const hidden = { ...child, parent_task_id: undefined, is_follow_up: true };
  const view = (allowParent: boolean) => (
    <RemoteWorkspace
      api={api}
      identity="phone:review"
      targets={allowParent ? [child, parent] : [hidden]}
      onDenied={vi.fn()}
    />
  );
  const { rerender } = render(view(true));
  expect(await screen.findByText("Result of T2")).toBeVisible();
  expect(screen.getByRole("button", { name: /续做任务.*T2/ })).toHaveAttribute(
    "aria-current",
    "page",
  );
  fireEvent.click(screen.getByRole("button", { name: /查看原任务.*T1/ }));
  expect(await screen.findByText("Result of T1")).toBeVisible();
  expect(
    screen.getByRole("button", { name: /Spring review.*原任务.*T1/ }),
  ).toHaveAttribute("aria-current", "page");
  expect(screen.getByText("T1")).toBeVisible();
  expect(screen.queryByText("Result of T2")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /查看续做.*T2/ }));
  expect(await screen.findByText("Result of T2")).toBeVisible();
  expect(api.command).not.toHaveBeenCalled();
  rerender(view(false));
  expect(screen.queryByText(/T1/)).toBeNull();
  expect(screen.getByText("T2")).toBeVisible();
  expect(screen.getByText("Result of T2")).toBeVisible();
});

it("only explains a failed step with a safe known reason", async () => {
  const api = channel();
  const step = {
    step_id: "x",
    node_id: "draft",
    status: "failed",
    generation: 7,
    requirements_version: 2,
  };
  api.snapshot.mockResolvedValue({
    ...snapshot,
    status: "failed",
    pending: [],
    steps: [
      { ...step, error: "expert_unavailable" },
      { ...step, step_id: "y", error: "private-file-path" },
    ],
  });
  const { container } = render(
    <RemoteWorkspace
      api={api}
      identity="phone:fail"
      targets={[target]}
      onDenied={vi.fn()}
    />,
  );
  expect(await screen.findByText(/专家已不可用/)).toBeVisible();
  expect(container).not.toHaveTextContent("private-file-path");
});
