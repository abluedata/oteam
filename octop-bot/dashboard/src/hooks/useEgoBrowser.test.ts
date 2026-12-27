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
