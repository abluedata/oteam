import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { ChatToolDockProvider } from "../ChatToolDockContext";
import { desktopApi } from "../../../api/modules/remote/desktop";
import type { AiTeamOverview } from "../../../api/modules/octopBot/aiTeamTypes";
import {
  controlledGoalsApi,
  goalInboxApi,
  type ControlledGoal,
} from "../../../api/modules/octopBot/controlledGoals";
import {
  PublishedTaskMessagesBar,
  PublishedTaskDetailDrawer,
} from "./PublishedTaskMessagesBar";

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
  can_stop: true,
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

  it("explains blocked project delivery in its source chat without quoting the rejected text", () => {
    const view = (revoked = false) => (
      <MemoryRouter>
        <PublishedTaskMessagesBar
          items={[
            {
              ...sampleTask,
              status: "failed",
              revoked,
              failure_reason: "review_unresolved",
              pending: [],
              can_stop: false,
            },
          ]}
          loading={false}
          onRefresh={vi.fn()}
          onOpenDetail={vi.fn()}
        />
      </MemoryRouter>
    );
    const { rerender } = render(view());
    expect(screen.getByText(/独立复核未通过，已阻止交付/)).toBeVisible();
    rerender(view(true));
    expect(screen.queryByText(/独立复核未通过/)).toBeNull();
  });

  it("keeps conflicts visible above folded results and hides them on task revocation", () => {
    const view = (revoked: boolean) => (
      <MemoryRouter>
        <PublishedTaskMessagesBar
          items={[
            {
              ...sampleTask,
              personal_chat: true,
              status: "completed",
              revoked,
              can_stop: false,
              pending: [],
              workspace_name: "演练目录",
              workspace_conflicts: ["docs/guide.md"],
              delivery_status: "appended",
              result_excerpt: "已完成汇总",
              execution_steps: [
                {
                  node: "draft-0",
                  agent: "pm",
                  expert_name: "产品专家",
                  runner: "direct",
                  session_id: "thr_1",
                  status: "completed",
                  assignment: "修改说明",
                },
              ],
            },
          ]}
          loading={false}
          onRefresh={vi.fn()}
          onOpenDetail={vi.fn()}
        />
      </MemoryRouter>
    );
    const { rerender } = render(view(false));
    expect(screen.getByText("合并有冲突")).toBeVisible();
    expect(screen.getByText("privateHandoff.appended")).toBeVisible();
    expect(screen.getByText(/docs\/guide.md/)).toBeVisible();
    expect(
      screen.getByRole("button", { name: "打开产品专家的独立会话" }),
    ).toBeVisible();
    expect(screen.queryByText("修改说明")).toBeNull();
    rerender(view(true));
    expect(screen.queryByText("合并有冲突")).toBeNull();
    expect(screen.queryByText("privateHandoff.appended")).toBeNull();
    expect(screen.queryByText(/docs\/guide.md/)).toBeNull();
    expect(screen.queryByText(/演练目录/)).toBeNull();
  });

  it("shows actual private agent assignments and sanitized failures on the task", async () => {
    const item: LinkedTaskMessage = {
      ...sampleTask,
      personal_chat: true,
      status: "failed",
      pending: [],
      execution_steps: [
        {
          node: "decompose",
          agent: "ai-planner",
          runner: "antigravity",
          model: "gemini-test",
          status: "completed",
        },
        {
          node: "draft-1",
          agent: "ai-checker",
          runner: "codex",
          model: "review-model",
          status: "failed",
          error: "external_quota_limited",
          assignment: "检查风险",
        },
      ],
    };
    const open = vi.fn();
    const view = (task: LinkedTaskMessage) => (
      <MemoryRouter>
        <PublishedTaskMessagesBar
          items={[task]}
          loading={false}
          onRefresh={vi.fn()}
          onOpenDetail={open}
        />
      </MemoryRouter>
    );
    const { rerender } = render(view(item));
    expect(screen.queryByText(/gemini-test/)).toBeNull();
    expect(screen.queryByText(/检查风险/)).toBeNull();
    fireEvent.click(screen.getByText(item.title));
    expect(open).toHaveBeenCalledWith(item.group_id);
    fireEvent.click(screen.getByRole("button", { name: /独立核查/ }));
    expect(open).toHaveBeenLastCalledWith(item.group_id, "draft-1");
    expect(open).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/额度/)).toBeVisible();
    rerender(view({ ...item, revoked: true }));
    expect(screen.queryByText(/额度|检查风险/)).toBeNull();

    const overview = {
      tasks: [],
      users: [],
      available_roles: [],
      current_user: { id: 1 },
    } as unknown as AiTeamOverview;
    const goal = {
      group_id: item.group_id,
      owner_id: 1,
      plan: {
        personal_chat: true,
        strategy: "partition",
        visibility: "private",
        intent: {
          goal: "检查".repeat(70),
          mode: "auto",
          source_ids: [],
          action_budget: 16,
        },
        nodes: [],
      },
    } as unknown as ControlledGoal;
    vi.spyOn(controlledGoalsApi, "read").mockResolvedValue(goal);
    const list = vi
      .spyOn(goalInboxApi, "list")
      .mockResolvedValue({ items: [] });
    const live = {
      ...item,
      result_excerpt: "交付".repeat(300),
      guidance: "保留状态",
      execution_steps: [
        item.execution_steps![0],
        { ...item.execution_steps![1], after: [1], effort: "high" },
        {
          ...item.execution_steps![0],
          node: "code-review",
          feedback: "service.py:1 状态错误",
          model: "review-model",
        },
      ],
    };
    const drawer = (task: LinkedTaskMessage) => (
      <MemoryRouter>
        <PublishedTaskDetailDrawer
          groupId={task.group_id}
          task={task}
          overview={overview}
          focusStepId="draft-1"
          loading={false}
          onClose={vi.fn()}
        />
      </MemoryRouter>
    );
    rerender(drawer(live));
    expect(await screen.findByText("gemini-test")).toBeVisible();
    expect(screen.getByText("检查风险").closest("li")).toHaveAttribute(
      "data-focused",
      "true",
    );
    expect(screen.getByText("high")).toBeVisible();
    expect(screen.getByText("依赖子任务 1")).toBeVisible();
    expect(screen.getByText(/service.py:1/)).toBeVisible();
    expect(screen.queryByText(live.result_excerpt)).toBeNull();
    fireEvent.click(screen.getByText("交付结果"));
    expect(screen.getByText(live.result_excerpt)).toBeVisible();
    fireEvent.click(screen.getByTitle("展开详情"));
    expect(screen.getByText(live.result_excerpt)).toBeVisible();
    fireEvent.click(screen.getByTitle("恢复并排"));
    fireEvent.click(screen.getAllByText("执行进度")[0]);
    expect(screen.getByText(/保留状态/)).toBeVisible();
    expect(screen.getByRole("button", { name: "收起" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    fireEvent.click(screen.getByText("展开完整目标"));
    expect(screen.queryByText("展开完整目标")).toBeNull();
    expect(list).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("更多信息与记录"));
    await waitFor(() => expect(list).toHaveBeenCalledOnce());
    rerender(drawer({ ...live, revoked: true }));
    expect(
      screen.queryByText(/检查风险|gemini-test|service.py:1|保留状态/),
    ).toBeNull();
    expect(screen.queryByText(live.result_excerpt)).toBeNull();
    expect(await screen.findByText("goalInbox.empty")).toBeVisible();
  });

  it("only opens the team inbox automatically for actionable tickets", async () => {
    const overview = {
      tasks: [],
      users: [],
      available_roles: [],
      current_user: { id: 1 },
    } as unknown as AiTeamOverview;
    const goal = {
      group_id: sampleTask.group_id,
      owner_id: 1,
      plan: {
        decider: 2,
        visibility: "task",
        intent: {
          goal: "方案验收",
          mode: "fixed",
          source_ids: [],
          action_budget: 16,
        },
        nodes: [
          {
            node_id: "prototype",
            action: "prototype",
            kind: "Human",
            children: [],
          },
        ],
      },
    } as unknown as ControlledGoal;
    vi.spyOn(controlledGoalsApi, "read").mockResolvedValue(goal);
    const list = vi
      .spyOn(goalInboxApi, "list")
      .mockResolvedValue({ items: [] });
    const drawer = (can_act: boolean) => (
      <MemoryRouter>
        <PublishedTaskDetailDrawer
          groupId={sampleTask.group_id}
          task={{
            ...sampleTask,
            pending: [{ ...sampleTask.pending[0], can_act }],
          }}
          overview={overview}
          focusStepId="prototype"
          loading={false}
          onClose={vi.fn()}
        />
      </MemoryRouter>
    );
    const { rerender } = render(drawer(false));
    expect(
      (await screen.findByText("prototype")).closest("li"),
    ).toHaveAttribute("data-focused", "true");
    expect(list).not.toHaveBeenCalled();
    rerender(drawer(true));
    await waitFor(() =>
      expect(list).toHaveBeenCalledExactlyOnceWith(sampleTask.group_id),
    );
    expect(
      screen.getByText("goalInbox.title").closest("details"),
    ).toHaveAttribute("open");
  });

  it("sends typed guidance only to the selected active task, preserving IME input", async () => {
    const command = vi.spyOn(desktopApi, "command").mockResolvedValue({
      target_type: "team_task",
      target_id: "goal-42",
      run_id: "run-99",
      generation: 2,
      requirements_version: 2,
      status: "running",
      command_id: "guide",
      kind: "append",
      received_at: 1765580010,
    });
    const refresh = vi.fn();
    const active = {
      ...sampleTask,
      personal_chat: true,
      can_guide: true,
      status: "running",
      pending: [],
    };
    const ui = () => (
      <MemoryRouter>
        <PublishedTaskMessagesBar
          items={[
            { ...active, link_id: 2, group_id: "other", run_id: "other-run" },
            active,
          ]}
          loading={false}
          onRefresh={refresh}
          onOpenDetail={vi.fn()}
        />
      </MemoryRouter>
    );
    const { rerender } = render(ui());
    const input = screen.getAllByRole("textbox", { name: /引导任务方向/ })[1];
    fireEvent.change(input, { target: { value: "  只列今天的事项  " } });
    rerender(ui());
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229, isComposing: true });
    expect(command).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(command).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        text: "只列今天的事项",
        kind: "append",
        target_type: "team_task",
        target_id: "goal-42",
        run_id: "run-99",
        generation: 2,
        requirements_version: 1,
      }),
    );
    expect(input).toHaveValue("");
  });

  it("shows completed personal work without review and opens its own space", () => {
    function Path() {
      const { pathname, search } = useLocation();
      return <output>{pathname + search}</output>;
    }
    render(
      <MemoryRouter>
        <Path />
        <PublishedTaskMessagesBar
          items={[
            {
              ...sampleTask,
              personal_chat: true,
              project_id: "xiao-o",
              status: "completed",
              pending: [],
              can_stop: false,
              guidance: "只列今天的事项",
              result_excerpt: "整理周报",
            },
          ]}
          loading={false}
          onRefresh={vi.fn()}
          onOpenDetail={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText("整理周报")).toBeVisible();
    expect(screen.getByText(/只列今天的事项/)).toBeVisible();
    expect(screen.queryByText(/验收|驳回|审批/)).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByText("去看板"));
    expect(
      screen.getByText("/octop-bot?space=xiao-o&task=goal-42"),
    ).toBeVisible();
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
    const controls = screen.getByRole("button", { name: "查看进度" });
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
    expect(onOpenDetail).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: /openDetail|查看进度/i }),
    );
    expect(onOpenDetail).toHaveBeenCalledWith("goal-42");
  });

  it("keeps the board and detail actions without starting another chat turn", () => {
    const onOpenDetail = vi.fn();
    render(
      <MemoryRouter>
        <PublishedTaskMessagesBar
          items={[sampleTask]}
          loading={false}
          onRefresh={vi.fn()}
          onOpenDetail={onOpenDetail}
        />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("task-dispatch-btn-goal-42")).toBeNull();
    expect(screen.queryByText("查看会话")).toBeNull();
    expect(screen.getByText("去看板")).toBeVisible();
    expect(screen.getByText("叫停")).toBeVisible();
    fireEvent.click(screen.getByText("查看进度"));
    expect(onOpenDetail).toHaveBeenCalledWith("goal-42");
  });

  it("only offers commands authorized for this specific run", () => {
    const card = (task: LinkedTaskMessage) => (
      <MemoryRouter>
        <PublishedTaskMessagesBar
          items={[task]}
          loading={false}
          onRefresh={vi.fn()}
          onOpenDetail={vi.fn()}
        />
      </MemoryRouter>
    );
    const { rerender } = render(card({ ...sampleTask, can_stop: false }));
    expect(screen.queryByText("叫停")).toBeNull();
    expect(screen.getByText("待你审批")).toBeVisible();

    rerender(card({ ...sampleTask, run_id: "" }));
    expect(screen.queryByText("叫停")).toBeNull();
    expect(screen.queryByText("待你审批")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /确认原型|批\s*准/ }),
    ).toBeNull();
    expect(screen.getByText("查看进度")).toBeVisible();
  });

  it.each(["stopping", "stop_unconfirmed", "stopped"])(
    "keeps the run state %s visible after revocation",
    (status) => {
      render(
        <MemoryRouter>
          <PublishedTaskMessagesBar
            items={[
              {
                ...sampleTask,
                status,
                revoked: true,
                result_excerpt: "旧结果",
              },
            ]}
            loading={false}
            onRefresh={vi.fn()}
            onOpenDetail={vi.fn()}
          />
        </MemoryRouter>,
      );
      expect(screen.getByText("任务授权已撤销")).toBeVisible();
      expect(screen.getByText(`remote.status.${status}`)).toBeVisible();
      expect(screen.queryByText("叫停")).toBeNull();
      expect(screen.queryByText("待你审批")).toBeNull();
      expect(screen.queryByText("旧结果")).toBeNull();
      expect(screen.queryByText("确认登录回调改造方案原型")).toBeNull();
    },
  );

  it("sends stop for the selected run, preserving the version shown on the card", async () => {
    const command = vi.spyOn(desktopApi, "command").mockResolvedValue({
      target_type: "team_task",
      target_id: "goal-42",
      run_id: "run-99",
      generation: 3,
      requirements_version: 1,
      status: "stopping",
      command_id: "cmd-1",
      kind: "stop",
      received_at: 1765580010,
    });
    const refresh = vi.fn();
    render(
      <MemoryRouter>
        <PublishedTaskMessagesBar
          items={[
            {
              ...sampleTask,
              link_id: 2,
              group_id: "other",
              run_id: "other-run",
              pending: [],
            },
            sampleTask,
          ]}
          loading={false}
          onRefresh={refresh}
          onOpenDetail={vi.fn()}
        />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getAllByText("叫停")[1]);
    fireEvent.click(await screen.findByText("确认叫停"));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(command).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        kind: "stop",
        target_id: sampleTask.group_id,
        run_id: sampleTask.run_id,
        generation: sampleTask.generation,
        requirements_version: sampleTask.requirements_version,
      }),
    );
  });
});

