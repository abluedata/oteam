import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { OctopAgent } from "../../../context/AgentContext";
import { useChatFreeGroups } from "./useChatFreeGroups";

const workspace = vi.hoisted(() => vi.fn());
vi.mock("../../../api/modules/octopBot", () => ({
  octopBotApi: { workspace },
}));
vi.mock("./chatStore", () => ({ onToolEvent: () => () => {} }));

it("shares the first workspace load with agent discovery but refreshes later changes", async () => {
  workspace.mockResolvedValue({ bots: [], groups: [] });
  const refresh = vi.fn();
  const a = { agent_id: "one", name: "one" } as OctopAgent;
  const { rerender, result } = renderHook(
    ({ loading, agents }: { loading: boolean; agents: OctopAgent[] }) =>
      useChatFreeGroups(true, refresh, agents, loading),
    { initialProps: { loading: true, agents: [] as OctopAgent[] } },
  );
  await waitFor(() => expect(result.current.loaded).toBe(true));
  rerender({ loading: false, agents: [a] });
  expect(workspace).toHaveBeenCalledOnce();
  rerender({ loading: false, agents: [{ ...a, name: "renamed" }] });
  await waitFor(() => expect(workspace).toHaveBeenCalledTimes(2));
});

it("reconciles a newly created personal assistant when the initial agent list raced the workspace", async () => {
  workspace.mockClear().mockResolvedValue({
    chief_id: "new",
    bots: [{ agent_id: "new" }],
    groups: [],
  });
  const refresh = vi.fn().mockResolvedValue(undefined);
  const { rerender, result } = renderHook(
    ({ loading, agents }: { loading: boolean; agents: OctopAgent[] }) =>
      useChatFreeGroups(true, refresh, agents, loading),
    { initialProps: { loading: true, agents: [] as OctopAgent[] } },
  );
  await waitFor(() => expect(result.current.loaded).toBe(true));
  expect(refresh).not.toHaveBeenCalled();
  rerender({ loading: false, agents: [] });
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  rerender({ loading: true, agents: [] });
  rerender({ loading: false, agents: [] });
  expect(refresh).toHaveBeenCalledOnce();
  rerender({
    loading: false,
    agents: [{ agent_id: "new", state: "running" } as OctopAgent],
  });
  expect(workspace).toHaveBeenCalledOnce();
});

it("does not refetch a personal assistant already returned by the initial list", async () => {
  workspace.mockClear().mockResolvedValue({
    chief_id: "chief",
    bots: [{ agent_id: "chief" }],
    groups: [],
  });
  const refresh = vi.fn();
  const { result } = renderHook(() =>
    useChatFreeGroups(
      true,
      refresh,
      [{ agent_id: "chief", state: "running" } as OctopAgent],
      false,
    ),
  );
  await waitFor(() => expect(result.current.loaded).toBe(true));
  expect(refresh).not.toHaveBeenCalled();
});
