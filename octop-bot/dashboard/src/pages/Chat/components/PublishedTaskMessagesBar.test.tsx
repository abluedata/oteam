import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  organizationMessagesApi,
  type LinkedTaskMessage,
} from "../../../api/modules/organizationMessages";
import { desktopApi } from "../../../api/modules/remote/desktop";
import { workspaceSessionsApi } from "../../../api/modules/workspaceSessions";
import { PublishedTaskMessagesBar } from "./PublishedTaskMessagesBar";

function LocationProbe() {
  const { pathname, search } = useLocation();
  return <output data-testid="loc-probe">{`${pathname}${search}`}</output>;
}

const sampleTask: LinkedTaskMessage = {
  link_id: 1,
  group_id: "goal-42",
  source_kind: "chat_thread",
  source_id: "thread-1",
  agent_id: "main",
  title: "重构登录回调鉴权",
  workspace_id: "ws-default",
  project_id: "oteam",
  status: "waiting",
  generation: 2,
  requirements_version: 1,
  decider_id: 1,
  revoked: false,
  run_id: "run-99",
  strategy: "single",
  dispatched_agents: [
    {
      agent_id: "agent-codex",
      name: "Codex 执行助手",
      engine: "codex",
      workspace_id: "ws-default",
      workspace_name: "Oteam 核心仓",
      status: "running",
      active_thread_id: "th-7",
      live_preview: "正在修改登录回调",
      reused_session: true,
    },
  ],
  pending: [
    {
      pending_id: "p-1",
      kind: "prototype",
      seat_id: "owner",
      assignee_id: 1,
      revision: 1,
      summary: "确认登录回调改造方案原型",
      expires_at: 0,
      can_act: true,
    },
  ],
  created_at: 1765580000,
};

describe("PublishedTaskMessagesBar", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("renders nothing for ordinary conversations with no published tasks", () => {
    const { container } = render(
      <MemoryRouter>
        <PublishedTaskMessagesBar
          items={[]}
          loading={false}
          onRefresh={vi.fn()}
          onOpenDetail={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(container.firstChild).toBeNull();
  });

  it("shows the returned result before execution options and labels review as pending", () => {
    render(
      <MemoryRouter>
        <PublishedTaskMessagesBar
          items={[{ ...sampleTask, result_excerpt: "草稿已整理出三项要点。" }]}
          loading={false}
          onRefresh={vi.fn()}
          onOpenDetail={vi.fn()}
        />
      </MemoryRouter>,
    );
    const result = screen.getByText("草稿已整理出三项要点。");
    expect(result).toBeVisible();
    expect(
      screen.getByText("执行概要：已生成文本交付，待验收。"),
    ).toBeVisible();
    const controls = screen.getByRole("button", { name: "查看详情" });
    expect(
      result.compareDocumentPosition(controls) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("renders approval controls on published tasks and submits confirm_prototype", async () => {
    const commandSpy = vi.spyOn(desktopApi, "command").mockResolvedValue({
      target_type: "team_task",
      target_id: "goal-42",
      run_id: "run-99",
      generation: 2,
      requirements_version: 1,
      status: "running",
      command_id: "cmd-1",
      kind: "confirm_prototype",
      received_at: 1765580010,
    });
    const onRefresh = vi.fn();
    const onOpenDetail = vi.fn();

    render(
      <MemoryRouter>
        <PublishedTaskMessagesBar
          items={[sampleTask]}
          loading={false}
          onRefresh={onRefresh}
          onOpenDetail={onOpenDetail}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText("重构登录回调鉴权")).toBeInTheDocument();
    expect(screen.getByText("确认登录回调改造方案原型")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", {
        name: /confirm_prototype|确认原型|approve|批\s*准/i,
      }),
    );
    expect(commandSpy).not.toHaveBeenCalled();
    await screen.findByText(/approveConfirmTitle|确认执行/i);
    const confirmBtns = screen.getAllByRole("button", {
      name: /confirm_prototype|确认原型|approve|批\s*准/i,
    });
    expect(confirmBtns.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(confirmBtns[confirmBtns.length - 1]);
    await waitFor(() =>
      expect(commandSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          target_type: "team_task",
          target_id: "goal-42",
          run_id: "run-99",
          kind: "confirm_prototype",
          pending_id: "p-1",
          seat_id: "owner",
          revision: 1,
        }),
      ),
    );
    expect(onRefresh).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole("button", { name: /openDetail|查看详情/i }),
    );
    expect(onOpenDetail).toHaveBeenCalledWith("goal-42");
  });

  it("navigates directly to the dispatched workspace session stream when clicking a session capsule", async () => {
    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <Routes>
          <Route
            path="/chat"
            element={
              <PublishedTaskMessagesBar
                items={[sampleTask]}
                loading={false}
                onRefresh={vi.fn()}
                onOpenDetail={vi.fn()}
              />
            }
          />
          <Route
            path="/sessions/:agentId/:threadId?"
            element={<LocationProbe />}
          />
        </Routes>
      </MemoryRouter>,
    );

    const pill = screen.getByTestId("task-session-pill-agent-codex");
    expect(pill).toHaveTextContent("Codex 执行助手");
    fireEvent.click(pill);
    expect(await screen.findByTestId("loc-probe")).toHaveTextContent(
      "/sessions/agent-codex/th-7",
    );
  });

  it("dispatches a linked task to an auto-matched workspace session agent", async () => {
    const dispatchSpy = vi
      .spyOn(organizationMessagesApi, "dispatch")
      .mockResolvedValue(sampleTask);
    const onTaskUpdated = vi.fn();

    render(
      <MemoryRouter>
        <PublishedTaskMessagesBar
          items={[{ ...sampleTask, dispatched_agents: [] }]}
          loading={false}
          onRefresh={vi.fn()}
          onOpenDetail={vi.fn()}
          onTaskUpdated={onTaskUpdated}
        />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId("task-dispatch-btn-goal-42"));
    fireEvent.click(await screen.findByText(/自动选一个智能体|dispatchAuto/i));
    await waitFor(() =>
      expect(dispatchSpy).toHaveBeenCalledWith("goal-42", {
        agent_id: null,
        source_kind: "chat_thread",
        source_id: "thread-1",
      }),
    );
    expect(onTaskUpdated).toHaveBeenCalledWith(sampleTask);
  });

  it("offers a shortcut to create a workspace agent in Sessions when none exist", async () => {
    vi.spyOn(workspaceSessionsApi, "list").mockResolvedValue({
      workspaces: [],
      total_sessions: 0,
      running_sessions: 0,
    });

    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <Routes>
          <Route
            path="/chat"
            element={
              <PublishedTaskMessagesBar
                items={[{ ...sampleTask, dispatched_agents: [] }]}
                loading={false}
                onRefresh={vi.fn()}
                onOpenDetail={vi.fn()}
              />
            }
          />
          <Route path="/sessions" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId("task-dispatch-btn-goal-42"));
    fireEvent.click(await screen.findByText(/去会话页新建会话|goCreateAgent/i));
    expect(await screen.findByTestId("loc-probe")).toHaveTextContent(
      "/sessions?create=1",
    );
  });
});
