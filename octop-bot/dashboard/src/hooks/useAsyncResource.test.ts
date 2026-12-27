import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useAsyncResource } from "./useAsyncResource";

it("cancels the outgoing request and ignores late data when an expert changes", async () => {
  const deferred = new Map<string, (v: string[]) => void>();
  const read = vi.fn(
    (id: string, _signal: AbortSignal) =>
      new Promise<string[]>((resolve) => deferred.set(id, resolve)),
  );
  const { result, rerender } = renderHook(
    (id: string) =>
      useAsyncResource<string[]>([], (signal) => read(id, signal), [id], {
        enabled: !!id,
      }),
    { initialProps: "one" },
  );
  rerender("two");
  await act(async () => deferred.get("two")!(["two"]));
  await act(async () => deferred.get("one")!(["one"]));
  expect(result.current.data).toEqual(["two"]);
  expect(read.mock.calls[0][1].aborted).toBe(true);
  rerender("three");
  expect(result.current.data).toEqual([]);
  expect(result.current.loading).toBe(true);
  rerender("");
  await act(async () => deferred.get("three")!(["three"]));
  expect(result.current.data).toEqual([]);
  expect(result.current.loading).toBe(false);
});

it("does not clear current rows on explicit refresh and cancels it when leaving", async () => {
  let signal!: AbortSignal;
  const read = vi.fn(async (s: AbortSignal) => {
    signal = s;
    return ["here"];
  });
  const { result, unmount } = renderHook(() =>
    useAsyncResource<string[]>([], read, []),
  );
  await waitFor(() => expect(result.current.data).toEqual(["here"]));
  read.mockImplementationOnce((s) => {
    signal = s;
    return new Promise(() => {});
  });
  act(() => {
    void result.current.refresh();
  });
  expect(result.current.data).toEqual(["here"]);
  unmount();
  expect(signal.aborted).toBe(true);
});
