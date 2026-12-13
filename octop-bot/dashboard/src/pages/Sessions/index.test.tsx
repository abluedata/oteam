import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { acpApi } from "../../api/modules/acp";
import { executionEngineApi } from "../../api/modules/executionEngine";
import { octopAgentsApi } from "../../api/modules/octopAgents";
import { workspacesApi } from "../../api/modules/workspaces";
import {
  workspaceSessionsApi,
  type WorkspaceSessionsOverview,
} from "../../api/modules/workspaceSessions";
import { useEmbeddedChat, type ChatPageProps } from "../Chat/ChatRouteContext";
import SessionsPage from "./index";

vi.mock("../Chat", () => ({
  default: function MockEmbeddedChat({ routeParams }: ChatPageProps) {
    const host = useEmbeddedChat();
    return (
      <div data-testid="embedded-session-chat">
        {host?.basePath}:{routeParams?.agentId}:{routeParams?.threadId ?? ""}
      </div>
    );
  },
}));

const sampleOverview: WorkspaceSessionsOverview = {
  total_sessions: 2,
  running_sessions: 1,
  workspaces: [
    {
      workspace_id: "ws-1",
      workspace_name: "Oteam 核心仓",
      workspace_path: "D:/workspace/agent/ai-team",
      branch: "1.0",
      running_count: 1,
      sessions: [
        {
          agent_id: "agent-codex",
          name: "Codex 执行助手",
          engine: "codex",
          source: "acp",
          status: "running",
          active_thread_id: "th-1",
          is_turn_active: true,
          live_draft_preview: "正在生成 workspace_sessions 流式推送",
          recent_threads: [
            {
              thread_id: "th-1",
              title: "阶段 2 实时流",
              is_active: true,
              is_turn_active: true,
              updated_at: 1765580000,
            },
            {
              thread_id: "th-2",
              title: "历史排障",
              is_active: false,
              is_turn_active: false,
              updated_at: 1765578000,
            },
          ],
          last_message_preview: "正在生成 workspace_sessions API",
          updated_at: 1765580000,
        },
        {
          agent_id: "agent-planner",
          name: "代码评审助手",
          engine: "claude",
          source: "managed",
          status: "stopped",
          active_thread_id: null,
          is_turn_active: false,
          live_draft_preview: "",
          recent_threads: [],
          last_message_preview: "",
          updated_at: 1765579000,
        },
      ],
    },
  ],
};

