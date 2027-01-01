import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { aiTeamApi } from "../../../api/modules/octopBot";
import { buildOverview } from "./__tests__/aiTeamWorkspaceTestFixtures";
import { useWorkspaceOverviewState } from "./useWorkspaceOverviewState";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
    buildOverview({ teams: [], active_team_id: null }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function show() {
  return renderHook(() =>
    useWorkspaceOverviewState({
      authUserId: 1,
      activeNav: "exp",
      onChangeNav: vi.fn(),
    }),
  );
}

it("cancels both workspace toast lifetimes on unmount", async () => {
  const { result, unmount } = show();
  await act(async () => {});
  const pending = vi.getTimerCount();
  act(() => {
    result.current.toast("已保存");
    result.current.toast("已撤回", "info", { label: "恢复", onClick: vi.fn() });
  });
  expect(result.current.toasts).toHaveLength(2);
  unmount();
  expect(vi.getTimerCount()).toBe(pending);
});

it("keeps independent toast expiry times and clears the timer when dismissed", async () => {
  const { result } = show();
  await act(async () => {});
  const pending = vi.getTimerCount();
  act(() => result.current.toast("已保存"));
  act(() => vi.advanceTimersByTime(1000));
  act(() =>
    result.current.toast("已撤回", "info", { label: "恢复", onClick: vi.fn() }),
  );
  act(() => vi.advanceTimersByTime(3000));
  expect(result.current.toasts.map(({ text }) => text)).toEqual(["已撤回"]);
  act(() => vi.advanceTimersByTime(3800));
  expect(result.current.toasts).toHaveLength(0);
  act(() => result.current.toast("可关闭"));
  act(() => result.current.dismissToast(result.current.toasts[0].id));
  expect(result.current.toasts).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(pending);
});