it("separates execution, selected role and a failed origin receipt", () => {
  const task: LinkedTaskMessage = {
    ...sampleTask,
    personal_chat: true,
    status: "completed",
    pending: [],
    delivery_status: "append_failed",
    delivery_error: "append_failed",
    selection_reason: "capability_match",
    selected_experts: ["推荐助手"],
    execution_steps: [
      {
        node: "draft-0",
        agent: "pm",
        expert_name: "产品研发助手",
        executor_ack: "responded",
        status: "completed",
      },
    ],
  };
  render(
    <MemoryRouter>
      <PublishedTaskMessagesBar
        items={[task]}
        loading={false}
        onRefresh={vi.fn()}
        onOpenDetail={vi.fn()}
      />
    </MemoryRouter>,
  );
  expect(screen.getByText("privateHandoff.append_failed")).toBeVisible();
  expect(
    screen.getByText(/执行人 产品研发助手.*privateHandoff.capability_match/),
  ).toBeVisible();
  expect(screen.queryByText(/推荐助手/)).toBeNull();
});

it("opens the delivery immediately, renders GFM, and restores before closing on Escape", () => {
  const close = vi.fn(),
    open = vi.fn();
  const task = {
    ...sampleTask,
    result_excerpt: "**报告**\n\n|项目|\n|---|\n|完成|",
  };
  const { rerender } = render(
    <MemoryRouter>
      <PublishedTaskMessagesBar
        items={[task]}
        onRefresh={vi.fn()}
        loading={false}
        onOpenDetail={open}
      />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByLabelText("交付结果"));
  expect(open).toHaveBeenCalledWith(task.group_id, undefined, true);
  rerender(
    <MemoryRouter>
      <PublishedTaskDetailDrawer
        groupId={task.group_id}
        task={task}
        showResult
        overview={null}
        loading
        onClose={close}
      />
    </MemoryRouter>,
  );
  expect(screen.getByText("报告").tagName).toBe("STRONG");
  expect(screen.getByRole("cell", { name: "完成" })).toBeVisible();
  fireEvent.click(screen.getByTitle("展开详情"));
  const pane = screen.getByRole("complementary");
  fireEvent.keyDown(pane, { key: "Escape" });
  expect(pane).toHaveAttribute("data-expanded", "false");
  expect(close).not.toHaveBeenCalled();
  fireEvent.keyDown(pane, { key: "Escape" });
  expect(close).toHaveBeenCalledOnce();
});

