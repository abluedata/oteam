import { webcrypto } from "node:crypto";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import {
  scopeKey,
  clearPrivateData,
  loadCommands,
  storeCommand,
} from "../../api/modules/remote/journal";
import { renderHook, waitFor, act } from "@testing-library/react";
import fixture from "../../../../tests/fixtures/oteam_control_v1.json";
import { RemoteStream } from "./useRemoteStream";
import { replayEvents, playReplay } from "./replay";
import { useRemoteRun } from "./useRemoteRun";

let testKey: CryptoKey;
afterEach(() => {
  vi.unstubAllGlobals();
});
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
  target_type: fixture.target_type,
  target_id: fixture.target_id,
  run_id: fixture.run_id,
  status: "waiting",
  capabilities: ["stop"],
  title: "T1",
};
const snapshot = {
  ...target,
  ...fixture.initial,
  stream_id: "detail",
  epoch: 2,
  messages: [],
  pending: [],
  appends: [],
  steps: [],
};
const fragment = (
  seq: number,
  offset: number,
  delta: string,
  speaker_id = "A",
) => ({
  ...snapshot,
  seq,
  kind: "delta",
  message_id: "M1",
  speaker_id,
  offset,
  delta,
});

it("J01 only commits 41 and 42 once when given 40 → 42 → 40 → 41", () => {
  const stream = new RemoteStream(snapshot);
  expect(stream.receive(fragment(40, 0, "old"))).toBe("ignored");
  expect(stream.receive(fragment(42, 3, "好"))).toBe("gap");
  expect(stream.receive(fragment(40, 0, "old"))).toBe("ignored");
  expect(stream.value.through_seq).toBe(40);
  expect(stream.receive(fragment(41, 0, "你"))).toBe("applied");
  expect(stream.value.through_seq).toBe(42);
  expect(stream.value.messages[0].text).toBe("你好");
  expect(stream.receive(fragment(42, 3, "好"))).toBe("ignored");
  const fresh = new RemoteStream({
    ...snapshot,
    through_seq: 42,
    messages: [{ message_id: "M1", speaker_id: "A", text: "🌍" }],
  });
  fresh.receive(fragment(43, 4, "!"));
  expect(fresh.value.messages[0].text).toBe("🌍!");
});

it("separates speakers, rejects split UTF-8 and ignores old tasks", () => {
  const stream = new RemoteStream(snapshot);
  stream.receive(fragment(41, 0, "甲"));
  stream.receive(fragment(42, 0, "乙", "B"));
  expect(stream.receive({ ...fragment(43, 3, "旧"), run_id: "old" })).toBe(
    "ignored",
  );
  expect(stream.receive({ ...fragment(43, 3, "旧"), target_id: "other" })).toBe(
    "ignored",
  );
  stream.receive(fragment(43, 3, "💡"));
  expect(stream.value.messages.map((m) => m.text)).toEqual(["甲💡", "乙"]);
  expect(stream.receive(fragment(44, 5, "!"))).toBe("snapshot");
  expect(stream.receive({ ...fragment(44, 7, "X"), epoch: 3 })).toBe(
    "snapshot",
  );
  expect(stream.receive(fragment(600, 7, "X"))).toBe("snapshot");
  expect(stream.value.through_seq).toBe(43);
});

it("delivers 200 visible sentences, adding one second after number 80", () => {
  vi.useFakeTimers();
  try {
    const events = replayEvents("zh");
    const stream = new RemoteStream({
      ...snapshot,
      ...events[0],
      through_seq: 0,
    });
    const start = performance.now(),
      times: number[] = [];
    const cancel = playReplay(events, (event) => {
      times.push(performance.now() - start);
      stream.receive(event);
    });
    vi.advanceTimersByTime(4000);
    expect(times).toHaveLength(80);
    vi.advanceTimersByTime(1049);
    expect(times).toHaveLength(80);
    vi.advanceTimersByTime(6000);
    expect(times).toHaveLength(200);
    expect(times[80] - times[79]).toBe(1050);
    expect(stream.value.messages[0].text).toBe(
      events.map((e) => e.delta).join(""),
    );
    cancel();
  } finally {
    vi.useRealTimers();
  }
});

function fakeApi() {
  return {
    snapshot: vi.fn().mockResolvedValue(snapshot),
    subscribe: vi.fn(() => vi.fn()),
    command: vi.fn().mockRejectedValue(new Error("receipt lost")),
    lookup: vi.fn().mockResolvedValue(null),
  };
}

