import { useRef } from "react";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { App, ConfigProvider } from "antd";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAntdMessage, unbindAntdMessage } from "@/utils/antdMessage";
import { emitSessionEvent, emitToolEvent } from "./chatStore";
import { organizationMessagesApi } from "../../../api/modules/organizationMessages";
import {
  workspacesApi,
  type StandaloneWorkspaceListResponse,
} from "../../../api/modules/workspaces";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { useChatPublishTask } from "./useChatPublishTask";
import { aiTeamApi } from "../../../api/modules/octopBot";
import { controlledGoalsApi } from "../../../api/modules/octopBot/controlledGoals";
import { tourStorageKey } from "../../OctopBot/aiTeamUtils";
import { useChatTeamBridge } from "./useChatTeamBridge";

let mockUser = {
  id: 1,
  role: "user",
  username: "xiaoli",
  display_name: "小李",
  permissions: ["chat", "octop_bot", "octop_bot_exp"],
};

vi.mock("../../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => mockUser,
}));

function BridgeHarness({
  hasMessages = true,
  onFocusComposer,
  onClearComposer,
}: {
  hasMessages?: boolean;
  onFocusComposer?: () => void;
  onClearComposer?: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const publishTask = useChatPublishTask({
    enabled: true,
    sourceKind: "chat_thread",
    sourceId: "th-chat-1",
    activeAgentId: "chief",
    personalAssistantId: "chief",
    onClearComposer,
  });
  const bridge = useChatTeamBridge({
    enabled: true,
    activeAgentId: "chief",
    activeAgentName: "主助手",
    activeThreadId: "th-chat-1",
    hasMessages,
    onFocusComposer,
    hostRef,
    onOpenTask: publishTask.openFromComposer,
    taskModalOpen: publishTask.modalOpen,
  });

  return (
    <div>
      <div data-testid="title-action">{bridge.titleBarAction}</div>
      <div data-testid="selection-banner">{bridge.selectionBanner}</div>
      <div ref={hostRef} style={{ position: "relative" }}>
        <div data-testid="err-slot">
          {bridge.renderMessageActions({
            id: "m-err",
            role: "assistant",
            content: "连接模型服务超时或网络异常",
            isError: true,
          })}
        </div>
        {hasMessages && (
          <>
            <div data-testid="msg-1">
              {bridge.renderMessageActions({
                id: "m-1",
                role: "user",
                content: "背景：商城需要接入企业微信回调通知",
                msgPk: 701,
              })}
            </div>
            <div data-testid="msg-2">
              {bridge.renderMessageActions({
                id: "m-2",
                role: "assistant",
                content: "结论：采用异步重试队列并记录幂等日志",
                msgPk: 702,
                isLatestAssistant: true,
              })}
            </div>
          </>
        )}
        {bridge.selectionFloatingBar}
      </div>
      {publishTask.headerButton}
      {publishTask.overlays}
      {bridge.tourDock}
    </div>
  );
}

function renderHarness(props?: {
  hasMessages?: boolean;
  onFocusComposer?: () => void;
  onClearComposer?: () => void;
}) {
  return render(
    <ConfigProvider>
      <MemoryRouter initialEntries={["/chat"]}>
        <Routes>
          <Route path="/chat" element={<BridgeHarness {...props} />} />
          <Route
            path="/octop-bot"
            element={<div data-testid="octop-bot-route">组织看板页</div>}
          />
          <Route
            path="/octop-bot/experiences"
            element={<div data-testid="octop-exp-route">团队要求页</div>}
          />
        </Routes>
      </MemoryRouter>
    </ConfigProvider>,
  );
}

describe("useChatTeamBridge", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    const { result } = renderHook(() => App.useApp(), { wrapper: App });
    bindAntdMessage(result.current.message);
    localStorage.clear();
    mockUser = {
      id: 1,
      role: "user",
      username: "xiaoli",
      display_name: "小李",
      permissions: ["chat", "octop_bot", "octop_bot_exp"],
    };
    vi.spyOn(aiTeamApi, "myTeams").mockResolvedValue([
      {
        team_id: "ug_1",
        name: "产品研发团队",
        description: "",
        member_count: 2,
      },
    ]);
    vi.spyOn(aiTeamApi, "requirements").mockResolvedValue([]);
    vi.spyOn(organizationMessagesApi, "list").mockResolvedValue({ items: [] });
    vi.spyOn(aiTeamApi, "overview").mockRejectedValue(
      new Error("offline fixture"),
    );
  });

  afterEach(unbindAntdMessage);

  it("refreshes only the originating chat on a natural handoff and its final reply", async () => {
    const coordinate = vi.spyOn(organizationMessagesApi, "coordinate");
    const publish = vi.spyOn(controlledGoalsApi, "create");
    const list = vi.mocked(organizationMessagesApi.list);
    const { result } = renderHook(
      () =>
        useChatPublishTask({
          enabled: true,
          sourceKind: "chat_thread",
          sourceId: "origin",
          activeAgentId: "chief",
          personalAssistantId: "chief",
        }),
      { wrapper: MemoryRouter },
    );
    await act(async () => {
      expect(
        result.current.tryCoordinate(
          "请找两位专家一起把关，分工你定，最后汇总。",
          false,
        ),
      ).toBeNull();
      expect(
        result.current.tryCoordinate("发布任务：安排上线", false),
      ).toBeNull();
    });
    expect(result.current.modalOpen).toBe(false);
    const event = {
      sessionId: "origin",
      kind: "toolDone" as const,
      toolName: "octop_bot_delegate",
      toolId: "a",
    };
    emitToolEvent({ ...event, sessionId: "other" });
    emitToolEvent({ ...event, toolName: "octop_bot_roster" });
    expect(list).toHaveBeenCalledTimes(1);
    const task = {
      source_kind: "chat_thread",
      source_id: "origin",
      group_id: "one",
      status: "running",
      personal_chat: true,
      execution_steps: [{ node: "draft-0", status: "running" }],
    } as LinkedTaskMessage;
    list.mockResolvedValueOnce({ items: [task] });
    await act(async () => emitToolEvent(event));
    expect(result.current.hasInlineTasks).toBe(true);
    const revision = result.current.taskResultsRevision;
    list.mockResolvedValueOnce({ items: [{ ...task, execution_steps: [] }] });
    await act(async () =>
      emitSessionEvent({ kind: "sessionsChanged", sessionId: "origin" }),
    );
    expect(result.current.taskResultsRevision).not.toBe(revision);
    expect(list).toHaveBeenCalledTimes(3);
    for (const toolName of [
      "octop_bot_tell_task",
      "MCP Tool octop_bot_reply_task",
      "mcp__octop-agents__octop_bot_tell_task",
    ]) {
      await act(async () => emitToolEvent({ ...event, toolName }));
    }
    expect(list).toHaveBeenCalledTimes(6);
    expect(coordinate).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("creates one thread for a first handoff and reuses it after a lost receipt", async () => {
    const createSession = vi.fn(() => ({
      resolvedId: Promise.resolve("first-thread"),
    }));
    const coordinate = vi
      .spyOn(organizationMessagesApi, "coordinate")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({
        source_kind: "chat_thread",
        source_id: "first-thread",
        group_id: "private-2",
      } as LinkedTaskMessage);
    const { result } = renderHook(
      () =>
        useChatPublishTask({
          enabled: true,
          sourceKind: "chat_thread",
          sourceId: null,
          activeAgentId: "chief",
          personalAssistantId: "chief",
          createSession,
        }),
      { wrapper: MemoryRouter },
    );
    await act(async () => {
      expect(result.current.tryCoordinate("普通消息", false)).toBeNull();
      await expect(result.current.tryCoordinate("派活：", false)).resolves.toBe(
        false,
      );
      await expect(
        result.current.tryCoordinate("派活：附件", true),
      ).resolves.toBe(false);
    });
    expect(createSession).not.toHaveBeenCalled();
    const send = () => result.current.tryCoordinate("派活：整理笔记", false);
    await act(async () => {
      const first = send();
      const duplicate = send();
      await expect(first).resolves.toBe(false);
      await expect(duplicate).resolves.toBe(false);
    });
    expect(coordinate).toHaveBeenCalledOnce();
    await act(async () => {
      await expect(send()).resolves.toBe(true);
    });
    expect(createSession).toHaveBeenCalledOnce();
    expect(coordinate).toHaveBeenCalledTimes(2);
    expect(coordinate.mock.calls[1][0]).toEqual(coordinate.mock.calls[0][0]);
    expect(coordinate.mock.calls[1][0].source_id).toBe("first-thread");
  });

  it("shows the preflight failure without acknowledging an assignment", async () => {
    vi.spyOn(organizationMessagesApi, "coordinate").mockRejectedValue(
      new Error(
        JSON.stringify({
          error: { details: { reason: "external_auth_required" } },
        }),
      ),
    );
    const { result } = renderHook(
      () =>
        useChatPublishTask({
          enabled: true,
          sourceKind: "chat_thread",
          sourceId: "th-chat-1",
          activeAgentId: "chief",
          personalAssistantId: "chief",
        }),
      { wrapper: MemoryRouter },
    );
    await act(async () => {
      await expect(
        result.current.tryCoordinate("派活：整理笔记", false),
      ).resolves.toBe(false);
    });
    expect(await screen.findByText(/外接账号需要重新登录/)).toBeVisible();
  });

  it.each(["default", "external", "workspace"])(
    "configures a private handoff with %s access",
    async (access) => {
      const external = access === "external";
      const workspace = access === "workspace";
      const list = vi.spyOn(workspacesApi, "list").mockResolvedValue({
        items: [
          { id: "ws", name: "已授权目录", delegated: true },
          { id: "other", name: "未授权目录", delegated: false },
        ],
      } as StandaloneWorkspaceListResponse);
      const create = vi.spyOn(controlledGoalsApi, "create");
      const coordinate = vi
        .spyOn(organizationMessagesApi, "coordinate")
        .mockResolvedValue({
          group_id: "private-1",
          source_kind: "chat_thread",
          source_id: "th-chat-1",
          status: "running",
          personal_chat: true,
          pending: [],
        } as LinkedTaskMessage);
      const onClearComposer = vi.fn();
      function Chat() {
        const task = useChatPublishTask({
          enabled: true,
          sourceKind: "chat_thread",
          sourceId: "th-chat-1",
          activeAgentId: "chief",
          personalAssistantId: "chief",
          onClearComposer,
        });
        return (
          <>
            <button onClick={() => task.tryCoordinate("派活", false)}>
              发送派活指令
            </button>
            {task.overlays}
          </>
        );
      }
      render(
        <MemoryRouter>
          <Chat />
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByText("发送派活指令"));
      const modal = within(await screen.findByRole("dialog"));
      await waitFor(() => expect(modal.getByText("给小o 派活")).toBeVisible());
      expect(modal.queryByRole("button", { name: /发布/ })).toBeNull();
      expect(coordinate).not.toHaveBeenCalled();
      const publish = modal.getByText("确认派活").closest("button");
      expect(publish).toBeDisabled();
      fireEvent.change(modal.getByRole("textbox"), {
        target: { value: "整理晨会记录" },
      });
      expect(
        modal.getByRole("checkbox", { name: "Antigravity" }),
      ).not.toBeChecked();
      expect(modal.getByRole("checkbox", { name: "Pi" })).not.toBeChecked();
      expect(list).not.toHaveBeenCalled();
      if (workspace) {
        const picker = modal.getByRole("combobox", { name: "已授权的工作区" });
        picker.focus();
        fireEvent.mouseDown(picker);
        fireEvent.click(await screen.findByText("已授权目录"));
        expect(picker).toHaveFocus();
        expect(screen.queryByText("未授权目录")).toBeNull();
        expect(modal.getByText("跟随全局执行引擎")).toBeVisible();
        expect(modal.queryByText("直连模型")).toBeNull();
        expect(modal.getByText("自动分工")).toBeVisible();
        expect(modal.getByText(/点名一位专家/)).toBeVisible();
        expect(modal.queryByText("多智能体协作")).toBeNull();
        expect(modal.queryByRole("combobox", { name: "执行方式" })).toBeNull();
        expect(modal.queryByRole("radio", { name: "独立执行" })).toBeNull();
      }
      if (external) {
        fireEvent.click(modal.getByRole("checkbox", { name: "Antigravity" }));
        fireEvent.click(modal.getByRole("checkbox", { name: "Codex" }));
        fireEvent.click(modal.getByRole("checkbox", { name: "Pi" }));
        fireEvent.click(modal.getByText("多智能体协作"));
        expect(publish).toBeDisabled();
        fireEvent.click(modal.getByRole("checkbox", { name: /允许本次任务/ }));
        expect(publish).toBeEnabled();
        fireEvent.change(modal.getByRole("textbox"), {
          target: { value: "整理晨会记录和行动项" },
        });
        expect(publish).toBeDisabled();
        fireEvent.click(modal.getByRole("checkbox", { name: /允许本次任务/ }));
      }
      fireEvent.click(modal.getByText("确认派活"));
      await waitFor(() => expect(onClearComposer).toHaveBeenCalledOnce());
      expect(coordinate).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          source_id: "th-chat-1",
          instruction: external ? "整理晨会记录和行动项" : "整理晨会记录",
          execution: {
            ...(workspace && { workspace_id: "ws" }),
            mode: "auto",
            collaboration: external ? "team" : "auto",
            allowed_runners: external ? ["antigravity", "codex", "pi"] : [],
          },
        }),
      );
      expect(create).not.toHaveBeenCalled();
      expect(aiTeamApi.overview).not.toHaveBeenCalled();
    },
  );

  it("hides all team UI and makes zero team API calls for chat-only users", () => {
    mockUser = {
      id: 2,
      role: "user",
      username: "personal",
      display_name: "个人用户",
      permissions: ["chat"],
    };
    const teamsSpy = vi.spyOn(aiTeamApi, "myTeams");
    renderHarness();

    expect(screen.getByTestId("title-action")).toBeEmptyDOMElement();
    expect(screen.getByTestId("msg-1")).toBeEmptyDOMElement();
    expect(screen.getByTestId("msg-2")).toBeEmptyDOMElement();
    expect(teamsSpy).not.toHaveBeenCalled();
  });

  it("refreshes the last stopping run until its exit is reported", async () => {
    const task = {
      link_id: 1,
      group_id: "controlled-task",
      source_kind: "chat_thread" as const,
      source_id: "th-chat-1",
      agent_id: null,
      title: "核对登录流程",
      workspace_id: "",
      project_id: "default",
      generation: 2,
      requirements_version: 1,
      decider_id: 1,
      revoked: true,
      can_stop: false,
      run_id: "run-1",
      pending: [],
      created_at: 0,
    };
    const list = vi
      .spyOn(organizationMessagesApi, "list")
      .mockResolvedValueOnce({ items: [{ ...task, status: "stopping" }] })
      .mockResolvedValueOnce({
        items: [{ ...task, status: "stop_unconfirmed" }],
      })
      .mockResolvedValue({ items: [{ ...task, status: "stopped" }] });
    vi.useFakeTimers();
    try {
      const { result, unmount } = renderHook(
        () =>
          useChatPublishTask({
            enabled: true,
            sourceKind: "chat_thread",
            sourceId: "th-chat-1",
          }),
        { wrapper: MemoryRouter },
      );
      await act(async () => {});
      expect(result.current.taskResultsRevision).toContain("stopping");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(result.current.taskResultsRevision).toContain("stop_unconfirmed");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(result.current.taskResultsRevision).toContain("stopped");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(list).toHaveBeenCalledTimes(3);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("suppresses actions on errors, promotes a rule, and merges multi-selected messages into NewTaskModal", async () => {
    const promoteSpy = vi
      .spyOn(aiTeamApi, "promoteMyAiRule")
      .mockResolvedValue({
        req_id: "M-701",
        project_id: "default",
        source_thread_id: "th-chat-1",
        source_msg_pk: 701,
        title: "背景：商城需要接入企业微信回调通知".slice(0, 18),
        statement: "背景：商城需要接入企业微信回调通知",
        status: "active",
        version: 1,
        confirmed_by: 1,
        confirmed_by_name: "小李",
      });

    renderHarness();

    // Error message never shows team capture trigger
    expect(screen.getByTestId("err-slot")).toBeEmptyDOMElement();
    expect(
      screen.queryAllByRole("button", { name: /交给团队做成任务/ }),
    ).toHaveLength(0);

    // Promote user message to team rule via subtle dropdown menu
    const triggerBtns = screen.getAllByRole("button", { name: "流转到团队" });
    expect(triggerBtns).toHaveLength(2);
    fireEvent.click(triggerBtns[0]);
    fireEvent.click(await screen.findByText("记为团队要求"));
    await waitFor(() =>
      expect(promoteSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          statement: "背景：商城需要接入企业微信回调通知",
          thread_id: "th-chat-1",
          msg_pk: 701,
        }),
      ),
    );
    expect(await screen.findByText("已记为团队要求")).toBeInTheDocument();

    // Enter multi-select via header toggle and merge 2 messages into a team task
    fireEvent.click(screen.getByRole("button", { name: /团队流转/ }));
    const checkButtons = screen.getAllByRole("button", {
      name: "勾选此条消息",
    });
    expect(checkButtons).toHaveLength(2);
    fireEvent.click(checkButtons[0]);
    fireEvent.click(checkButtons[1]);

    expect(await screen.findByText("已选 2 段内容")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /合并交给团队做任务/ }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("发布任务");
    expect(
      within(dialog).getByRole("switch", { name: "关键步骤需审批" }),
    ).toBeChecked();
    const goalTextarea = screen
      .getByTestId("new-task-composer-box")
      .querySelector("textarea") as HTMLTextAreaElement;
    expect(goalTextarea.value).toContain("商城需要接入企业微信回调通知");
    expect(goalTextarea.value).toContain("采用异步重试队列并记录幂等日志");
  });

  it("keeps edits to a prefilled project when the team response arrives late", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(aiTeamApi.myTeams).mockImplementationOnce(async () => {
      await pending;
      return [
        {
          team_id: "ug_1",
          name: "产品研发团队",
          description: "",
          member_count: 2,
        },
      ];
    });
    renderHarness();
    fireEvent.click(screen.getAllByRole("button", { name: "流转到团队" })[0]);
    fireEvent.click(await screen.findByText("交给团队做成任务"));
    const dialog = within(await screen.findByRole("dialog"));
    const input = dialog.getByPlaceholderText(/说说要做什么/);
    expect(input).toHaveValue("背景：商城需要接入企业微信回调通知");
    fireEvent.change(input, { target: { value: "修改后的需求" } });
    const workspace = dialog.getByRole("combobox", { name: "工作区" });
    expect(workspace).toHaveAttribute("maxlength", "120");
    fireEvent.change(workspace, { target: { value: "QA-team" } });
    await act(async () => release());
    await waitFor(() =>
      expect(aiTeamApi.overview).toHaveBeenCalledWith(undefined, "ug_1"),
    );
    expect(input).toHaveValue("修改后的需求");
    expect(workspace).toHaveValue("QA-team");
  });

  it.each(["composer", "selection"] as const)(
    "publishes through the same controlled flow and links back from %s",
    async (entry) => {
      const coordinate = vi.spyOn(organizationMessagesApi, "coordinate");
      const clearComposer = vi.fn();
      const create = vi.spyOn(controlledGoalsApi, "create").mockResolvedValue({
        target_id: "controlled-task",
      });
      const link = vi.spyOn(organizationMessagesApi, "link");
      const goal =
        entry === "composer"
          ? "核对登录流程"
          : "背景：商城需要接入企业微信回调通知";
      renderHarness({ onClearComposer: clearComposer });
      if (entry === "composer") {
        fireEvent.click(screen.getByRole("button", { name: "发布任务" }));
      } else {
        fireEvent.click(
          screen.getAllByRole("button", { name: "流转到团队" })[0],
        );
        fireEvent.click(await screen.findByText("交给团队做成任务"));
      }

      const dialog = within(await screen.findByRole("dialog"));
      expect(dialog.queryByText("确认派活")).toBeNull();
      expect(create).not.toHaveBeenCalled();
      expect(
        dialog.getByRole("switch", { name: "关键步骤需审批" }),
      ).toBeChecked();
      const input = dialog.getByPlaceholderText(/说说要做什么/);
      if (entry === "composer") {
        fireEvent.change(input, { target: { value: goal } });
      } else {
        expect(input).toHaveValue(goal);
      }
      fireEvent.click(dialog.getByRole("button", { name: "发布任务" }));
      expect(coordinate).not.toHaveBeenCalled();

      await waitFor(() =>
        expect(create).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            intent: expect.objectContaining({ goal }),
            chat_source: { source_id: "th-chat-1", agent_id: "chief" },
          }),
        ),
      );
      expect(link).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );
      expect(clearComposer).toHaveBeenCalledTimes(entry === "composer" ? 1 : 0);
    },
  );

  it("publishes an ordinary task with its chat origin in one request", async () => {
    const clear = vi.fn();
    const create = vi.spyOn(aiTeamApi, "createTask").mockResolvedValue({
      group: { group_id: "ordinary-1" },
    } as Awaited<ReturnType<typeof aiTeamApi.createTask>>);
    const link = vi.spyOn(organizationMessagesApi, "link");
    renderHarness({ onClearComposer: clear });
    fireEvent.click(screen.getByRole("button", { name: "发布任务" }));
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.click(dialog.getByRole("switch", { name: "关键步骤需审批" }));
    fireEvent.change(dialog.getByPlaceholderText(/说说要做什么/), {
      target: { value: "请起草撤回说明，说明已付款和未付款规则" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "发布任务" }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          chat_source: { source_id: "th-chat-1", agent_id: "chief" },
        }),
      ),
    );
    expect(link).not.toHaveBeenCalled();
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it.each([1, 2])(
    "retries the card read after %i service failures without creating a duplicate",
    async (failures) => {
      const list = vi.mocked(organizationMessagesApi.list);
      const task: LinkedTaskMessage = {
        link_id: 1,
        group_id: "task-saved",
        source_kind: "chat_thread",
        source_id: "th-chat-1",
        agent_id: "chief",
        title: "已创建的任务",
        workspace_id: "",
        project_id: "default",
        generation: 1,
        requirements_version: 1,
        decider_id: 1,
        revoked: false,
        can_stop: true,
        run_id: "run-saved",
        status: "running",
        pending: [],
        created_at: 0,
      };
      const create = vi
        .spyOn(controlledGoalsApi, "create")
        .mockImplementation(async () => {
          list.mockReset();
          for (let i = 0; i < failures; i++)
            list.mockRejectedValueOnce(new Error("503"));
          list.mockResolvedValue({ items: [task] });
          return { target_id: task.group_id };
        });
      renderHarness();
      fireEvent.click(screen.getByRole("button", { name: "发布任务" }));
      const dialog = within(await screen.findByRole("dialog"));
      fireEvent.change(dialog.getByPlaceholderText(/说说要做什么/), {
        target: { value: "核实是否可恢复" },
      });
      fireEvent.click(dialog.getByRole("button", { name: "发布任务" }));
      if (failures === 1) {
        expect(await screen.findByText(/已发布任务并同步到看板/)).toBeVisible();
        expect(screen.queryByText(/无需重复发布/)).toBeNull();
      } else {
        expect(await screen.findByText(/无需重复发布/)).toBeVisible();
        expect(screen.queryByText(/已发布任务并同步到看板/)).toBeNull();
      }
      expect(list).toHaveBeenCalledTimes(2);
      expect(create).toHaveBeenCalledOnce();
    },
  );

  it("keeps the 5-step guided tour alive inside Chat, guides empty vs populated threads, and navigates to Step 2", async () => {
    localStorage.setItem(
      tourStorageKey(1),
      JSON.stringify({
        active: true,
        minimized: false,
        stepIdx: 0,
        completed: [],
      }),
    );

    // 1. Empty chat thread prompts user to chat first and focuses composer
    const onFocusSpy = vi.fn();
    const emptyView = renderHarness({
      hasMessages: false,
      onFocusComposer: onFocusSpy,
    });
    const emptyDock = await screen.findByRole("region", {
      name: "团队任务全程引导",
    });
    expect(within(emptyDock).getByText(/先聊出一条结论/)).toBeInTheDocument();
    fireEvent.click(
      within(emptyDock).getByRole("button", { name: "去输入对话" }),
    );
    expect(onFocusSpy).toHaveBeenCalledTimes(1);
    emptyView.unmount();

    // 2. Populated thread spotlights promote button, updates badge on rule promotion, and advances to /octop-bot
    vi.spyOn(aiTeamApi, "promoteMyAiRule").mockResolvedValue({
      req_id: "M-702",
      project_id: "default",
      source_thread_id: "th-chat-1",
      source_msg_pk: 702,
      title: "结论：采用异步重试队列",
      statement: "结论：采用异步重试队列并记录幂等日志",
      status: "active",
      version: 1,
      confirmed_by: 1,
      confirmed_by_name: "小李",
    });

    renderHarness({ hasMessages: true });
    const dock = await screen.findByRole("region", {
      name: "团队任务全程引导",
    });
    expect(
      within(dock).getByRole("button", { name: "找到流转按钮" }),
    ).toBeInTheDocument();

    const triggerBtns = screen.getAllByRole("button", { name: "流转到团队" });
    fireEvent.click(triggerBtns[1]);
    fireEvent.click(await screen.findByText("记为团队要求"));
    expect(await within(dock).findByText("已完成")).toBeInTheDocument();

    fireEvent.click(within(dock).getByRole("button", { name: "下一步" }));
    expect(await screen.findByTestId("octop-bot-route")).toBeInTheDocument();
    const saved = JSON.parse(localStorage.getItem(tourStorageKey(1)) || "{}");
    expect(saved.active).toBe(true);
    expect(saved.stepIdx).toBe(1);
    expect(saved.completed).toContain("define_rule");
  });
});
