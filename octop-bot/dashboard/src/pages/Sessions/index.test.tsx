import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  localSessionsApi,
  type LocalSessionsOverview,
} from "../../api/modules/localSessions";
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

const sampleOverview: LocalSessionsOverview = {
  total_sessions: 3,
  running_sessions: 1,
  engines: [
    {
      provider: "antigravity",
      label: "Antigravity",
      available: true,
      can_create: true,
      can_resume: true,
      default_model: "gemini-4-carbon",
      models: ["gemini-4-carbon", "gemini-4-neon"],
      efforts: ["low", "medium", "high"],
    },
    {
      provider: "codex",
      label: "Codex",
      available: true,
      can_create: true,
      can_resume: true,
      default_model: "gpt-6.2-astra",
      models: ["gpt-6.2-astra", "gpt-6.2-sol"],
      efforts: ["low", "medium", "high"],
    },
    {
      provider: "claude_code",
      label: "Claude Code",
      available: true,
      can_create: true,
      can_resume: true,
      default_model: "",
      models: [],
      efforts: ["low", "medium", "high"],
    },
    {
      provider: "oteam",
      label: "Oteam",
      available: true,
      can_create: true,
      can_resume: true,
      default_model: "",
      models: [],
      efforts: [],
    },
  ],
  recent: [
    {
      session_key: "codex:cx-1",
      provider: "codex",
      provider_label: "Codex",
      native_id: "cx-1",
      agent_id: null,
      thread_id: null,
      workspace_id: "ws-ai-team",
      workspace_name: "ai-team",
      workspace_path: "D:/workspace/agent/ai-team",
      cwd: "D:/workspace/agent/ai-team",
      branch: "1.0",
      title: "重构工作区会话汇总接口",
      preview: "已完成后端接口联调",
      model: "gpt-6.2-astra",
      effort: "high",
      status: "running",
      is_turn_active: true,
      live_draft_preview: "正在输出测试结果",
      updated_at: Math.floor(Date.now() / 1000) - 60,
      can_resume: true,
      can_cancel: true,
    },
    {
      session_key: "antigravity:ag-1",
      provider: "antigravity",
      provider_label: "Antigravity",
      native_id: "ag-1",
      agent_id: null,
      thread_id: null,
      workspace_id: "ws-ai-team",
      workspace_name: "ai-team",
      workspace_path: "D:/workspace/agent/ai-team",
      cwd: "D:/workspace/agent/ai-team",
      branch: "1.0",
      title: "排查前端导航高亮",
      preview: "已确认路由匹配规则",
      model: "gemini-4-carbon",
      status: "idle",
      is_turn_active: false,
      live_draft_preview: "",
      updated_at: Math.floor(Date.now() / 1000) - 600,
      can_resume: true,
      can_cancel: false,
    },
    {
      session_key: "oteam:agent-worker:th-1",
      provider: "oteam",
      provider_label: "Oteam",
      native_id: "th-1",
      agent_id: "agent-worker",
      thread_id: "th-1",
      workspace_id: "ws-ai-team",
      workspace_name: "ai-team",
      workspace_path: "D:/workspace/agent/ai-team",
      cwd: "D:/workspace/agent/ai-team",
      branch: "1.0",
      title: "执行登录回调重构任务",
      preview: "正在运行回归测试",
      model: "oteam",
      status: "idle",
      is_turn_active: false,
      live_draft_preview: "",
      updated_at: Math.floor(Date.now() / 1000) - 1200,
      can_resume: true,
      can_cancel: false,
    },
  ],
  workspaces: [
    {
      workspace_id: "ws-ai-team",
      workspace_name: "ai-team",
      workspace_path: "D:/workspace/agent/ai-team",
      branch: "1.0",
      is_registered: true,
      is_worktree: false,
      parent_workspace_id: null,
      running_count: 1,
      session_count: 3,
      sessions: [],
    },
  ],
};
sampleOverview.workspaces[0].sessions = [...sampleOverview.recent];

