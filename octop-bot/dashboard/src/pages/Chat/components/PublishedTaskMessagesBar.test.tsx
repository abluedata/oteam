import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { desktopApi } from "../../../api/modules/remote/desktop";
import { PublishedTaskMessagesBar } from "./PublishedTaskMessagesBar";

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
    expect(screen.getByText(/docs\/guide.md/)).toBeVisible();
    expect(
      screen.getByRole("button", { name: "打开产品专家的独立会话" }),
    ).toBeVisible();
    expect(screen.queryByText("修改说明")).toBeNull();
    rerender(view(true));
    expect(screen.queryByText("合并有冲突")).toBeNull();
    expect(screen.queryByText(/docs\/guide.md/)).toBeNull();
    expect(screen.queryByText(/演练目录/)).toBeNull();
  });

  it("shows actual private agent assignments and sanitized failures on the task", () => {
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
    const view = (task: LinkedTaskMessage) => (
      <MemoryRouter>
        <PublishedTaskMessagesBar
          items={[task]}
          loading={false}
          onRefresh={vi.fn()}
          onOpenDetail={vi.fn()}
        />
      </MemoryRouter>
    );
    const { rerender } = render(view(item));
    expect(screen.getByText(/gemini-test/)).toBeInTheDocument();
    expect(screen.getByText(/检查风险/)).toBeInTheDocument();
    expect(screen.getByText(/额度/)).toBeVisible();
    rerender(view({ ...item, revoked: true }));
    expect(screen.queryByText(/检查风险/)).toBeNull();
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
    fireEvent.click(screen.getByText("查看详情"));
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
    expect(screen.getByText("查看详情")).toBeVisible();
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
