import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  workspaceSessionsApi,
  type WorkspaceSessionsOverview,
} from "../../api/modules/workspaceSessions";
import SessionsPage from "./index";

vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "Asia/Shanghai",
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
        <Route
          path="/chat/:agentId/:threadId?"
          element={<div>chat-view</div>}
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe("SessionsPage", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(workspaceSessionsApi, "list").mockResolvedValue(sampleOverview);
  });

  it("groups workspace execution sessions without exposing approval controls", async () => {
    renderPage();
    expect(await screen.findByText(/Oteam 核心仓/)).toBeInTheDocument();
    expect(screen.getAllByText("Codex 执行助手").length).toBeGreaterThan(0);
    expect(
      screen.getByText("正在生成 workspace_sessions API"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /批准|驳回|审批/ })).toBeNull();
  });

  it("confirms before stopping a running workspace session agent", async () => {
    const stopSpy = vi.spyOn(workspaceSessionsApi, "stop").mockResolvedValue({
      ...sampleOverview.workspaces[0].sessions[0],
      status: "stopped",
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
});