it("J01 stores original ID before sending, looks up before resuming, never auto-replays", async () => {
  const api = fakeApi();
  const denied = vi.fn();
  const { result, unmount } = renderHook(() =>
    useRemoteRun(api, target, "phone:D7", denied),
  );
  await waitFor(() =>
    expect(result.current.snapshot?.run_id).toBe(fixture.run_id),
  );
  const stop = { ...fixture.inputs[0], ...target };
  await act(() => result.current.send(stop));
  expect(result.current.unsettled[0].command.command_id).toBe("C7");
  unmount();
  sessionStorage.clear();
  api.lookup.mockResolvedValue({
    ...snapshot,
    command_id: "C7",
    status: "stopped",
    generation: fixture.expected.generation,
  });
  api.snapshot.mockClear();
  api.lookup.mockClear();
  const second = renderHook(() =>
    useRemoteRun(api, target, "phone:D7", denied),
  );
  await waitFor(() =>
    expect(second.result.current.receipt?.run_id).toBe(
      fixture.expected.resolved_run,
    ),
  );
  expect(api.lookup).toHaveBeenCalledWith(target, "C7");
  expect(api.lookup.mock.invocationCallOrder[0]).toBeLessThan(
    api.snapshot.mock.invocationCallOrder[0],
  );
  expect(api.command).toHaveBeenCalledTimes(
    fixture.expected.accepted_stop_count,
  );
  expect(second.result.current.unsettled).toEqual([]);
});

it("replaces the snapshot after an unfillable gap and never renders a late event for another task", async () => {
  const api = fakeApi();
  const denied = vi.fn();
  const { result, rerender } = renderHook(
    (item) => useRemoteRun(api, item, "desktop:1", denied),
    { initialProps: target },
  );
  await waitFor(() => expect(api.subscribe).toHaveBeenCalledOnce());
  const stale = api.subscribe.mock.calls[0][2];
  await act(async () => stale(fragment(42, 3, "B")));
  expect(api.subscribe).toHaveBeenCalledTimes(2);
  await act(async () => api.subscribe.mock.calls[1][2](fragment(42, 3, "B")));
  expect(api.snapshot).toHaveBeenCalledTimes(2);
  api.snapshot.mockResolvedValue({
    ...snapshot,
    target_id: "T2",
    run_id: "R4",
  });
  rerender({ ...target, target_id: "T2", run_id: "R4" });
  await waitFor(() => expect(result.current.snapshot?.run_id).toBe("R4"));
  await act(async () => stale(fragment(41, 0, "old")));
  expect(result.current.snapshot.messages).toEqual([]);
});

it("rechecks desktop unknown commands before enabling a retry with the same identifier", async () => {
  const api = fakeApi();
  const denied = vi.fn();
  const { result } = renderHook(() =>
    useRemoteRun(api, target, "desktop:2", denied),
  );
  await waitFor(() =>
    expect(result.current.snapshot?.run_id).toBe(fixture.run_id),
  );
  const stop = { ...fixture.inputs[0], ...target };
  await act(() => result.current.send(stop));
  await waitFor(
    () => expect(result.current.unsettled[0].state).toBe("missing"),
    { timeout: 1500 },
  );
  expect(api.command).toHaveBeenCalledTimes(1);
  api.command.mockResolvedValue({ ...snapshot, command_id: stop.command_id });
  await act(() => result.current.send(result.current.unsettled[0].command));
  expect(api.command.mock.calls[1][0]).toEqual(api.command.mock.calls[0][0]);
  expect(result.current.unsettled).toHaveLength(0);
});

vi.mock("../../api/modules/remote/identity", () => ({
  journalKey: vi.fn().mockImplementation(async () => testKey),
  forgetJournalKey: vi.fn().mockResolvedValue(undefined),
}));

it("clears only the denied scope and retains other devices and targets for later lookup", async () => {
  const api = fakeApi();
  const denied = vi.fn();
  const own = "phone:D7";
  const other = "phone:D8";
  const a = {
    ...target,
    kind: "append",
    text: "private update",
    command_id: "c1",
  };
  const b = { ...a, target_id: "another", command_id: "c2" };
  const active = () => true;
  await storeCommand(own, a, active);
  await storeCommand(own, b, active);
  await storeCommand(other, a, active);
  api.lookup.mockRejectedValueOnce({ status: 403 });
  const view = renderHook(() => useRemoteRun(api, target, own, denied));
  await waitFor(() => expect(denied).toHaveBeenCalledWith(target));
  expect(view.result.current.unsettled).toEqual([]);
  expect(await loadCommands(own, a, active)).toEqual([]);
  expect(await loadCommands(own, b, active)).toEqual([b]);
  expect(await loadCommands(other, a, active)).toEqual([a]);
  clearPrivateData(own);
  expect(await loadCommands(own, b, active)).toEqual([]);
  expect(await loadCommands(other, a, active)).toEqual([a]);
  expect(api.command).not.toHaveBeenCalled();
});

it("does not accept a copied ciphertext under another target, device or command ID", async () => {
  const original = {
    ...target,
    kind: "append",
    text: "内部🙂",
    command_id: "C1",
  };
  const active = () => true;
  await storeCommand("phone:D", original, active);
  const key = Object.keys(localStorage)[0];
  const value = localStorage.getItem(key)!;
  for (const [user, t, id] of [
    ["phone:D", target, "C2"],
    ["phone:E", target, "C1"],
    ["phone:D", { ...target, target_id: "other" }, "C1"],
  ] as const) {
    const name = scopeKey(user, t) + ":" + id;
    localStorage.setItem(name, value);
    await expect(loadCommands(user, t, active)).rejects.toBeDefined();
    localStorage.removeItem(name);
  }
  expect(await loadCommands("phone:D", target, active)).toEqual([original]);
});
