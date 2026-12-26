import "../../../i18n";
import { App } from "antd";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { OctopAgent } from "../../../context/AgentContext";

const state = {
  agents: [] as OctopAgent[],
  activeAgentId: "ai-planner" as string | null,
  loading: false,
};

const refreshAgents = vi.fn(async () => undefined);
const getGlobalRunners = vi.fn();
const updateGlobalRunners = vi.fn();
const updateRunner = vi.fn();
const probeHost = vi.fn();
const getConfig = vi.fn();
const updateToolEnabled = vi.fn();
const updateAllToolsEnabled = vi.fn();

vi.mock("../../../context/AgentContext", () => ({
  useAgent: () => ({
    get agents() {
      return state.agents;
    },
    get activeAgentId() {
      return state.activeAgentId;
    },
    get activeAgent() {
      return (
        state.agents.find((row) => row.agent_id === state.activeAgentId) ?? null
      );
    },
    get loading() {
      return state.loading;
    },
    setActiveAgent: vi.fn(),
    refresh: refreshAgents,
  }),
}));

vi.mock("../../../api/modules/acp", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../../api/modules/acp")
  >();
  return {
    ...actual,
    acpApi: {
      ...actual.acpApi,
      getGlobalRunners: (...args: unknown[]) => getGlobalRunners(...args),
      updateGlobalRunners: (...args: unknown[]) => updateGlobalRunners(...args),
      updateRunner: (...args: unknown[]) => updateRunner(...args),
      probeHost: (...args: unknown[]) => probeHost(...args),
      getConfig: (...args: unknown[]) => getConfig(...args),
      updateToolEnabled: (...args: unknown[]) => updateToolEnabled(...args),
      updateAllToolsEnabled: (...args: unknown[]) =>
        updateAllToolsEnabled(...args),
    },
  };
});

import { ACPPanel } from "./index";

function makeAgent(
  id: string,
  name: string,
  partial: Partial<OctopAgent> = {},
): OctopAgent {
  return {
    id: 1,
    agent_id: id,
    name,
    description: null,
    persona_mbti: null,
    default_model: null,
    system_prompt: null,
    template_name: null,
    state: "running",
    last_error: null,
    icon: null,
    icon_name: null,
    icon_url: null,
    color: "#2563eb",
    config: {},
    is_owner: true,
    kind: "expert",
    ...partial,
  };
}

const CODEX_RUNNER = {
  enabled: false,
  command: "npx",
  args: ["-y", "@agentclientprotocol/codex-acp"],
  env: {},
  trusted: true,
  tool_parse_mode: "call_detail" as const,
  stdio_buffer_limit_bytes: 52428800,
};

async function waitTwoSwitches() {
  return waitFor(async () => {
    const found = await screen.findAllByRole("switch");
    expect(found).toHaveLength(2);
    return found;
  });
}

