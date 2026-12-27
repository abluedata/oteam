import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  localSessionsApi,
  type LocalSessionsOverview,
} from "../../api/modules/localSessions";
import { octopBotApi } from "../../api/modules/octopBot/botWorkspace";
import { workspacesApi } from "../../api/modules/workspaces";
import { useEmbeddedChat, type ChatPageProps } from "../Chat/ChatRouteContext";
import { clearSessionCaches } from "./sessionCaches";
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
    clearSessionCaches();
    vi.restoreAllMocks();
    vi.spyOn(localSessionsApi, "list").mockResolvedValue(sampleOverview);
    vi.spyOn(localSessionsApi, "subscribe").mockImplementation(() => vi.fn());
    vi.spyOn(localSessionsApi, "subscribeTurn").mockImplementation(() =>
      vi.fn(),
    );
    vi.spyOn(workspacesApi, "gitStatus").mockResolvedValue({
      is_repo: true,
      git_available: true,
      branch: "1.0",
      upstream: null,
      ahead: 0,
      behind: 0,
      head_short: "2697b81",
      added: 12,
      removed: 3,
      files: [
        {
          path: "src/app.tsx",
          status: "modified",
          staged: false,
          added: 12,
          removed: 3,
          orig_path: null,
        },
      ],
    });
    vi.spyOn(workspacesApi, "listFiles").mockResolvedValue({
      path: ".",
      query: "",
      entries: [
        {
          name: "README.md",
          path: "README.md",
          is_dir: false,
          size: 42,
          modified_ms: 1765580000000,
        },
      ],
      truncated: false,
    });
    vi.spyOn(workspacesApi, "gitDiff").mockResolvedValue({
      path: "src/app.tsx",
      staged: false,
      diff: "@@ -1,2 +1,3 @@\n+export const ok = true;\n",
      truncated: false,
      binary: false,
    });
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

  it("opens a direct transcript before the workspace scan finishes and reads it only once", async () => {
    let finish!: (data: LocalSessionsOverview) => void;
    vi.mocked(localSessionsApi.list).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const key = sampleOverview.recent[0].session_key;
    renderPage(`/sessions/s/${encodeURIComponent(key)}`);
    expect(
      await screen.findByText("接口已核对完成，返回结构正常。"),
    ).toBeInTheDocument();
    expect(localSessionsApi.detail).toHaveBeenCalledWith(key);
    finish(sampleOverview);
    await screen.findAllByText("排查前端导航高亮");
    expect(localSessionsApi.detail).toHaveBeenCalledTimes(1);
  });

  it("reuses the sessions stream and shows each local session once in the panorama", async () => {
    vi.spyOn(octopBotApi, "workspace").mockResolvedValue({
      revision: 1,
      pinned: [],
      sections: [],
      chief_id: "chief",
      groups: [],
      bots: [],
    });
    renderPage();
    await screen.findByTestId("sessions-running-section");
    fireEvent.click(screen.getByRole("button", { name: "会话全景" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getAllByRole("link")).toHaveLength(3);
    const local = dialog.getByRole("link", { name: /排查前端导航高亮/ });
    expect(local).toHaveAttribute("href", "/sessions/s/antigravity%3Aag-1");
    expect(localSessionsApi.subscribe).toHaveBeenCalledOnce();
    fireEvent.click(dialog.getByRole("button", { name: "关闭全景" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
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

  it("shows active and recent sessions above workspaces and respects the running filter", async () => {
    renderPage();
    const running = await screen.findByTestId("sessions-running-section");
    const recent = screen.getByTestId("sessions-recent-section");
    expect(
      within(running).getByText(sampleOverview.recent[0].title),
    ).toBeInTheDocument();
    expect(
      within(recent).queryByText(sampleOverview.recent[0].title),
    ).toBeNull();
    expect(
      within(recent).getByText(sampleOverview.recent[1].title),
    ).toBeInTheDocument();
    expect(
      running.compareDocumentPosition(recent) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      recent.compareDocumentPosition(
        screen.getByTestId("workspace-group-ws-ai-team"),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(screen.getByTestId("sessions-rail-more"));
    fireEvent.click(screen.getByTestId("sessions-filter-running-btn"));
    expect(screen.queryByTestId("sessions-recent-section")).toBeNull();
    expect(screen.getByTestId("sessions-running-section")).toBeInTheDocument();
  });

  it("expands recent sessions and filters both shortcut groups by search", async () => {
    const sessions = Array.from({ length: 6 }, (_, index) => ({
      ...sampleOverview.recent[1],
      session_key: `codex:recent-${index}`,
      title: `历史会话 ${index}`,
      updated_at: 1000 - index,
    }));
    vi.spyOn(localSessionsApi, "list").mockResolvedValue({
      ...sampleOverview,
      recent: [sampleOverview.recent[0], ...sessions],
      workspaces: [
        {
          ...sampleOverview.workspaces[0],
          sessions: [sampleOverview.recent[0], ...sessions],
        },
      ],
    });
    renderPage();
    const recent = await screen.findByTestId("sessions-recent-section");
    expect(within(recent).getAllByTestId(/^local-session-row-/)).toHaveLength(
      3,
    );
    fireEvent.click(within(recent).getByRole("button", { name: /还有 3 个/ }));
    expect(recent).not.toBeVisible();
    const detailRows = () =>
      within(screen.getByTestId("session-detail-list")).getAllByTestId(
        /^local-session-row-/,
      );
    expect(detailRows()).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: /返回.*最近/ }));
    expect(recent).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /还有 2 个/ }));
    expect(detailRows()).toHaveLength(7);
    expect(recent).not.toBeVisible();

    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "历史会话 5" },
    });
    expect(screen.queryByTestId("sessions-running-section")).toBeNull();
    expect(within(recent).getAllByTestId(/^local-session-row-/)).toHaveLength(
      1,
    );
    expect(within(recent).getByText("历史会话 5")).toBeInTheDocument();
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

  it("creates a workspace session and prepares the next agent during the very first response", async () => {
    const createdSession = {
      ...sampleOverview.recent[1],
      session_key: "antigravity:ag-new",
      native_id: "ag-new",
      title: "检查架构边界",
      status: "running" as const,
      is_turn_active: true,
      can_cancel: true,
    };
    const recent = [createdSession, ...sampleOverview.recent];
    vi.mocked(localSessionsApi.list)
      .mockResolvedValueOnce(sampleOverview)
      .mockResolvedValue({
        ...sampleOverview,
        recent,
        workspaces: [{ ...sampleOverview.workspaces[0], sessions: recent }],
      });
    vi.mocked(localSessionsApi.detail).mockResolvedValue({
      session: createdSession,
      messages: [],
      has_more: false,
    });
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
    const send = vi.spyOn(localSessionsApi, "send");
    await screen.findByTestId("local-session-cancel-btn");
    const next = screen.getByRole("textbox");
    fireEvent.change(next, { target: { value: "先写下一条" } });
    fireEvent.click(screen.getByTestId("session-agent-picker"));
    fireEvent.click(
      await screen.findByTestId("pick-codex", {}, { timeout: 1000 }),
    );
    expect(screen.getByTestId("handoff-destination")).toHaveTextContent(
      "Codex",
    );
    expect(next).toHaveValue("先写下一条");
    fireEvent.keyDown(next, { key: "Enter", code: "Enter", keyCode: 13 });
    expect(send).not.toHaveBeenCalled();
    expect(createSpy).toHaveBeenCalledOnce();
  });

  it("keeps backward-compatible /sessions/:agentId/:threadId penetration for Messages task pills", async () => {
    renderPage("/sessions/agent-worker/th-1");
    expect(
      await screen.findByTestId("embedded-session-chat"),
    ).toHaveTextContent("/sessions:agent-worker:th-1");
    expect(screen.queryByRole("button", { name: /批准|驳回|审批/ })).toBeNull();
  });

  it("switches smoothly between multi-session split panes and maximized single-session tab view", async () => {
    renderPage();
    await screen.findByText("接口已核对完成，返回结构正常。");
    expect(screen.getByTestId("session-tab-strip")).toBeInTheDocument();

    // Ctrl+Click opens second session side-by-side in split view
    fireEvent.click(
      screen.getAllByTestId("local-session-row-antigravity:ag-1")[0],
      { ctrlKey: true },
    );
    await waitFor(() =>
      expect(screen.getByTestId("sessions-split-row")).toBeInTheDocument(),
    );
    expect(screen.getAllByTestId("pane-maximize-btn")).toHaveLength(2);

    // Clicking Maximize switches to single-session maximized view with both sessions kept as tabs
    fireEvent.click(screen.getAllByTestId("pane-maximize-btn")[1]);
    await waitFor(() =>
      expect(screen.getByTestId("session-tab-strip")).toBeInTheDocument(),
    );
    expect(screen.getAllByRole("tab")).toHaveLength(2);

    // Clicking the split toggle button restores multi-session side-by-side split view
    fireEvent.click(screen.getByTestId("stage-toggle-split-btn"));
    await waitFor(() =>
      expect(screen.getByTestId("sessions-split-row")).toBeInTheDocument(),
    );
  });

  it("displays Oteam brand logo in new session empty state and groups nested worktrees cleanly", async () => {
    const multiProjectOverview: LocalSessionsOverview = {
      ...sampleOverview,
      workspaces: [
        ...sampleOverview.workspaces,
        {
          workspace_id: "ws-wt-active",
          workspace_name: "refactor/arch-governance",
          workspace_path: "D:/workspace/agent/ai-team-wt-arch",
          branch: "refactor/arch-governance",
          is_registered: true,
          is_worktree: true,
          parent_workspace_id: "ws-ai-team",
          running_count: 0,
          session_count: 1,
          sessions: [
            {
              ...sampleOverview.recent[1],
              session_key: "codex:wt-1",
              workspace_id: "ws-wt-active",
              workspace_name: "refactor/arch-governance",
              branch: "refactor/arch-governance",
              title: "治理架构边界检查",
            },
          ],
        },
        {
          workspace_id: "ws-wt-empty",
          workspace_name: "feat/empty-wt",
          workspace_path: "D:/workspace/agent/ai-team-wt-empty",
          branch: "feat/empty-wt",
          is_registered: true,
          is_worktree: true,
          parent_workspace_id: "ws-ai-team",
          running_count: 0,
          session_count: 0,
          sessions: [],
        },
        {
          workspace_id: "ws-other-project",
          workspace_name: "runtime-agent",
          workspace_path: "D:/workspace/agent/runtime-agent",
          branch: "main",
          is_registered: true,
          is_worktree: false,
          parent_workspace_id: null,
          running_count: 0,
          session_count: 0,
          sessions: [],
        },
      ],
    };
    vi.spyOn(localSessionsApi, "list").mockResolvedValue(multiProjectOverview);

    renderPage("/sessions");
    expect(await screen.findByText("runtime-agent")).toBeInTheDocument();
    expect(screen.getByText("refactor/arch-governance")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("workspace-group-ws-ai-team")).getByText(
        "治理架构边界检查",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("1 个 worktree 没有对话")).toBeInTheDocument();

    // Open a new session tab and verify Oteam product logo is shown
    fireEvent.click(screen.getByTestId("session-tab-add-btn"));
    const logo = await screen.findByTestId("new-session-brand-logo");
    expect(logo).toHaveAttribute("alt", "Oteam");
    expect(logo.getAttribute("src")).toContain("logo_mark.svg");
  });

  it("reveals a linked file in the registered workspace, including nested folders", async () => {
    const session = {
      ...sampleOverview.recent[0],
      cwd: "D:/workspace/agent/ai-team/reports",
    };
    const detail = await localSessionsApi.detail(session.session_key);
    vi.mocked(localSessionsApi.detail).mockResolvedValue({
      ...detail,
      session,
      messages: [
        {
          ...detail.messages[1],
          content: "[实施规划](summary.md) [官网](https://example.com)",
        },
      ],
    });
    vi.mocked(localSessionsApi.list).mockResolvedValue({
      ...sampleOverview,
      recent: [session],
    });
    vi.mocked(workspacesApi.listFiles).mockImplementation(
      async (_id, path = ".") => ({
        path,
        query: "",
        truncated: false,
        entries:
          path === "."
            ? [
                {
                  name: "reports",
                  path: "reports",
                  is_dir: true,
                  size: 0,
                  modified_ms: 0,
                },
              ]
            : [
                {
                  name: "summary.md",
                  path: "reports/summary.md",
                  is_dir: false,
                  size: 1,
                  modified_ms: 0,
                },
              ],
      }),
    );
    const load = vi
      .spyOn(workspacesApi, "fetchFileBlob")
      .mockResolvedValue(new Blob(["# 工作区里的规划"]));
    renderPage();
    await waitFor(() =>
      expect(screen.getByRole("link", { name: "实施规划" })).toHaveAttribute(
        "title",
        "summary.md",
      ),
    );
    expect(screen.getByRole("link", { name: "官网" })).toHaveAttribute(
      "target",
      "_blank",
    );
    fireEvent.click(screen.getByRole("link", { name: "实施规划" }));
    const selected = await screen.findByTestId(
      "companion-tree-reports/summary.md",
    );
    expect(selected).toBeVisible();
    expect(
      within(screen.getByTestId("session-workspace-preview")).getByRole("tab", {
        name: "summary.md",
      }),
    ).toHaveAttribute("aria-selected", "true");
    expect(
      await screen.findByRole("heading", { name: "工作区里的规划" }),
    ).toBeVisible();
    expect(load).toHaveBeenCalledWith("ws-ai-team", "reports/summary.md", true);
    expect(screen.queryByText("workspace-view")).not.toBeInTheDocument();
  });

  it("shows a linked file from an unregistered local session read-only in the companion workspace", async () => {
    const session = {
      ...sampleOverview.recent[0],
      workspace_id: "local-sample",
    };
    const detail = await localSessionsApi.detail(session.session_key);
    vi.mocked(localSessionsApi.detail).mockResolvedValue({
      ...detail,
      session,
      messages: [{ ...detail.messages[1], content: "[实施规划](summary.md)" }],
    });
    vi.mocked(localSessionsApi.list).mockResolvedValue({
      ...sampleOverview,
      recent: [session],
      workspaces: [],
    });
    const load = vi
      .spyOn(localSessionsApi, "fetchMediaBlob")
      .mockResolvedValue(new Blob(["# 本地只读规划"]));
    renderPage();
    await waitFor(() =>
      expect(screen.getByRole("link", { name: "实施规划" })).toHaveAttribute(
        "title",
        "summary.md",
      ),
    );
    fireEvent.click(screen.getByRole("link", { name: "实施规划" }));
    const preview = await screen.findByTestId("session-workspace-preview");
    expect(
      await within(preview).findByRole("heading", { name: "本地只读规划" }),
    ).toBeVisible();
    expect(within(preview).queryByRole("button", { name: "编辑" })).toBeNull();
    expect(load).toHaveBeenCalledWith(session.session_key, "summary.md");
  });

  it("adds a workspace reference to the active draft without sending or opening a preview", async () => {
    renderPage("/sessions");
    await screen.findByText("接口已核对完成，返回结构正常。");
    const input = within(screen.getByTestId("session-composer-card")).getByRole(
      "textbox",
    );
    fireEvent.change(input, { target: { value: "请查看" } });
    fireEvent.click(await screen.findByTestId("composer-changes-pill"));
    const drawer = within(
      await screen.findByTestId("session-workspace-drawer"),
    );
    fireEvent.click(drawer.getByRole("tab", { name: "文件" }));
    fireEvent.contextMenu(
      await drawer.findByTestId("companion-tree-README.md"),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "添加到当前对话" }),
    );
    expect(input).toHaveValue("请查看 @README.md ");
    expect(screen.queryByTestId("session-workspace-preview")).toBeNull();
    fireEvent.change(input, { target: { value: "" } });
  });

  it("searches workspace names and content from the session drawer", async () => {
    renderPage("/sessions");
    await screen.findByText("接口已核对完成，返回结构正常。");
    fireEvent.click(await screen.findByTestId("composer-changes-pill"));
    const drawer = within(
      await screen.findByTestId("session-workspace-drawer"),
    );
    fireEvent.click(drawer.getByRole("tab", { name: "文件" }));
    await drawer.findByTestId("companion-tree-README.md");
    vi.mocked(workspacesApi.listFiles).mockResolvedValueOnce({
      path: ".",
      query: "api",
      truncated: false,
      entries: [
        {
          name: "app.ts",
          path: "src/app.ts",
          is_dir: false,
          modified_ms: 0,
          size: 20,
          content_match: { line: 2, preview: "const API = {}" },
        },
      ],
    });
    const input = drawer.getByPlaceholderText("搜索文件名或内容");
    fireEvent.change(input, { target: { value: "api" } });
    expect(workspacesApi.listFiles).toHaveBeenCalledWith(
      "ws-ai-team",
      ".",
      "api",
      expect.any(AbortSignal),
    );
    expect(await drawer.findByText("API", { selector: "mark" })).toBeVisible();
    fireEvent.change(input, { target: { value: "" } });
    expect(drawer.getByTestId("companion-tree-README.md")).toBeVisible();
  });

  it("opens companion workspace drawer beside the session for files and Git diff without leaving /sessions", async () => {
    renderPage("/sessions");
    await screen.findByText("接口已核对完成，返回结构正常。");

    const changesPill = await screen.findByTestId("composer-changes-pill");
    expect(changesPill).toHaveTextContent("1");
    fireEvent.click(changesPill);

    expect(
      await screen.findByTestId("session-workspace-drawer"),
    ).toBeInTheDocument();
    const gitRow = await screen.findByTestId("companion-git-file-src/app.tsx");
    fireEvent.click(gitRow);
    expect(
      await screen.findByText(/export const ok = true/),
    ).toBeInTheDocument();

    const drawer = within(screen.getByTestId("session-workspace-drawer"));
    const preview = within(screen.getByTestId("session-workspace-preview"));
    expect(preview.getByTestId("workspaces-stage-pane")).toBeVisible();
    expect(drawer.queryByTestId("workspaces-stage-pane")).toBeNull();
    expect(drawer.getByTestId("companion-git-file-src/app.tsx")).toBeVisible();

    vi.spyOn(workspacesApi, "fetchFileBlob").mockResolvedValue(
      new Blob(["# 项目说明"], { type: "text/markdown" }),
    );
    fireEvent.click(drawer.getByRole("tab", { name: "文件" }));
    const file = await drawer.findByTestId("companion-tree-README.md");
    fireEvent.click(file);
    expect(
      await preview.findByRole("heading", { name: "项目说明" }),
    ).toBeVisible();
    expect(drawer.getByTestId("companion-tree-README.md")).toBeVisible();
    expect(drawer.getByRole("tab", { name: "记忆" })).toBeVisible();
    expect(drawer.getByRole("button", { name: "添加文件夹" })).toBeVisible();
    fireEvent.click(file);
    expect(preview.getAllByRole("tab")).toHaveLength(2);
    fireEvent.click(preview.getByRole("button", { name: "全屏查看" }));
    expect(screen.getByTestId("session-workspace-preview")).toHaveAttribute(
      "data-fullscreen",
      "true",
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByTestId("session-workspace-preview")).toHaveAttribute(
      "data-fullscreen",
      "false",
    );
    const memory = vi.spyOn(workspacesApi, "listMemories").mockResolvedValue({
      items: [
        {
          name: "AGENTS.md",
          path: "AGENTS.md",
          category: "agent",
          is_dir: false,
          size: 64,
          modified_ms: 1765580000000,
        },
      ],
    });
    fireEvent.click(drawer.getByRole("tab", { name: "记忆" }));
    expect(await drawer.findByText("AGENTS.md")).toBeVisible();
    expect(memory).toHaveBeenCalledWith("ws-ai-team");
    fireEvent.click(drawer.getByRole("tab", { name: "文件" }));
    fireEvent.click(preview.getByRole("tab", { name: /app.tsx/ }));
    expect(await preview.findByText(/export const ok = true/)).toBeVisible();
    fireEvent.click(preview.getByRole("button", { name: /关闭.*app.tsx/ }));
    expect(
      await preview.findByRole("heading", { name: "项目说明" }),
    ).toBeVisible();
    fireEvent.click(preview.getByRole("button", { name: /关闭.*README.md/ }));
    expect(screen.queryByTestId("session-workspace-preview")).toBeNull();
    expect(drawer.getByTestId("companion-tree-README.md")).toBeVisible();

    fireEvent.click(screen.getByTestId("close-workspace-drawer-btn"));
    await waitFor(() =>
      expect(screen.queryByTestId("session-workspace-drawer")).toBeNull(),
    );
  });

  it("opens Ctrl+K quick switcher modal to search and jump across sessions", async () => {
    renderPage("/sessions");
    await screen.findByText("接口已核对完成，返回结构正常。");

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = await screen.findByTestId("quick-switcher-input");
    fireEvent.change(input, { target: { value: "导航高亮" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() =>
      expect(screen.queryByTestId("sessions-quick-switcher")).toBeNull(),
    );
  });

  it("renders workspace initialization selector when uninitialized and saves selection", async () => {
    vi.spyOn(localSessionsApi, "list").mockResolvedValueOnce({
      initialized: false,
      selected_providers: [],
      selected_workspace_ids: [],
      total_sessions: 0,
      running_sessions: 0,
      engines: sampleOverview.engines,
      recent: [],
      workspaces: [],
    });
    const getInitSpy = vi
      .spyOn(localSessionsApi, "getInitOptions")
      .mockResolvedValueOnce({
        initialized: false,
        selected_providers: [],
        selected_workspace_ids: [],
        providers: [],
        workspaces: [
          {
            workspace_id: "ws-ai-team",
            workspace_name: "ai-team",
            workspace_path: "D:/workspace/agent/ai-team",
            branch: "1.0",
            is_registered: true,
            is_worktree: false,
            parent_workspace_id: null,
            session_count: 3,
            providers: ["codex"],
          },
        ],
      });
    const saveInitSpy = vi
      .spyOn(localSessionsApi, "saveInit")
      .mockResolvedValueOnce({
        initialized: true,
        selected_providers: [],
        selected_workspace_ids: ["ws-ai-team"],
      });

    renderPage("/sessions");

    expect(await screen.findByTestId("session-init-panel")).toBeInTheDocument();
    await screen.findByTestId("init-workspace-item-ws-ai-team");
    expect(getInitSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("init-workspace-item-ws-ai-team"));
    fireEvent.click(screen.getByTestId("session-init-confirm-btn"));

    await waitFor(() =>
      expect(saveInitSpy).toHaveBeenCalledWith({
        providers: [],
        workspace_ids: ["ws-ai-team"],
      }),
    );
  });

  it("opens more actions menu and switches into conversation overview with turns, docs, usage, and session id", async () => {
    renderPage("/sessions");
    await screen.findAllByText("重构工作区会话汇总接口");

    const moreBtns = screen.getAllByTestId("session-more-actions-btn");
    fireEvent.click(moreBtns[0]);

    const menu = await screen.findByTestId("session-more-menu");
    expect(menu).toHaveTextContent("对话概览");
    expect(menu).toHaveTextContent("分享与导出");
    expect(menu).toHaveTextContent("新建标签页");
    expect(menu).toHaveTextContent("终端形态");
    expect(menu).toHaveTextContent("在侧栏中定位");
    expect(menu).toHaveTextContent("看这个会话做出的文档");
    expect(menu).toHaveTextContent("共享给成员");
    expect(menu).toHaveTextContent("本会话用量");
    expect(menu).toHaveTextContent("分享到聊天");
    expect(menu).toHaveTextContent("向右分割");
    expect(menu).toHaveTextContent("向下分割");
    expect(menu).toHaveTextContent("移到分组");
    expect(menu).toHaveTextContent("打开终端");
    expect(screen.getByTestId("session-action-share-members")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByTestId("session-action-move-group")).toBeDisabled();
    expect(screen.getByTestId("session-action-open-terminal")).toBeDisabled();

    fireEvent.click(screen.getByTestId("session-action-overview"));

    const overview = await screen.findByTestId("session-overview-panel");
    expect(overview).toHaveTextContent("轮次");
    expect(overview).toHaveTextContent("文档");
    expect(overview).toHaveTextContent("SESSION ID");
  });
});