function renderPage(initialPath = "/sessions") {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path="/sessions" element={<SessionsPage />} />
        <Route path="/sessions/:agentId" element={<SessionsPage />} />
        <Route path="/sessions/:agentId/:threadId" element={<SessionsPage />} />
        <Route
          path="/workspaces/:workspaceId?"
          element={<div>workspace-view</div>}
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe("SessionsPage", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(workspaceSessionsApi, "list").mockResolvedValue(sampleOverview);
    vi.spyOn(workspaceSessionsApi, "subscribe").mockImplementation(() =>
      vi.fn(),
    );
    vi.spyOn(workspacesApi, "list").mockResolvedValue({
      items: [
        {
          id: "ws-1",
          name: "Oteam 核心仓",
          display_path: "D:/workspace/agent/ai-team",
          root_path: "D:/workspace/agent/ai-team",
          kind: "local_dir",
          is_git_repo: true,
          branch: "1.0",
          changed_count: 0,
          exists: true,
          can_remove: true,
        },
      ],
      capabilities: {
        is_admin: true,
        in_container: false,
        git_available: true,
        workspace_root_dir: null,
      },
    });
    vi.spyOn(executionEngineApi, "get").mockResolvedValue({
      engine: {
        kind: "external_agent",
        runner: "antigravity",
        provider_name: "",
        model: "",
        activated_at: 0,
        activated_by: 1,
      },
      label: "Antigravity",
      ready: true,
      regular_model_available: false,
      background_assist_mode: "degraded",
      multi_user_server: false,
      multi_user_allowed: false,
      policy_allowed: true,
      can_manage: true,
      is_admin: true,
      external_agents: [],
    });
    vi.spyOn(acpApi, "getGlobalRunners").mockResolvedValue({ runners: {} });
  });

  it("embeds live agent chat in execution layer without exposing approval controls", async () => {
    renderPage();
    expect(await screen.findByText(/Oteam 核心仓/)).toBeInTheDocument();
    expect(screen.getAllByText("Codex 执行助手").length).toBeGreaterThan(0);
    expect(
      screen.getByText("正在生成 workspace_sessions 流式推送"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("embedded-session-chat")).toHaveTextContent(
      "/sessions:agent-codex:th-1",
    );
    expect(screen.queryByRole("button", { name: /批准|驳回|审批/ })).toBeNull();
  });

  it("cancels an active turn without stopping the agent", async () => {
    const cancelSpy = vi
      .spyOn(workspaceSessionsApi, "cancel")
      .mockResolvedValue({
        ...sampleOverview.workspaces[0].sessions[0],
        status: "idle",
        is_turn_active: false,
        live_draft_preview: "",
      });
    renderPage("/sessions/agent-codex/th-1");
    await screen.findByText(/Oteam 核心仓/);
    fireEvent.click(
      screen.getByRole("button", { name: /中断本次输出|cancelTurn/i }),
    );
    await waitFor(() =>
      expect(cancelSpy).toHaveBeenCalledWith("agent-codex", "th-1"),
    );
  });

  it("hides turn cancel button when viewing an inactive historical thread", async () => {
    renderPage("/sessions/agent-codex/th-2");
    await screen.findByText(/Oteam 核心仓/);
    expect(
      screen.queryByRole("button", { name: /中断本次输出|cancelTurn/i }),
    ).toBeNull();
  });

  it("confirms before stopping a running workspace session agent", async () => {
    const stopSpy = vi.spyOn(workspaceSessionsApi, "stop").mockResolvedValue({
      ...sampleOverview.workspaces[0].sessions[0],
      status: "stopped",
      is_turn_active: false,
    });
    renderPage("/sessions/agent-codex");
    await screen.findByText(/Oteam 核心仓/);
    fireEvent.click(screen.getByRole("button", { name: /停止智能体|stop/i }));
    expect(stopSpy).not.toHaveBeenCalled();
    await screen.findByText(/confirmStop|停止 Codex 执行助手/i);
    const confirmBtns = screen.getAllByRole("button", {
      name: /停止智能体|stop/i,
    });
    fireEvent.click(confirmBtns[confirmBtns.length - 1]);
    await waitFor(() => expect(stopSpy).toHaveBeenCalledWith("agent-codex"));
  });

  it("starts a stopped workspace session agent via API", async () => {
    const startSpy = vi.spyOn(workspaceSessionsApi, "start").mockResolvedValue({
      ...sampleOverview.workspaces[0].sessions[1],
      status: "idle",
    });
    renderPage("/sessions/agent-planner");
    await screen.findByText(/Oteam 核心仓/);
    fireEvent.click(screen.getByRole("button", { name: /启动|start/i }));
    await waitFor(() => expect(startSpy).toHaveBeenCalledWith("agent-planner"));
  });

  it("shows registered workspaces when no local agents exist and creates one directly", async () => {
    vi.spyOn(workspaceSessionsApi, "list")
      .mockResolvedValueOnce({
        workspaces: [],
        total_sessions: 0,
        running_sessions: 0,
      })
      .mockResolvedValue(sampleOverview);
    const createSpy = vi
      .spyOn(octopAgentsApi, "createWorkspaceAgent")
      .mockResolvedValue({
        agent_id: "agent-codex",
        name: "Oteam 核心仓 执行智能体",
      });

    renderPage("/sessions");
    const startBtn = await screen.findByTestId("start-workspace-agent-ws-1");
    fireEvent.click(startBtn);

    const confirmBtn = await screen.findByRole("button", {
      name: /新建并启动|createConfirm/i,
    });
    fireEvent.click(confirmBtn);

    await waitFor(() =>
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          workspace_dir: "D:/workspace/agent/ai-team",
        }),
      ),
    );
    expect(
      await screen.findByTestId("embedded-session-chat"),
    ).toHaveTextContent("/sessions:agent-codex:th-1");
  });
});
