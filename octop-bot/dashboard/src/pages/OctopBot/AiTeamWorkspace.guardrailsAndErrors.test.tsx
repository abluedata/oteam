import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { aiTeamApi } from "../../api/modules/octopBot";
import {
  buildOverview,
  buildTaskSummary,
  getMockAuthUser,
  renderWorkspace,
  resetAiTeamWorkspaceTestEnv,
  setMockAuthUser,
} from "./workspace/__tests__/aiTeamWorkspaceTestFixtures";

vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => getMockAuthUser(),
}));

vi.mock("../../context/AgentContext", () => ({
  useAgent: () => ({ agents: [], refresh: vi.fn() }),
}));

vi.mock("../../hooks/useIsMobile", () => ({
  useIsMobile: () => false,
}));

vi.mock("../../utils/desktopBridge", () => ({
  isDesktopShell: () => false,
  getDesktopBridge: () => null,
}));

describe("AiTeamWorkspace execution guardrails, role-gated LLM errors & model settings", () => {
  beforeEach(() => {
    resetAiTeamWorkspaceTestEnv();
  });

  it("enforces all 3 post-approval AI execution interception layers and explicit error retry", async () => {
    // 1. Collaborator gate blocks premature self-approval when 小张 is still pending
    const unconfirmedOv = buildOverview();
    const ovSpy = vi
      .spyOn(aiTeamApi, "overview")
      .mockResolvedValue(unconfirmedOv);
    const approveSpy = vi
      .spyOn(aiTeamApi, "approveDeliverable")
      .mockResolvedValue({
        group_id: "g1",
        version: 2,
        pipeline_stage: "exec_countdown",
      });
    const cancelExecSpy = vi
      .spyOn(aiTeamApi, "cancelExecution")
      .mockResolvedValue({ group_id: "g1", pipeline_stage: "awaiting_human" });
    const stopExecSpy = vi
      .spyOn(aiTeamApi, "stopExecution")
      .mockResolvedValue({ group_id: "g1", pipeline_stage: "exec_stopped" });
    const rollbackExecSpy = vi
      .spyOn(aiTeamApi, "rollbackExecution")
      .mockResolvedValue({
        group_id: "g1",
        pipeline_stage: "awaiting_human",
        reverted_count: 1,
        irreversible_count: 0,
      });
    const retrySpy = vi
      .spyOn(aiTeamApi, "retryTask")
      .mockResolvedValue({ ...unconfirmedOv, async_running: true });

    const { unmount } = renderWorkspace({ urlGroupId: "g1" });
    const gatedBtn = await screen.findByRole("button", {
      name: /等 小张 确认后完成/,
    });
    expect(gatedBtn).toBeDisabled();
    unmount();

    // 2. Layer 1: All collaborators confirmed -> opens ApproveExecutionModal -> high-risk checkbox required
    const readyTask = buildTaskSummary({
      collaborators: [
        {
          user_id: 2,
          user_name: "小张",
          role_title: "后端负责人",
          initial: "张",
          focus: "接口防重",
          status: "confirmed",
          last_comment: "",
        },
      ],
    });
    ovSpy.mockResolvedValue(
      buildOverview({ tasks: [readyTask], group: readyTask }),
    );
    const view1 = renderWorkspace({ urlGroupId: "g1" });
    const readyApproveBtn = await screen.findByRole("button", {
      name: /验收并保存交付物/,
    });
    expect(readyApproveBtn).toBeEnabled();
    fireEvent.click(readyApproveBtn);

    expect(await screen.findByText("确认验收交付物")).toBeInTheDocument();
    expect(screen.getByText("高风险 · 不可自动撤回")).toBeInTheDocument();
    const confirmStartBtn = screen.getByRole("button", {
      name: "确认并开始（8 秒内可撤回）",
    });
    expect(confirmStartBtn).toBeDisabled();

    fireEvent.click(
      screen.getByLabelText(
        "我已核对高风险内容，知悉本次只保存验收结果，不执行外部操作",
      ),
    );
    expect(confirmStartBtn).toBeEnabled();
    fireEvent.click(confirmStartBtn);
    await waitFor(() => expect(approveSpy).toHaveBeenCalledWith("g1", 2, true));
    view1.unmount();

    // 3. Layer 2: 8-second undo countdown ("撤销审批")
    const countdownTask = buildTaskSummary({
      pipeline_stage: "exec_countdown",
      collaborators: [],
      execution: {
        approved_by_user_id: 1,
        approved_by_name: "小李",
        countdown_seconds: 8,
        countdown_until: 0,
        countdown_left: 7,
        current_step_idx: 0,
        run_token: 1,
        rolled_back: false,
        has_high_risk: false,
        steps: [
          {
            id: "s1",
            label: "归档方案",
            risk: "low",
            reversible: true,
            status: "pending",
            risk_note: "可撤回",
          },
        ],
      },
    });
    ovSpy.mockResolvedValue(
      buildOverview({ tasks: [countdownTask], group: countdownTask }),
    );
    const view2 = renderWorkspace({ urlGroupId: "g1" });
    expect(
      await screen.findByText(/秒后核对并保存验收结果/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "撤销审批" })[0]);
    await waitFor(() => expect(cancelExecSpy).toHaveBeenCalledWith("g1"));
    view2.unmount();

    // 4. Layer 3a: Live step execution -> Emergency Stop ("紧急停止")
    const runningExecTask = buildTaskSummary({
      pipeline_stage: "executing_actions",
      collaborators: [],
      execution: {
        approved_by_user_id: 1,
        approved_by_name: "小李",
        countdown_seconds: 8,
        countdown_until: 0,
        countdown_left: 0,
        current_step_idx: 1,
        run_token: 1,
        rolled_back: false,
        has_high_risk: false,
        steps: [
          {
            id: "s1",
            label: "归档方案",
            risk: "low",
            reversible: true,
            status: "done",
            risk_note: "可撤回",
          },
          {
            id: "s2",
            label: "创建研发任务单",
            risk: "medium",
            reversible: true,
            status: "running",
            risk_note: "可撤回",
          },
        ],
      },
    });
    ovSpy.mockResolvedValue(
      buildOverview({ tasks: [runningExecTask], group: runningExecTask }),
    );
    const view3 = renderWorkspace({ urlGroupId: "g1" });
    expect(
      await screen.findByText(/正在执行「创建研发任务单」/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "紧急停止" })[0]);
    await waitFor(() => expect(stopExecSpy).toHaveBeenCalledWith("g1"));
    view3.unmount();

    // 5. Layer 3b: Stopped -> Rollback ("撤回已做操作并退回修改")
    const stoppedExecTask = buildTaskSummary({
      pipeline_stage: "exec_stopped",
      collaborators: [],
      execution: {
        approved_by_user_id: 1,
        approved_by_name: "小李",
        stopped_by_user_id: 2,
        stopped_by_name: "小张",
        countdown_seconds: 8,
        countdown_until: 0,
        countdown_left: 0,
        current_step_idx: 1,
        run_token: 1,
        rolled_back: false,
        has_high_risk: false,
        steps: [
          {
            id: "s1",
            label: "归档方案",
            risk: "low",
            reversible: true,
            status: "done",
            risk_note: "可撤回",
          },
          {
            id: "s2",
            label: "创建研发任务单",
            risk: "medium",
            reversible: true,
            status: "cancelled",
            risk_note: "已拦截",
          },
        ],
      },
    });
    ovSpy.mockResolvedValue(
      buildOverview({ tasks: [stoppedExecTask], group: stoppedExecTask }),
    );
    const view4 = renderWorkspace({ urlGroupId: "g1" });
    expect(await screen.findByText(/已由 小张 紧急停止/)).toBeInTheDocument();
    fireEvent.click(
      screen.getAllByRole("button", { name: "撤回已做操作并退回修改" })[0],
    );
    await waitFor(() => expect(rollbackExecSpy).toHaveBeenCalledWith("g1"));
    view4.unmount();

    // 6. Explicit real LLM error stage -> Retry ("重试")
    const errorTask = buildTaskSummary({
      pipeline_stage: "error",
      error_message: "尚未连接可用模型，请先连接模型后再试",
      current_version: 0,
    });
    ovSpy.mockResolvedValue(
      buildOverview({
        tasks: [errorTask],
        group: errorTask,
        deliverable_versions: [],
      }),
    );
    renderWorkspace({ urlGroupId: "g1" });
    expect(
      await screen.findByText(/AI 没能完成：尚未连接可用模型/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /重试/ }));
    await waitFor(() => expect(retrySpy).toHaveBeenCalledWith("g1"));
  });

  it("enforces role-gated LLM error recovery, live collaborator sync on board & detail, URL task targeting, and full table diff rendering", async () => {
    // 1. Regular member (non-admin) sees guidance + Retry on error task, NO model edit button
    setMockAuthUser({
      id: 1,
      role: "user",
      username: "xuning",
      display_name: "许宁",
      permissions: ["experts", "tasks"],
    });
    const errorTask = buildTaskSummary({
      group_id: "g_err_user",
      name: "知识库迁移验收清单",
      pipeline_stage: "error",
      error_message: "尚未配置可用大模型",
      current_version: 0,
    });
    const retrySpy = vi.spyOn(aiTeamApi, "retryTask").mockResolvedValue({
      ...buildOverview({
        tasks: [errorTask],
        group: errorTask,
        deliverable_versions: [],
      }),
      async_running: true,
    });
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({
        tasks: [errorTask],
        group: errorTask,
        deliverable_versions: [],
      }),
    );

    const errView = renderWorkspace({ urlGroupId: "g_err_user" });
    expect(
      await screen.findByText("请联系管理员检查模型配置，完成后点「重试」"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "检查模型配置" })).toBeNull();
    expect(screen.queryByRole("button", { name: /连接模型/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(retrySpy).toHaveBeenCalledWith("g_err_user"));
    errView.unmount();

    // 2. Detail SSE stays subscribed in awaiting_human, updates on collaborators_updated, and preserves draft & selected historical version
    const v1Md = [
      "| 核对项 | 验收标准 |",
      "| --- | --- |",
      "| 附件 | 校验附件可下载 |",
      "| 链接 | 站内链接无 404 |",
      "| 权限 | 继承原有空间权限 |",
    ].join("\n");
    const v2Md = [
      "| 核对项 | 验收标准 |",
      "| --- | --- |",
      "| 附件 | 校验附件可下载并记录异常附件清单 |",
      "| 链接 | 站内链接无 404 |",
      "| 权限 | 继承原有空间权限 |",
      "| 文档抽检 | 抽检五篇知识文档核对排版 |",
    ].join("\n");
    const taskPending = buildTaskSummary({
      group_id: "g_sync",
      name: "知识库迁移验收清单",
      pipeline_stage: "awaiting_human",
      current_version: 2,
      collaborators: [
        {
          user_id: 2,
          user_name: "陈然",
          role_title: "质量负责人",
          initial: "陈",
          focus: "核对迁移抽检",
          status: "pending",
          last_comment: "",
        },
      ],
    });
    const taskConfirmed = {
      ...taskPending,
      collaborators: [
        {
          ...taskPending.collaborators![0],
          status: "confirmed" as const,
          last_comment: "已核对，我负责的部分没问题 ✓",
        },
      ],
    };
    const versions2 = [
      {
        version: 2,
        title: "知识库迁移验收清单",
        content_md: v2Md,
        content_hash: "h2",
        page_summary: "v2",
        input_doc_name: "需求.md",
        checker_verdict: "passed" as const,
        checker_summary: "ok",
        check_fixed: "",
        check_attention: "",
        human_status: "pending" as const,
        human_comment: "",
        citations: [],
        experiences: [],
      },
      {
        version: 1,
        title: "知识库迁移验收清单",
        content_md: v1Md,
        content_hash: "h1",
        page_summary: "v1",
        input_doc_name: "需求.md",
        checker_verdict: "passed" as const,
        checker_summary: "ok",
        check_fixed: "",
        check_attention: "",
        human_status: "rejected" as const,
        human_comment: "补充异常附件清单与五篇抽检",
        citations: [],
        experiences: [],
      },
    ];
    let currentDetailTask = taskPending;
    vi.spyOn(aiTeamApi, "overview").mockImplementation(async () =>
      buildOverview({
        tasks: [currentDetailTask],
        group: currentDetailTask,
        deliverable_versions: versions2,
        human_requests: [],
      }),
    );
    vi.spyOn(aiTeamApi, "taskDetail").mockImplementation(async () => ({
      group: currentDetailTask,
      group_messages: [],
      group_citations: [],
      stale_requirement_ids: [],
      deliverable_versions: versions2,
      team_experiences: [],
      human_requests: [],
    }));
    let detailOnEvent:
      | ((evt: { type: string; group_id: string }) => void)
      | undefined;
    vi.spyOn(aiTeamApi, "subscribeTaskEvents").mockImplementation(
      (_gid, cbs) => {
        detailOnEvent = cbs.onEvent;
        return () => undefined;
      },
    );

    const detailView = renderWorkspace({ urlGroupId: "g_sync" });
    expect(await screen.findByText("站内链接无 404")).toBeInTheDocument();
    // Unchanged middle table rows must be inside real <table> elements, not raw pipe text
    const tables = Array.from(document.querySelectorAll("table"));
    expect(
      tables.some((tbl) => tbl.textContent?.includes("站内链接无 404")),
    ).toBe(true);
    expect(
      screen.queryByText(/\| 链接 \| 站内链接无 404 \|/),
    ).not.toBeInTheDocument();

    // Type a draft before SSE collaborator confirmation arrives
    const draftBox = screen.getByPlaceholderText(/围绕第 \d+ 版报告向 AI 提问/);
    fireEvent.change(draftBox, { target: { value: "保留我的未发送草稿" } });
    expect(
      screen.getByRole("button", { name: /等 陈然 确认后完成/ }),
    ).toBeDisabled();

    // Colleague confirms -> SSE triggers detail refresh -> approve button unlocks while draft stays intact
    currentDetailTask = taskConfirmed;
    detailOnEvent?.({ type: "collaborators_updated", group_id: "g_sync" });
    const approveBtn = await screen.findByRole("button", {
      name: /验收并保存交付物/,
    });
    expect(approveBtn).not.toBeDisabled();
    expect(draftBox).toHaveValue("保留我的未发送草稿");
    detailView.unmount();

    // 3. Invalid or forbidden URL task renders explicit error state instead of falling back to tasks[0]
    vi.spyOn(aiTeamApi, "taskDetail").mockRejectedValueOnce(
      new Error("你没有权限访问该任务"),
    );
    const forbiddenView = renderWorkspace({ urlGroupId: "g_forbidden" });
    expect(await screen.findByText("无法打开该任务")).toBeInTheDocument();
    expect(screen.getByText("你没有权限访问该任务")).toBeInTheDocument();
    forbiddenView.unmount();

    // 4. Creating a new task navigates directly via onSelectTaskUrl without clobbering URL via onChangeNav("tasks")
    const onChangeNavSpy = vi.fn();
    const onSelectTaskUrlSpy = vi.fn();
    const createdTask = buildTaskSummary({
      group_id: "g_created_99",
      name: "新建迁移清单",
      pipeline_stage: "need_info",
      current_version: 0,
    });
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({
        tasks: [],
        group: null,
        deliverable_versions: [],
        human_requests: [],
      }),
    );
    vi.spyOn(aiTeamApi, "listTasks").mockResolvedValue({
      current_user: buildOverview().current_user,
      active_team_id: "ug_ai_team_default",
      teams: buildOverview().teams,
      llm_config: buildOverview().llm_config,
      tasks: [],
      human_requests: [],
      pending_collaborations: [],
    });
    vi.spyOn(aiTeamApi, "createTask").mockResolvedValue(
      buildOverview({
        tasks: [createdTask],
        group: createdTask,
        deliverable_versions: [],
      }),
    );

    renderWorkspace({
      onChangeNav: onChangeNavSpy,
      onSelectTaskUrl: onSelectTaskUrlSpy,
    });
    await screen.findByText("产品研发团队");
    const newTaskBtns = await screen.findAllByRole("button", {
      name: /发布任务/,
    });
    fireEvent.click(newTaskBtns[0]);
    const goalInput = await screen.findByPlaceholderText(/说说要做什么/);
    fireEvent.change(goalInput, { target: { value: "整理验收清单" } });
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: /发布任务/,
      }),
    );
    await waitFor(() =>
      expect(onSelectTaskUrlSpy).toHaveBeenCalledWith("g_created_99"),
    );
    expect(onChangeNavSpy).not.toHaveBeenCalledWith("tasks");
  }, 15000);

  it("removes top-bar model button, navigates directly to model settings from error recovery, and gates Retry by role", async () => {
    const onOpenBotSettingsSpy = vi.fn();
    const errTask = buildTaskSummary({
      group_id: "g_err_jump",
      name: "模型跳转验收任务",
      pipeline_stage: "error",
      error_message: "模型执行失败，请检查模型配置后重试",
      current_version: 0,
      creator_user_id: 1,
      approver_user_id: 1,
      owner_user_id: 1,
    });
    const errDetail = {
      group: errTask,
      group_messages: [
        {
          message_id: "m_err_1",
          role: "assistant" as const,
          agent_id: "ai-planner",
          slot: "system:llm_error",
          sender_name: "规划 AI",
          text: "模型执行失败，请检查模型配置后重试",
          time_label: "10:05",
        },
      ],
      group_citations: [],
      stale_requirement_ids: [],
      deliverable_versions: [],
      human_requests: [],
      team_experiences: [],
    };
    vi.spyOn(aiTeamApi, "taskDetail").mockResolvedValue(errDetail);
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({
        tasks: [errTask],
        group: errTask,
        group_messages: errDetail.group_messages,
        deliverable_versions: [],
      }),
    );

    // 1. Admin: no top-bar "连接模型" button; clicking "检查模型配置" in bubble OR error card jumps to model settings
    const adminView = renderWorkspace({
      urlGroupId: "g_err_jump",
      onOpenBotSettings: onOpenBotSettingsSpy,
    });
    expect(
      await screen.findByText(/AI 没能完成：模型执行失败/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /连接模型/ })).toBeNull();
    const checkBtns = screen.getAllByRole("button", { name: "检查模型配置" });
    expect(checkBtns.length).toBe(2); // 1 inline in assistant error bubble + 1 in error card
    fireEvent.click(checkBtns[0]);
    fireEvent.click(checkBtns[1]);
    expect(onOpenBotSettingsSpy).toHaveBeenCalledTimes(2);
    adminView.unmount();

    // 2. Regular collaborator (neither model-admin nor creator/approver): sees role hint, no Check Config & no Retry
    setMockAuthUser({
      id: 2,
      role: "user",
      username: "colleague",
      display_name: "同事乙",
      permissions: ["experts"],
    });
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({
        current_user: {
          ...buildOverview().current_user,
          id: 2,
          username: "colleague",
          display_name: "同事乙",
        },
        tasks: [errTask],
        group: errTask,
        group_messages: errDetail.group_messages,
        deliverable_versions: [],
      }),
    );
    const collabView = renderWorkspace({
      urlGroupId: "g_err_jump",
      onOpenBotSettings: onOpenBotSettingsSpy,
    });
    expect(
      await screen.findByText(
        "请联系管理员检查模型配置，完成后请任务创建人或验收人重试",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "检查模型配置" })).toBeNull();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    collabView.unmount();
  }, 15000);
});
