import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useEgoBrowser } from "./useEgoBrowser";
const state = vi.hoisted(() => vi.fn());
vi.mock("../api/modules/egoBrowser", () => ({ egoApi: { state } }));
vi.mock("./useCurrentUser", () => ({ useCurrentUser: () => ({ id: 5 }) }));
const data = (thread_id: string) => ({
  available: true,
  session: {
    session_id: thread_id,
    agent_id: "a",
    thread_id,
    state: "ready",
    access: "control",
  },
});
it("drops old requests, retries after disconnect, opens only once per binding", async () => {
  let finish!: (v: unknown) => void;
  state
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValue(data("b"));
  const open = vi.fn();
  const { result, rerender } = renderHook(
    (id: string) => useEgoBrowser("a", id, true, open),
    { initialProps: "old" },
  );
  rerender("b");
  await waitFor(() => expect(result.current.failed).toBe(true));
  await act(async () => finish(data("old")));
  expect(result.current.session).toBeNull();
  expect(open).not.toHaveBeenCalled();
  await act(async () => result.current.refresh());
  expect(result.current.session?.thread_id).toBe("b");
  await act(async () => result.current.refresh());
  expect(open).toHaveBeenCalledTimes(1);
  rerender("other");
  expect(result.current.session).toBeUndefined();
  await waitFor(() => expect(result.current.session).toBeNull());
});
it("rejects a disabled engine even with a stale matching binding, and clears access on 403", async () => {
  state
    .mockResolvedValueOnce({ ...data("b"), available: false })
    .mockRejectedValueOnce(Object.assign(Error("forbidden"), { status: 403 }));
  const open = vi.fn();
  const { result } = renderHook(() => useEgoBrowser("a", "b", true, open));
  await waitFor(() => expect(result.current.available).toBe(false));
  expect(result.current.session).toBeNull();
  await act(async () => result.current.refresh());
  expect(result.current.denied).toBe(true);
  expect(result.current.session).toBeNull();
  expect(open).not.toHaveBeenCalled();
});

it("leaves a disabled engine on its normal poll until an explicit refresh", async () => {
  state
    .mockClear()
    .mockResolvedValueOnce({ available: false, session: null })
    .mockResolvedValue(data("b"));
  const { rerender, result } = renderHook(
    (streaming: boolean) => useEgoBrowser("a", "b", true, undefined, streaming),
    { initialProps: false },
  );
  await waitFor(() => expect(result.current.available).toBe(false));
  rerender(true);
  rerender(false);
  expect(state).toHaveBeenCalledOnce();
  await act(async () => result.current.refresh());
  expect(result.current.session?.thread_id).toBe("b");
});

it("does not restart an in-flight discovery on every streaming transition", async () => {
  state.mockClear();
  let resolve!: (value: ReturnType<typeof data>) => void;
  state.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const { rerender, result } = renderHook(
    (streaming: boolean) => useEgoBrowser("a", "b", true, undefined, streaming),
    { initialProps: false },
  );
  rerender(true);
  rerender(false);
  expect(state).toHaveBeenCalledOnce();
  expect(state.mock.calls[0][2].aborted).toBe(false);
  await act(async () => resolve(data("b")));
  expect(result.current.session?.thread_id).toBe("b");
  state.mockResolvedValueOnce({ available: true, session: null });
  rerender(true);
  await waitFor(() => expect(state).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.session).toBeNull());
});

it("only switches among verified members of this exact room and forgets stale choices", async () => {
  const parent = data("room");
  const peer = {
    ...data("room~expert").session,
    agent_id: "expert",
    parent_agent_id: "a",
    parent_thread_id: "room",
  };
  state
    .mockResolvedValueOnce({
      ...parent,
      members: [
        peer,
        { ...peer, parent_thread_id: "other" },
        { ...peer, parent_agent_id: "other" },
        { ...peer, access: "deny" },
      ],
    })
    .mockResolvedValueOnce(parent);
  const open = vi.fn();
  const { result } = renderHook(() => useEgoBrowser("a", "room", true, open));
  await waitFor(() => expect(result.current.sessions).toHaveLength(2));
  act(() => result.current.select(peer.session_id));
  expect(result.current.session).toEqual(peer);
  expect(open).toHaveBeenCalledOnce();
  await act(async () => result.current.refresh());
  expect(result.current.session).toEqual(parent.session);
  expect(result.current.sessions).toEqual([parent.session]);
});

it("does not return control to a dropped member when streaming wakes the room again", async () => {
  const host = data("main");
  const member = {
    ...data("child").session,
    agent_id: "expert",
    parent_agent_id: "a",
    parent_thread_id: "main",
  };
  const room = { ...host, members: [member] };
  state
    .mockClear()
    .mockResolvedValueOnce(room)
    .mockResolvedValueOnce(host)
    .mockResolvedValueOnce(room);
  const { result, rerender } = renderHook(
    (streaming: boolean) =>
      useEgoBrowser("a", "main", true, undefined, streaming),
    { initialProps: false },
  );
  await waitFor(() => expect(result.current.sessions).toHaveLength(2));
  act(() => result.current.select(member.session_id));
  expect(result.current.session).toEqual(member);
  rerender(true);
  await waitFor(() => expect(result.current.sessions).toEqual([host.session]));
  rerender(false);
  await waitFor(() => expect(result.current.sessions).toHaveLength(2));
  expect(result.current.session).toEqual(host.session);
  expect(state).toHaveBeenCalledTimes(3);
});
