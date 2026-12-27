import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentProvider, useAgent } from "./AgentContext";

const api = vi.hoisted(() => ({
  local: vi.fn(),
  connections: vi.fn(),
  peers: vi.fn(),
  pin: vi.fn(),
}));
vi.mock("../api/modules/agent", () => ({ agentApi: { list: api.local } }));
vi.mock("../api/modules/bridge", () => ({
  bridgeApi: { list: api.connections, listAgents: api.peers },
}));
vi.mock("../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 7 }),
}));
vi.mock("../utils/permissions", () => ({ userCan: () => true }));
vi.mock("../api/request", () => ({ setActiveAgentId: api.pin }));

const storageKey = "octop:active-agent";
const local = { agent_id: "local", name: "Local", state: "running" };
const peer = { agent_id: "bridge:peer:remote", name: "Peer", state: "running" };

beforeEach(() => {
  api.local.mockResolvedValue([local, { ...local, agent_id: "second" }]);
  api.connections.mockResolvedValue([
    { connection_id: "peer", display_name: "Peer", status: "connected" },
  ]);
  api.peers.mockResolvedValue([peer]);
});

afterEach(() => {
  localStorage.removeItem(storageKey);
  vi.resetAllMocks();
});

it("opens local chat before a slow peer and keeps an intervening selection", async () => {
  let finish!: (agents: (typeof peer)[]) => void;
  api.peers.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const { result } = renderHook(useAgent, { wrapper: AgentProvider });
  await waitFor(() => expect(api.peers).toHaveBeenCalledOnce());
  expect(result.current.loading).toBe(false);
  expect(result.current.activeAgentId).toBe("local");
  act(() => result.current.setActiveAgent("second"));
  await act(async () => finish([peer]));
  expect(result.current.agents.map((a) => a.agent_id)).toEqual([
    "local",
    "second",
    peer.agent_id,
  ]);
  expect(result.current.activeAgentId).toBe("second");
  expect(localStorage.getItem(storageKey)).toBe("second");
});

it("keeps a remote pin while the first peer list is pending", async () => {
  localStorage.setItem(storageKey, peer.agent_id);
  let finish!: (agents: (typeof peer)[]) => void;
  api.peers.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const { result } = renderHook(useAgent, { wrapper: AgentProvider });
  await waitFor(() => expect(api.peers).toHaveBeenCalledOnce());
  expect(api.pin).not.toHaveBeenCalled();
  expect(localStorage.getItem(storageKey)).toBe(peer.agent_id);
  await act(async () => finish([peer]));
  expect(result.current.activeAgentId).toBe(peer.agent_id);
  expect(result.current.loading).toBe(false);
});

it("ignores a superseded local read even when the newer refresh is silent", async () => {
  let finish!: (agents: (typeof local)[]) => void;
  api.local.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const { result } = renderHook(useAgent, { wrapper: AgentProvider });
  await act(async () => result.current.refresh({ silent: true }));
  expect(result.current.loading).toBe(false);
  await act(async () => finish([{ ...local, agent_id: "obsolete" }]));
  expect(result.current.activeAgentId).toBe("local");
  expect(result.current.agents.some((a) => a.agent_id === "obsolete")).toBe(
    false,
  );
});

it("does not delay a newly started local expert or drop an existing peer during refresh", async () => {
  api.local.mockResolvedValueOnce([{ ...local, state: "starting" }]);
  const { result } = renderHook(useAgent, { wrapper: AgentProvider });
  await waitFor(() => expect(result.current.agents).toHaveLength(2));
  let finish!: (rows: (typeof peer)[]) => void;
  api.peers.mockReturnValueOnce(
    new Promise((done) => {
      finish = done;
    }),
  );
  await act(async () => {
    void result.current.refresh({ silent: true });
  });
  expect(result.current.activeAgent?.state).toBe("running");
  expect(result.current.agents.some((a) => a.bridge)).toBe(true);
  await act(async () => finish([peer]));
});
