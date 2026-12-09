import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { octopAgentsApi } from "../../api/modules/octopAgents";
import { aiTeamApi } from "../../api/modules/octopBot";
import {
  buildOverview,
  buildTaskSummary,
  getMockAuthUser,
  renderWorkspace,
  resetAiTeamWorkspaceTestEnv,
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

describe("AiTeamWorkspace pause/resume, task AI role assignment & attachments", () => {
  beforeEach(() => {
    resetAiTeamWorkspaceTestEnv();
  });

  it("uploads dropped/selected files inside NewTaskModal and blocks combined attachment overflow", async () => {
    const overviewData = buildOverview();
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(overviewData);
    vi.spyOn(aiTeamApi, "users").mockResolvedValue([
      {
        id: 1,
        username: "xiaoli",
        display_name: "小李",
        job_title: "产品经理",
        role_title: "产品负责人",
        responsibility: "需求范围与交付验收",
        team_name: "默认团队",
        initial: "李",
      },
    ]);
    vi.spyOn(aiTeamApi, "roles").mockResolvedValue([
      {
        agent_id: "ai-planner",
        name: "规划 AI",
        description: "拆解规划",
        system_prompt: "",
        default_model: "",
        owner_user_id: 1,
        is_shared: true,
        is_preset: true,
        color: "#eef2ff",
        icon_name: "sparkles",
      },
    ]);
    const parseSpy = vi.spyOn(aiTeamApi, "parseTaskFile").mockResolvedValue({
      name: "采购规范.docx",
      content: "供应商资质须满足三级等保要求",
      truncated: false,
      char_count: 14,
    });
    const createTaskSpy = vi
      .spyOn(aiTeamApi, "createTask")
      .mockResolvedValue(overviewData);

    const view1 = renderWorkspace({ activeNav: "tasks" });
    fireEvent.click(
      (await screen.findAllByRole("button", { name: /新建任务/ }))[0],
    );
    expect(await screen.findByText("把一件事交给 AI 团队")).toBeInTheDocument();

    const composerBox = screen.getByTestId("new-task-composer-box");
    const mdFile = new File(
      ["# 背景说明\n需要在下周三前输出初稿"],
      "背景说明.md",
      {
        type: "text/markdown",
      },
    );
    const docxFile = new File(
      [new Uint8Array([0x50, 0x4b, 0x03, 0x04])],
      "采购规范.docx",
      {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
    );

    fireEvent.drop(composerBox, {
      dataTransfer: {
        types: ["Files"],
        files: [mdFile, docxFile],
      },
    });

    expect(await screen.findByText(/背景说明\.md/)).toBeInTheDocument();
    expect(await screen.findByText(/采购规范\.docx/)).toBeInTheDocument();
    expect(parseSpy).toHaveBeenCalledWith(docxFile);

    fireEvent.click(screen.getByRole("button", { name: /交给 AI 团队/ }));

    await waitFor(() =>
      expect(createTaskSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          input_doc_name: "背景说明.md 等 2 份文件",
          input_content:
            expect.stringContaining("供应商资质须满足三级等保要求"),
        }),
      ),
    );
    view1.unmount();

    // Combined attachment length > 50,000 chars blocks submission instead of silently dropping files
    createTaskSpy.mockClear();
    renderWorkspace({ activeNav: "tasks" });
    fireEvent.click(
      (await screen.findAllByRole("button", { name: /新建任务/ }))[0],
    );
    expect(await screen.findByText("把一件事交给 AI 团队")).toBeInTheDocument();

    const composerBox2 = screen.getByTestId("new-task-composer-box");
    const bigA = new File(["A".repeat(30000)], "part1.txt", {
      type: "text/plain",
    });
    const bigB = new File(["B".repeat(25000)], "part2.txt", {
      type: "text/plain",
    });
    fireEvent.drop(composerBox2, {
      dataTransfer: { types: ["Files"], files: [bigA, bigB] },
    });

    expect(await screen.findByText(/超出上限/)).toBeInTheDocument();
    const submitBtn = screen.getByRole("button", { name: /交给 AI 团队/ });
    expect(submitBtn).toBeDisabled();
    expect(createTaskSpy).not.toHaveBeenCalled();
  });

  it("enforces single pause/resume entry across expanded and collapsed panels, blocks concurrent Enter, and handles resume errors", async () => {
    const runningTask = buildTaskSummary({
      group_id: "g_pause",
      name: "新建待暂停任务",
      pipeline_stage: "planning",
      current_version: 0,
      collaborators: [],
    });
    const pausedTask = buildTaskSummary({
      group_id: "g_pause",
      name: "新建待暂停任务",
      pipeline_stage: "paused",
      current_version: 0,
      collaborators: [],
    });
    const resumedTask = buildTaskSummary({
      group_id: "g_pause",
      name: "新建待暂停任务",
      pipeline_stage: "planning",
      current_version: 0,
      collaborators: [],
    });

    const runningOv = buildOverview({
      tasks: [runningTask],
      group: runningTask,
      deliverable_versions: [],
      group_messages: [],
    });
    const pausedOv = buildOverview({
      tasks: [pausedTask],
      group: pausedTask,
      deliverable_versions: [],
      group_messages: [
        {
          message_id: "m_pause_sys",
          role: "system",
          agent_id: "ai-planner",
          slot: "system:paused",
          sender_name: "规划 AI",
          text: "小李 暂停了任务",
          time_label: "10:15",
        },
      ],
    });
    const resumedOv = buildOverview({
      tasks: [resumedTask],
      group: resumedTask,
      deliverable_versions: [],
      group_messages: [
        ...pausedOv.group_messages,
        {
          message_id: "m_resume_sys",
          role: "system",
          agent_id: "ai-planner",
          slot: "system:resumed",
          sender_name: "规划 AI",
          text: "小李 继续了任务",
          time_label: "10:16",
        },
      ],
    });

    let currentOv = runningOv;
    const ovSpy = vi
      .spyOn(aiTeamApi, "overview")
      .mockImplementation(async () => currentOv);
    const pauseSpy = vi
      .spyOn(aiTeamApi, "pauseTask")
      .mockImplementation(async () => {
        currentOv = pausedOv;
        return {
          group: pausedTask,
          group_messages: pausedOv.group_messages,
          group_citations: [],
          stale_requirement_ids: [],
          deliverable_versions: [],
          team_experiences: [],
          human_requests: [],
          pipeline_stage: "paused",
          async_running: false,
        };
      });
    const resumeSpy = vi
      .spyOn(aiTeamApi, "resumeTask")
      .mockRejectedValueOnce(new Error("网络波动，请稍后再试"))
      .mockImplementation(async () => {
        currentOv = resumedOv;
        return {
          group: resumedTask,
          group_messages: resumedOv.group_messages,
          group_citations: [],
          stale_requirement_ids: [],
          deliverable_versions: [],
          team_experiences: [],
          human_requests: [],
          pipeline_stage: "planning",
          async_running: true,
        };
      });
    let resolvePost!: () => void;
    const postSpy = vi.spyOn(aiTeamApi, "postTaskMessage").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePost = () =>
            resolve({
              async_running: true,
            });
        }),
    );

    // 1. Desktop expanded right panel: single "暂停任务" button, toolbar disabled while generating
    const view = renderWorkspace({ urlGroupId: "g_pause" });
    expect(await screen.findByText(/AI 团队正在协同起草/)).toBeInTheDocument();
    const expandedPauseBtns = screen.getAllByRole("button", {
      name: /^暂停任务$/,
    });
    expect(expandedPauseBtns).toHaveLength(1);
    expect(screen.getByRole("button", { name: /引用团队要求/ })).toBeDisabled();

    fireEvent.click(expandedPauseBtns[0]);
    await waitFor(() => expect(pauseSpy).toHaveBeenCalledWith("g_pause"));

    // Paused state: single "继续任务" button in expanded view, composer unlocked with "发送并生成"
    expect(await screen.findByText("AI 起草已暂停")).toBeInTheDocument();
    expect(screen.queryByText("星轨拆解")).not.toBeInTheDocument();
    expect(screen.queryByText("靛紫智核")).not.toBeInTheDocument();
    expect(screen.queryByText("翠绿核验")).not.toBeInTheDocument();
    expect(screen.getAllByText("任务已暂停").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("待小李确认")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^继续任务$/ })).toHaveLength(
      1,
    );
    const sendGenBtn = screen.getByRole("button", { name: /发送并生成/ });
    expect(sendGenBtn).toBeDisabled();

    // Failed resume keeps paused state and recovery button available
    fireEvent.click(screen.getByRole("button", { name: /^继续任务$/ }));
    await waitFor(() => expect(resumeSpy).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("网络波动，请稍后再试")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^继续任务$/ })).toBeEnabled();

    // Rapid double Enter only dispatches one postTaskMessage request
    const input = screen.getByPlaceholderText(/补充说明后发送，AI 将重新生成/);
    expect(input).toBeEnabled();
    fireEvent.change(input, { target: { value: "补充异常处理边界" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    resolvePost();
    await waitFor(() => expect(input).toHaveValue(""));

    // Second resume succeeds
    fireEvent.click(screen.getByRole("button", { name: /^继续任务$/ }));
    await waitFor(() => expect(resumeSpy).toHaveBeenCalledTimes(2));
    view.unmount();

    // 2. Collapsed right panel (narrow / mobile): single "暂停任务" moves to composer, "继续任务" to middle card
    localStorage.setItem("octop_ai_team_right_collapsed", "1");
    currentOv = runningOv;
    const collapsedView = renderWorkspace({ urlGroupId: "g_pause" });
    const composerPauseBtns = await screen.findAllByRole("button", {
      name: /^暂停任务$/,
    });
    expect(composerPauseBtns).toHaveLength(1);
    fireEvent.click(composerPauseBtns[0]);
    await waitFor(() => expect(pauseSpy).toHaveBeenCalledTimes(2));
    expect(
      await screen.findAllByRole("button", { name: /^继续任务$/ }),
    ).toHaveLength(1);
    collapsedView.unmount();
    localStorage.removeItem("octop_ai_team_right_collapsed");

    // 3. Revision pause with existing v2 keeps doc readable, blocks direct approve, and uses "发送并生成新版"
    const revisionPausedTask = buildTaskSummary({
      group_id: "g_rev_pause",
      name: "改稿暂停任务",
      pipeline_stage: "paused",
      current_version: 2,
      collaborators: [],
    });
    ovSpy.mockResolvedValue(
      buildOverview({
        tasks: [revisionPausedTask],
        group: revisionPausedTask,
      }),
    );
    const revView = renderWorkspace({ urlGroupId: "g_rev_pause" });
    expect(
      await screen.findByText("本轮改稿已暂停，当前显示第 2 版"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^提问$/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /提修改意见/ }));
    expect(
      screen.getByRole("button", { name: /发送并生成新版/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /确认并交给 AI 执行/ }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^继续任务$/ })).toHaveLength(
      1,
    );
    revView.unmount();
  });

  it("guides pause before editing task AI roles while running, saves & resumes, and updates preset roles via team API", async () => {
    const runningGroup = buildTaskSummary({
      group_id: "g_roles_live",
      name: "运行中分工调整验证",
      pipeline_stage: "executing",
      current_version: 0,
      pipeline_roles: [
        {
          agent_id: "ai-planner",
          name: "规划 AI",
          role_slot: "planner",
          order: 1,
        },
        {
          agent_id: "ai-executor",
          name: "执行 AI",
          role_slot: "executor",
          order: 2,
        },
        {
          agent_id: "ai-checker",
          name: "检查 AI",
          role_slot: "checker",
          order: 3,
        },
      ],
    });
    const pausedGroup = {
      ...runningGroup,
      pipeline_stage: "paused" as const,
    };
    const updatedRolesGroup = {
      ...pausedGroup,
      pipeline_roles: [
        {
          agent_id: "ai-planner",
          name: "规划 AI",
          role_slot: "planner",
          order: 1,
        },
        {
          agent_id: "ai-executor",
          name: "执行 AI",
          role_slot: "executor",
          order: 2,
        },
      ],
    };
    const resumedGroup = {
      ...updatedRolesGroup,
      pipeline_stage: "planning" as const,
    };

    const availableRoles = [
      {
        agent_id: "ai-planner",
        name: "规划 AI",
        description: "梳理目标",
        system_prompt: "",
        default_model: "",
        owner_user_id: 1,
        is_shared: true,
        is_preset: true,
        color: "",
        icon_name: "",
      },
      {
        agent_id: "ai-executor",
        name: "执行 AI",
        description: "起草正文",
        system_prompt: "",
        default_model: "",
        owner_user_id: 1,
        is_shared: true,
        is_preset: true,
        color: "",
        icon_name: "",
      },
      {
        agent_id: "ai-checker",
        name: "检查 AI",
        description: "核对遗漏",
        system_prompt: "",
        default_model: "",
        owner_user_id: 1,
        is_shared: true,
        is_preset: true,
        color: "",
        icon_name: "",
      },
    ];

    let currentGroup: ReturnType<typeof buildTaskSummary> = runningGroup;
    const buildState = () =>
      buildOverview({
        tasks: [currentGroup],
        group: currentGroup,
        available_roles: availableRoles,
        group_messages: [],
        group_citations: [],
        stale_requirement_ids: [],
        deliverable_versions: [],
        team_experiences: [],
      });

    vi.spyOn(aiTeamApi, "overview").mockImplementation(async () =>
      buildState(),
    );
    vi.spyOn(aiTeamApi, "roles").mockResolvedValue(availableRoles);
    const pauseSpy = vi
      .spyOn(aiTeamApi, "pauseTask")
      .mockImplementation(async () => {
        currentGroup = pausedGroup;
        return {
          group: pausedGroup,
          group_messages: [],
          deliverable_versions: [],
          group_citations: [],
          stale_requirement_ids: [],
          pipeline_stage: "paused",
        };
      });
    const updateSettingsSpy = vi
      .spyOn(aiTeamApi, "updateTaskSettings")
      .mockImplementation(async () => {
        currentGroup = updatedRolesGroup;
        return buildState();
      });
    const resumeSpy = vi
      .spyOn(aiTeamApi, "resumeTask")
      .mockImplementation(async () => {
        currentGroup = resumedGroup;
        return {
          group: resumedGroup,
          group_messages: [],
          deliverable_versions: [],
          group_citations: [],
          stale_requirement_ids: [],
          pipeline_stage: "planning",
        };
      });
    const updatePresetRoleSpy = vi
      .spyOn(aiTeamApi, "updatePresetRole")
      .mockResolvedValue({
        ...availableRoles[0],
        system_prompt: "先输出核心风险再列方案",
      });
    const updateAgentSpy = vi
      .spyOn(octopAgentsApi, "updateRole")
      .mockResolvedValue(
        {} as Awaited<ReturnType<typeof octopAgentsApi.updateRole>>,
      );

    const view = renderWorkspace({
      activeNav: "tasks",
      urlGroupId: "g_roles_live",
    });

    // Open "AI 分工" while task is executing (task-level "调整分工" buttons are removed)
    expect(
      screen.queryByRole("button", { name: /调整分工/ }),
    ).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: /AI 分工/ }));

    // Running banner & "暂停并调整" button appear; checkboxes are locked
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/请先暂停再调整分工/)).toBeInTheDocument();
    const checkerCheckbox = within(dialog).getByLabelText("检查 AI");
    expect(checkerCheckbox).toBeDisabled();

    // Pause directly from the modal -> controls unlock
    fireEvent.click(within(dialog).getByRole("button", { name: /暂停并调整/ }));
    await waitFor(() => expect(pauseSpy).toHaveBeenCalledWith("g_roles_live"));
    await waitFor(() => expect(checkerCheckbox).not.toBeDisabled());

    // Uncheck "检查 AI", then click "保存并继续"
    fireEvent.click(checkerCheckbox);
    fireEvent.click(within(dialog).getByRole("button", { name: /保存并继续/ }));
    await waitFor(() =>
      expect(updateSettingsSpy).toHaveBeenCalledWith("g_roles_live", {
        member_agent_ids: ["ai-planner", "ai-executor"],
      }),
    );
    await waitFor(() => expect(resumeSpy).toHaveBeenCalledWith("g_roles_live"));

    // Verify editing a built-in preset role uses updatePresetRole instead of PATCH /agents/{id}
    fireEvent.click(screen.getByRole("button", { name: /AI 分工/ }));
    const editDescBtns = await screen.findAllByRole("button", {
      name: "修改分工说明",
    });
    fireEvent.click(editDescBtns[0]);
    fireEvent.change(
      await screen.findByPlaceholderText(/说明这位 AI 成员重点关注什么/),
      { target: { value: "先输出核心风险再列方案" } },
    );
    fireEvent.click(screen.getByRole("button", { name: /^保\s*存$/ }));
    await waitFor(() =>
      expect(updatePresetRoleSpy).toHaveBeenCalledWith(
        "ai-planner",
        expect.objectContaining({
          system_prompt: "先输出核心风险再列方案",
        }),
      ),
    );
    expect(updateAgentSpy).not.toHaveBeenCalled();

    view.unmount();
  });

  it("merges team role specs and task role assignment into one unified dialog and preserves unsaved task selection during inline role edits", async () => {
    const pausedGroup = buildTaskSummary({
      group_id: "g_merged_roles",
      name: "合并分工页验证",
      pipeline_stage: "paused",
      current_version: 0,
      pipeline_roles: [
        {
          agent_id: "ai-planner",
          name: "规划 AI",
          role_slot: "planner",
          order: 1,
        },
        {
          agent_id: "ai-executor",
          name: "执行 AI",
          role_slot: "executor",
          order: 2,
        },
        {
          agent_id: "ai-checker",
          name: "检查 AI",
          role_slot: "checker",
          order: 3,
        },
      ],
    });
    const availableRoles = [
      {
        agent_id: "ai-planner",
        name: "规划 AI",
        description: "梳理目标",
        system_prompt: "",
        default_model: "",
        owner_user_id: 1,
        is_shared: true,
        is_preset: true,
        color: "",
        icon_name: "",
      },
      {
        agent_id: "ai-executor",
        name: "执行 AI",
        description: "起草正文",
        system_prompt: "",
        default_model: "",
        owner_user_id: 1,
        is_shared: true,
        is_preset: true,
        color: "",
        icon_name: "",
      },
      {
        agent_id: "ai-checker",
        name: "检查 AI",
        description: "核对遗漏",
        system_prompt: "",
        default_model: "",
        owner_user_id: 1,
        is_shared: true,
        is_preset: true,
        color: "",
        icon_name: "",
      },
    ];
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({
        tasks: [pausedGroup],
        group: pausedGroup,
        available_roles: availableRoles,
        group_messages: [],
        group_citations: [],
        stale_requirement_ids: [],
        deliverable_versions: [],
        team_experiences: [],
      }),
    );
    vi.spyOn(aiTeamApi, "roles").mockResolvedValue(availableRoles);
    const updatePresetRoleSpy = vi
      .spyOn(aiTeamApi, "updatePresetRole")
      .mockResolvedValue({
        ...availableRoles[0],
        system_prompt: "先检查接口边界再输出",
      });
    const updateSettingsSpy = vi
      .spyOn(aiTeamApi, "updateTaskSettings")
      .mockResolvedValue(
        buildOverview({
          tasks: [pausedGroup],
          group: pausedGroup,
          available_roles: availableRoles,
        }),
      );

    // 1. Inside task detail: both task assignment and team member specs appear in the same dialog
    const detailView = renderWorkspace({
      activeNav: "tasks",
      urlGroupId: "g_merged_roles",
    });
    expect(
      screen.queryByRole("button", { name: /调整分工/ }),
    ).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: /AI 分工/ }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("调整当前任务分工")).toBeInTheDocument();
    expect(
      within(dialog).getByText("团队 AI 成员分工说明"),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("规划")).toBeInTheDocument();
    expect(within(dialog).getByText("执行")).toBeInTheDocument();
    expect(within(dialog).getByText("检查")).toBeInTheDocument();

    // Uncheck "检查 AI", then edit "规划 AI" inline inside the same dialog
    const checkerCheckbox = within(dialog).getByLabelText("检查 AI");
    fireEvent.click(checkerCheckbox);
    expect(checkerCheckbox).not.toBeChecked();

    const editDescBtns = within(dialog).getAllByRole("button", {
      name: "修改分工说明",
    });
    fireEvent.click(editDescBtns[0]);
    fireEvent.change(
      within(dialog).getByPlaceholderText(/说明这位 AI 成员重点关注什么/),
      { target: { value: "先检查接口边界再输出" } },
    );
    fireEvent.click(within(dialog).getByRole("button", { name: /^保\s*存$/ }));
    await waitFor(() =>
      expect(updatePresetRoleSpy).toHaveBeenCalledWith(
        "ai-planner",
        expect.objectContaining({ system_prompt: "先检查接口边界再输出" }),
      ),
    );

    // Unsaved checkbox change is preserved after role refresh -> click "仅保存"
    expect(checkerCheckbox).not.toBeChecked();
    fireEvent.click(within(dialog).getByRole("button", { name: "仅保存" }));
    await waitFor(() =>
      expect(updateSettingsSpy).toHaveBeenCalledWith("g_merged_roles", {
        member_agent_ids: ["ai-planner", "ai-executor"],
      }),
    );
    detailView.unmount();

    // 2. Outside task detail (board view): clicking "AI 分工" omits task-specific section
    const boardView = renderWorkspace({ activeNav: "tasks" });
    fireEvent.click(await screen.findByRole("button", { name: /AI 分工/ }));
    const boardDialog = await screen.findByRole("dialog");
    expect(
      within(boardDialog).getByText("团队 AI 成员分工说明"),
    ).toBeInTheDocument();
    expect(
      within(boardDialog).queryByText("调整当前任务分工"),
    ).not.toBeInTheDocument();
    boardView.unmount();
  });
});