it("opens the same expert tab from a task card and its progress panel", async () => {
  const openExpertTab = vi.fn(),
    close = vi.fn();
  const task: LinkedTaskMessage = {
    ...sampleTask,
    status: "completed",
    pending: [],
    personal_chat: true,
    execution_steps: [
      {
        node: "draft-0",
        agent: "pm",
        session_id: "thr_pm",
        expert_name: "产品专家",
        status: "completed",
      },
    ],
  };
  vi.spyOn(controlledGoalsApi, "read").mockResolvedValue({
    group_id: task.group_id,
    owner_id: 1,
    plan: {
      personal_chat: true,
      strategy: "single",
      visibility: "private",
      intent: {
        goal: task.title,
        mode: "auto",
        source_ids: [],
        action_budget: 16,
      },
      nodes: [],
    },
  } as unknown as ControlledGoal);
  const overview = {
    tasks: [],
    users: [],
    available_roles: [],
    current_user: { id: 1 },
  } as unknown as AiTeamOverview;
  render(
    <MemoryRouter>
      <ChatToolDockProvider
        dockOpen={false}
        openTabs={[]}
        activeTabId={null}
        openExpertTab={openExpertTab}
        expertTasks={[task]}
        openToolUiPanel={vi.fn()}
        closeToolUiPanel={vi.fn()}
        focusToolUiPanel={vi.fn()}
      >
        <PublishedTaskMessagesBar
          items={[task]}
          loading={false}
          onRefresh={vi.fn()}
          onOpenDetail={vi.fn()}
          onOpenThread={close}
        />
        <PublishedTaskDetailDrawer
          groupId={task.group_id}
          task={task}
          overview={overview}
          loading={false}
          onClose={close}
        />
      </ChatToolDockProvider>
    </MemoryRouter>,
  );
  await waitFor(() =>
    expect(
      screen.getAllByRole("button", { name: "打开产品专家的独立会话" }),
    ).toHaveLength(2),
  );
  for (const button of screen.getAllByRole("button", {
    name: "打开产品专家的独立会话",
  }))
    fireEvent.click(button);
  const target = {
    agentId: "pm",
    linkId: task.link_id,
    node: "draft-0",
    sessionId: "thr_pm",
    name: "产品专家",
  };
  expect(openExpertTab.mock.calls).toEqual([[target], [target]]);
  expect(close).toHaveBeenCalledTimes(2);
});

it("displays archived progress and delivery without querying a disabled live goal", () => {
  const read = vi.spyOn(controlledGoalsApi, "read").mockClear();
  const task = {
    ...sampleTask,
    personal_chat: true,
    status: "completed",
    pending: [],
    archived_at: 42,
    can_stop: false,
    request_text: "归档前的请求",
    result_excerpt: "留存的交付",
  };
  render(
    <MemoryRouter>
      <PublishedTaskDetailDrawer
        groupId={task.group_id}
        task={task}
        overview={null}
        loading={false}
        onClose={vi.fn()}
      />
    </MemoryRouter>,
  );
  expect(screen.getByText("归档前的请求")).toBeVisible();
  expect(screen.getByText(/已归档/)).toBeVisible();
  fireEvent.click(screen.getByText("交付结果"));
  expect(screen.getByText("留存的交付")).toBeVisible();
  expect(read).not.toHaveBeenCalled();
  read.mockRestore();
});