describe("ACPPanel apply-to-all-experts prompt", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.activeAgentId = "ai-planner";
    state.agents = [
      makeAgent("ai-planner", "规划 AI"),
      makeAgent("ai-executor", "执行 AI"),
      makeAgent("ai-checker", "检查 AI"),
      makeAgent("managed-codex", "托管 Codex", { kind: "managed" }),
      makeAgent("team-host", "团队宿主", { kind: "team" }),
      makeAgent("bridge:c1:peer", "远程专家", { bridge: true }),
    ];
    getGlobalRunners.mockResolvedValue({
      runners: {
        codex: { ...CODEX_RUNNER },
      },
      eligible_agent_ids: ["ai-planner", "ai-executor", "ai-checker"],
      tool_enabled_agent_ids: [],
    });
    getConfig.mockResolvedValue({
      tool_enabled: false,
      runners: { codex: { ...CODEX_RUNNER } },
    });
    probeHost.mockResolvedValue({
      runner: "codex",
      platform: "win32",
      command: "npx",
      args: ["-y", "@agentclientprotocol/codex-acp"],
      binary_found: true,
      acp_ok: true,
      install_script: "",
      scripts: {},
      agent_prompt: "",
      can_auto_install: false,
      status: "ready",
      reason: "ok",
    });
    updateGlobalRunners.mockImplementation(async (runners) => ({ runners }));
    updateRunner.mockImplementation(async (_name, body) => body);
    updateToolEnabled.mockResolvedValue({ tool_enabled: true });
    updateAllToolsEnabled.mockResolvedValue({
      tool_enabled: true,
      agent_ids: ["ai-planner", "ai-executor", "ai-checker"],
      updated_agent_ids: ["ai-planner", "ai-executor", "ai-checker"],
      updated_count: 3,
      total_count: 3,
    });
  });

  it("offers all-experts, current-only, and not-now when enabling a runner card and applies all in one click", async () => {
    render(
      <App>
        <ACPPanel />
      </App>,
    );

    const switches = await waitTwoSwitches();
    fireEvent.click(switches[0]);

    const allBtn = await screen.findByRole("button", {
      name: /为全部专家开启|Enable for all experts|applyAllOk/i,
    });
    expect(
      screen.getByRole("button", {
        name: /仅为.*规划 AI.*开启|规划 AI.*only|applyOnlyCurrent/i,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: /暂不开启|Not now|applyAllLater/i,
      }),
    ).toBeTruthy();

    fireEvent.click(allBtn);

    await waitFor(() => {
      expect(updateAllToolsEnabled).toHaveBeenCalledWith(true, undefined);
    });
    expect(refreshAgents).toHaveBeenCalled();
  });

  it("supports enabling only the current expert from the runner-enabled prompt", async () => {
    render(
      <App>
        <ACPPanel />
      </App>,
    );

    const switches = await waitTwoSwitches();
    fireEvent.click(switches[0]);

    const currentOnlyBtn = await screen.findByRole("button", {
      name: /仅为.*规划 AI.*开启|规划 AI.*only|applyOnlyCurrent/i,
    });
    fireEvent.click(currentOnlyBtn);

    await waitFor(() => {
      expect(updateToolEnabled).toHaveBeenCalledWith("ai-planner", true);
    });
    expect(updateAllToolsEnabled).not.toHaveBeenCalled();
  });

  it("does not prompt when all eligible solo experts already have collaboration enabled", async () => {
    getGlobalRunners.mockResolvedValue({
      runners: { codex: { ...CODEX_RUNNER } },
      eligible_agent_ids: ["ai-planner", "ai-executor", "ai-checker"],
      tool_enabled_agent_ids: ["ai-planner", "ai-executor", "ai-checker"],
    });
    getConfig.mockResolvedValue({
      tool_enabled: true,
      runners: { codex: { ...CODEX_RUNNER } },
    });

    render(
      <App>
        <ACPPanel />
      </App>,
    );

    const switches = await waitTwoSwitches();
    fireEvent.click(switches[0]);

    await waitFor(() => {
      expect(updateRunner).toHaveBeenCalledWith(
        "codex",
        expect.objectContaining({ enabled: true }),
        undefined,
      );
    });
    expect(
      screen.queryByRole("button", {
        name: /为全部专家开启|Enable for all experts|applyAllOk/i,
      }),
    ).toBeNull();
  });

  it("prompts to apply to remaining experts when turning on the current expert toggle while a runner is enabled", async () => {
    getGlobalRunners.mockResolvedValue({
      runners: {
        codex: { ...CODEX_RUNNER, enabled: true },
      },
      eligible_agent_ids: ["ai-planner", "ai-executor", "ai-checker"],
      tool_enabled_agent_ids: [],
    });

    render(
      <App>
        <ACPPanel />
      </App>,
    );

    const switches = await waitTwoSwitches();
    fireEvent.click(switches[1]);

    await waitFor(() => {
      expect(updateToolEnabled).toHaveBeenCalledWith("ai-planner", true);
    });

    const okBtn = await screen.findByRole("button", {
      name: /为其他专家开启|Enable for other experts|applyOthersOk/i,
    });
    fireEvent.click(okBtn);

    await waitFor(() => {
      expect(updateAllToolsEnabled).toHaveBeenCalledWith(true, undefined);
    });
  });

  it("does not prompt to apply to others when turning on the current expert toggle while zero runners are enabled", async () => {
    render(
      <App>
        <ACPPanel />
      </App>,
    );

    const switches = await waitTwoSwitches();
    fireEvent.click(switches[1]);

    await waitFor(() => {
      expect(updateToolEnabled).toHaveBeenCalledWith("ai-planner", true);
    });
    expect(
      screen.queryByRole("button", {
        name: /为其他专家开启|Enable for other experts|applyOthersOk/i,
      }),
    ).toBeNull();
  });
});