function renderPage(initialPath = "/sessions") {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path="/sessions" element={<SessionsPage />} />
        <Route path="/sessions/s/:sessionKey" element={<SessionsPage />} />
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

describe("SessionsPage (Multi-Agent Session Hub)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(localSessionsApi, "list").mockResolvedValue(sampleOverview);
    vi.spyOn(localSessionsApi, "subscribe").mockImplementation(() => vi.fn());
    vi.spyOn(localSessionsApi, "subscribeTurn").mockImplementation(() =>
      vi.fn(),
    );
    vi.spyOn(localSessionsApi, "detail").mockResolvedValue({
      session: sampleOverview.recent[0],
      messages: [
        {
          message_id: "m-1",
          role: "user",
          content: "帮我检查会话接口",
          thinking: "",
          tool_summary: "",
          model: "",
          created_at: 1765580000,
        },
        {
          message_id: "m-2",
          role: "assistant",
          content: "接口已核对完成，返回结构正常。",
          thinking: "",
          tool_summary: "调用了 2 次工具",
          model: "gpt-6.2-astra",
          effort: "high",
          created_at: 1765580010,
        },
      ],
      has_more: false,
    });
  });

  it("aggregates sessions across Codex, Antigravity, and Oteam under workspaces with zero approval controls", async () => {
    renderPage();
    expect(
      (await screen.findAllByText("重构工作区会话汇总接口")).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText("排查前端导航高亮").length).toBeGreaterThan(0);
    expect(
      await screen.findByText("接口已核对完成，返回结构正常。"),
    ).toBeInTheDocument();
    // Guard: left rail keeps fixed Mira proportion (not flex: 1) and does not differentiate providers
    const leftRail = screen.getByTestId("sessions-left-rail");
    expect(leftRail.style.width).toBe("236px");
    expect(leftRail.style.flex).toContain("0 0 236px");
    expect(
      screen.queryByRole("button", {
        name: /^(Antigravity|Codex|Claude|Oteam)$/,
      }),
    ).toBeNull();
    const row = screen.getAllByTestId("local-session-row-codex:cx-1")[0];
    expect(row.querySelector("svg")).toBeNull();
    // Guard: agent / model / effort identity is shown inside the conversation (reply header + composer)
    expect(
      screen.getAllByTestId("assistant-turn-identity")[0],
    ).toHaveTextContent("Codex · gpt-6.2-astra · high");
    expect(screen.getByTestId("composer-provider-identity")).toHaveTextContent(
      "Codex",
    );
    expect(screen.queryByRole("button", { name: /批准|驳回|审批/ })).toBeNull();
  });

  it("supports opening multiple sessions side-by-side in split panes and closing a pane", async () => {
    renderPage();
    await screen.findByText("接口已核对完成，返回结构正常。");
    expect(screen.getAllByTestId("session-pane-header")).toHaveLength(1);

    // Ctrl+Click second session opens it side-by-side in a second split pane
    const secondRow = screen.getAllByTestId(
      "local-session-row-antigravity:ag-1",
    )[0];
    fireEvent.click(secondRow, { ctrlKey: true });

    await waitFor(() =>
      expect(screen.getAllByTestId("session-pane-header")).toHaveLength(2),
    );
    expect(screen.getAllByTestId("pane-close-btn")).toHaveLength(2);

    // Closing one split pane returns cleanly to single-pane layout
    fireEvent.click(screen.getAllByTestId("pane-close-btn")[1]);
    await waitFor(() =>
      expect(screen.getAllByTestId("session-pane-header")).toHaveLength(1),
    );
  });

  it("supports cancelling active output on an external CLI session", async () => {
    const cancelSpy = vi.spyOn(localSessionsApi, "cancel").mockResolvedValue({
      ...sampleOverview.recent[0],
      status: "idle",
      is_turn_active: false,
      can_cancel: false,
    });
    renderPage("/sessions/s/codex%3Acx-1");
    await screen.findByText("接口已核对完成，返回结构正常。");
    fireEvent.click(
      screen.getByRole("button", { name: /中断本次输出|cancelTurn/i }),
    );
    await waitFor(() => expect(cancelSpy).toHaveBeenCalledWith("codex:cx-1"));
  });

  it("creates a new session directly inside a workspace from the workspace + button", async () => {
    const createdSession = {
      ...sampleOverview.recent[1],
      session_key: "antigravity:ag-new",
      native_id: "ag-new",
      title: "检查架构边界",
      status: "running" as const,
      is_turn_active: true,
    };
    const createSpy = vi.spyOn(localSessionsApi, "create").mockResolvedValue({
      session_key: createdSession.session_key,
      turn_id: "turn-1",
      session: createdSession,
    });

    renderPage("/sessions");
    fireEvent.click(await screen.findByTestId("new-session-ws-ws-ai-team"));

    const input = await screen.findByRole("textbox");
    fireEvent.change(input, { target: { value: "检查架构边界" } });
    fireEvent.click(screen.getByTestId("local-session-send-btn"));

    await waitFor(() =>
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: "antigravity",
          workspace_id: "ws-ai-team",
          prompt: "检查架构边界",
        }),
      ),
    );
  });

  it("keeps backward-compatible /sessions/:agentId/:threadId penetration for Messages task pills", async () => {
    renderPage("/sessions/agent-worker/th-1");
    expect(
      await screen.findByTestId("embedded-session-chat"),
    ).toHaveTextContent("/sessions:agent-worker:th-1");
    expect(screen.queryByRole("button", { name: /批准|驳回|审批/ })).toBeNull();
  });
});
