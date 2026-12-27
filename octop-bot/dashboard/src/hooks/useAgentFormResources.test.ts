import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { listResolvedModels, request, engine } = vi.hoisted(() => ({
  engine: vi.fn(),
  listResolvedModels: vi.fn(),
  request: vi.fn(),
}));

vi.mock("../api/modules/provider", () => ({
  providerApi: { listResolvedModels },
}));

vi.mock("../api/request", () => ({ request }));
vi.mock("../api/modules/executionEngine", () => ({
  executionEngineApi: { get: engine },
}));

vi.mock("../pages/Admin/Storage/useStorageBackends", () => ({
  isAgentResolvableStorageKind: (kind: string) => kind === "s3",
}));

import { useAgentFormResources } from "./useAgentFormResources";

describe("useAgentFormResources", () => {
  beforeEach(() => {
    listResolvedModels.mockReset();
    request.mockReset();
    engine.mockReset().mockResolvedValue({
      engine: { kind: "external_agent", runner: "codex" },
      label: "Codex",
      ready: true,
      policy_allowed: true,
    });
    listResolvedModels.mockResolvedValue([{ id: "peer-model" }]);
    request.mockResolvedValue([
      { id: 1, name: "local-s3", kind: "s3", enabled: true },
    ]);
  });

  it("loads local models and storage backends without an agent id", async () => {
    const { result } = renderHook(() => useAgentFormResources(true));

    await waitFor(() => expect(result.current.modelsLoading).toBe(false));
    expect(listResolvedModels).toHaveBeenCalledWith(undefined);
    expect(request).toHaveBeenCalledWith("/storage-backends");
    expect(result.current.models).toEqual([{ id: "peer-model" }]);
    expect(result.current.backends).toEqual([
      { id: 1, name: "local-s3", kind: "s3", enabled: true },
    ]);
  });

  it("tunnels model lists for a peer expert and skips local storage backends", async () => {
    const agentId = "bridge:c1:doctor";
    const { result } = renderHook(() => useAgentFormResources(true, agentId));

    await waitFor(() => expect(result.current.modelsLoading).toBe(false));
    expect(listResolvedModels).toHaveBeenCalledWith(agentId);
    expect(request).not.toHaveBeenCalled();
    expect(result.current.backends).toEqual([]);
    expect(result.current.backendsLoading).toBe(false);
  });

  it("uses the active permitted runner as an ordinary expert default without provider models", async () => {
    listResolvedModels.mockResolvedValue([]);
    const { result } = renderHook(() =>
      useAgentFormResources(true, undefined, true),
    );
    await waitFor(() => expect(result.current.modelsLoading).toBe(false));
    expect(result.current.externalDefault).toBe("Codex");
    expect(result.current.modelLookupFailed).toBe(false);
    expect(result.current.models).toEqual([]);
  });

  it.each([
    { ready: false },
    { policy_allowed: false },
    { engine: { kind: "model" } },
  ])(
    "distinguishes confirmed absence from a lookup error (%o)",
    async (patch) => {
      listResolvedModels.mockResolvedValue([]);
      engine.mockResolvedValue({
        engine: { kind: "external_agent", runner: "codex" },
        ready: true,
        policy_allowed: true,
        label: "Codex",
        ...patch,
      });
      const { result } = renderHook(() =>
        useAgentFormResources(true, undefined, true),
      );
      await waitFor(() => expect(result.current.modelsLoading).toBe(false));
      expect(result.current.externalDefault).toBe("");
      expect(result.current.modelLookupFailed).toBe(false);
    },
  );

  it("can retry a failed query without reopening the drawer", async () => {
    engine.mockRejectedValueOnce(new Error("offline"));
    listResolvedModels
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue([]);
    const { result } = renderHook(() =>
      useAgentFormResources(true, undefined, true),
    );
    await waitFor(() => expect(result.current.modelsLoading).toBe(false));
    expect(result.current.modelLookupFailed).toBe(true);
    act(() => result.current.retryModels());
    await waitFor(() => expect(result.current.externalDefault).toBe("Codex"));
    expect(result.current.modelLookupFailed).toBe(false);
  });

  it("never applies host external defaults to teams or bridge peers", async () => {
    listResolvedModels.mockResolvedValue([]);
    const { result, rerender } = renderHook(
      (id: string | undefined) => useAgentFormResources(true, id, !!id),
      { initialProps: undefined as string | undefined },
    );
    await waitFor(() => expect(result.current.modelsLoading).toBe(false));
    expect(result.current.externalDefault).toBe("");
    rerender("bridge:x:developer");
    await waitFor(() => expect(result.current.modelsLoading).toBe(false));
    expect(engine).not.toHaveBeenCalled();
  });
});
