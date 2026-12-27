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
