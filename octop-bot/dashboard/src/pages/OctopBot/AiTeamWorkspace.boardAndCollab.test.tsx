import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useIsMobile } from "../../hooks/useIsMobile";
import { invitesApi } from "../../api/modules/invites";
import { octopAgentsApi } from "../../api/modules/octopAgents";
import {
  aiTeamApi,
  type AiTeamCitationContext,
} from "../../api/modules/octopBot";
import { userGroupsApi } from "../../api/modules/userGroups";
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
  useIsMobile: vi.fn(() => false),
}));

vi.mock("../../utils/desktopBridge", () => ({
  isDesktopShell: () => false,
  getDesktopBridge: () => null,
}));

describe("AiTeamWorkspace board panorama, multi-human collaboration, team rules & guided tour", () => {
  beforeEach(() => {
    resetAiTeamWorkspaceTestEnv();
    vi.mocked(useIsMobile).mockReturnValue(false);
  });

  it("opens the first available team task, filters its workspace directory, and drills into the real task detail", async () => {
    const first = buildTaskSummary({
      group_id: "first",
      name: "需求澄清",
      project_id: "产品",
    });
    const second = buildTaskSummary({
      group_id: "second",
      name: "验收交接",
      project_id: "交付",
    });
    const chat = buildTaskSummary({
      group_id: "chat",
      group_kind: "chat",
      name: "私聊",
    });
    const archived = buildTaskSummary({
      group_id: "old",
      name: "旧任务",
      archived_at: 1,
    });
    vi.spyOn(aiTeamApi, "overview").mockImplementation(async (id) =>
      buildOverview({
        group: id === second.group_id ? second : first,
        tasks: [chat, archived, first, second],
      }),
    );
    const onSelectTaskUrl = vi.fn();
    renderWorkspace({ taskDirectory: true, onSelectTaskUrl });

    const directory = within(
      await screen.findByRole("navigation", { name: "团队任务" }),
    );
    await waitFor(() => expect(onSelectTaskUrl).toHaveBeenCalledWith("first"));
    expect(directory.queryByText("私聊")).not.toBeInTheDocument();
    expect(directory.queryByText("旧任务")).not.toBeInTheDocument();
    expect(screen.queryByText("所有团队任务")).not.toBeInTheDocument();

    fireEvent.change(directory.getByRole("searchbox"), {
      target: { value: "交付" },
    });
    expect(directory.queryByText("需求澄清")).not.toBeInTheDocument();
    fireEvent.click(
      directory.getByRole("button", { name: "验收交接", exact: true }),
    );
    await waitFor(() =>
      expect(onSelectTaskUrl).toHaveBeenLastCalledWith("second"),
    );
    expect(aiTeamApi.taskDetail).toHaveBeenCalledWith("second");
    fireEvent.click(
      directory.getByRole("button", { name: "收起", exact: true }),
    );
    fireEvent.click(screen.getByRole("button", { name: "打开任务目录" }));
    expect(screen.getByRole("searchbox")).toHaveValue("交付");
  });

  it("keeps the board visible alongside the empty collapsible task directory", async () => {
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({ tasks: [], group: null }),
    );
    const onSelectTaskUrl = vi.fn();
    renderWorkspace({ taskDirectory: true, onSelectTaskUrl });
    const directory = await screen.findByRole("navigation", {
      name: "团队任务",
    });
    expect(directory).toBeInTheDocument();
    expect(onSelectTaskUrl).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "新建团队任务" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent("发布任务");
  });

  it("opens the collapsible directory on mobile on request and selects a task", async () => {
    vi.mocked(useIsMobile).mockReturnValue(true);
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(buildOverview());
    const onSelectTaskUrl = vi.fn();
    renderWorkspace({ taskDirectory: true, onSelectTaskUrl });
    fireEvent.click(
      await screen.findByRole("button", { name: "打开任务目录" }),
    );
    const directory = await screen.findByRole("navigation", {
      name: "团队任务",
    });
    expect(directory).toHaveAttribute("data-oteam-directory-mode", "page");
    const task = await within(directory).findByRole("button", {
      name: "客户 A 会员积分系统方案",
      exact: true,
    });
    expect(onSelectTaskUrl).not.toHaveBeenCalled();
    fireEvent.click(task);
    expect(onSelectTaskUrl).toHaveBeenCalledWith("g1");
  });

  it("resumes the last authorized task when returning to the team directory, including on mobile", async () => {
    const snapshot = buildOverview();
    const target = snapshot.tasks[1];
    vi.spyOn(aiTeamApi, "overview").mockImplementation(async (id) => ({
      ...snapshot,
      group: id === target.group_id ? target : snapshot.group,
    }));
    const deep = renderWorkspace({
      taskDirectory: true,
      urlGroupId: target.group_id,
    });
    await screen.findByRole("button", { name: "我负责的部分没问题" });
    deep.unmount();
    vi.mocked(useIsMobile).mockReturnValue(true);
    const reopen = vi.fn();
    renderWorkspace({ taskDirectory: true, onSelectTaskUrl: reopen });
    await waitFor(() => expect(reopen).toHaveBeenCalledWith(target.group_id));
  });

  it("renders 3-section Organization Panorama, replies to decision request, confirms collaborator sign-off, and navigates into task detail", async () => {
    const ov = buildOverview();
    const ovSpy = vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);
    const replySpy = vi
      .spyOn(aiTeamApi, "replyHumanRequest")
      .mockResolvedValue({
        request_id: "hr-1",
        group_id: "g2",
        status: "answered",
      });
    const collabSpy = vi
      .spyOn(aiTeamApi, "manageCollaborator")
      .mockResolvedValue({ group_id: "g2", collaborators: [] });

    renderWorkspace();

    await waitFor(() =>
      expect(screen.getByText("所有团队任务")).toBeInTheDocument(),
    );
    expect(screen.queryByText("待你处理")).not.toBeInTheDocument();
    expect(screen.getByText("最近新增的团队要求")).toBeInTheDocument();

    // Forbidden legacy jargon must never appear
    expect(screen.queryByText("组织任务巡检看板")).not.toBeInTheDocument();
    expect(screen.queryByText("角色与提示词库")).not.toBeInTheDocument();
    expect(screen.queryByText("待测试")).not.toBeInTheDocument();
    expect(screen.queryByText("已熔断")).not.toBeInTheDocument();

    // 1-click reply to colleague's DecisionRequestCard in default 待处理 view
    fireEvent.click(
      screen.getByRole("button", { name: /不可叠加，优先抵扣优惠券/ }),
    );
    await waitFor(() =>
      expect(replySpy).toHaveBeenCalledWith("hr-1", {
        answer: "不可叠加，优先抵扣优惠券",
        save_as_rule: false,
      }),
    );

    // Filter tasks in 所有团队任务 & toggle archived
    fireEvent.click(screen.getByRole("button", { name: "已完成" }));
    expect(screen.getByText("共 1 个团队任务")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "进行中" }));
    expect(screen.getByText("共 2 个团队任务")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "显示已归档" }));
    await waitFor(() =>
      expect(ovSpy).toHaveBeenCalledWith(
        "g1",
        "ug_ai_team_default",
        false,
        true,
      ),
    );

    // Drill into g2 where current user (小李) is a collaborator -> sign off from right panel
    ovSpy.mockResolvedValue(buildOverview({ group: ov.tasks[1] }));
    fireEvent.click(screen.getAllByText("积分兑换接口联调说明")[0]);
    const signOffBtns = await screen.findAllByRole("button", {
      name: /我负责的部分没问题/,
    });
    fireEvent.click(signOffBtns[0]);
    await waitFor(() =>
      expect(collabSpy).toHaveBeenCalledWith("g2", { action: "confirm" }),
    );

    // Collapse & expand right deliverable panel, then return to board
    fireEvent.click(screen.getByRole("button", { name: "收起右栏" }));
    fireEvent.click(await screen.findByText("展开成果审阅"));
    fireEvent.click(screen.getByRole("button", { name: /看板/ }));
    expect(await screen.findByText("所有团队任务")).toBeInTheDocument();
  });

  it("supports multi-human collaboration: invite collaborator, transfer approver, opinion conflict resolution, ask colleague, and stale rule sync", async () => {
    const conflictTask = buildTaskSummary({
      collaborators: [
        {
          user_id: 2,
          user_name: "小张",
          role_title: "后端负责人",
          initial: "张",
          focus: "接口防重",
          status: "revised",
          last_comment: "严禁负积分",
        },
      ],
      conflict: {
        id: "conf-1",
        topic: "积分不足时的处理方式",
        sides: [
          {
            user_id: 2,
            user_name: "小张",
            role_title: "后端负责人",
            stance: "账户余额严禁扣成负积分",
          },
          {
            user_id: 1,
            user_name: "小李",
            role_title: "产品负责人",
            stance: "老客户差少量积分时希望支持先兑后补",
          },
        ],
        ai_suggestion: "采用积分预冻结方案，既不产生负账又能保留兑换体验",
        options: [
          "按后端要求：严禁负积分，余额不足直接拦截",
          "采用折中方案：预冻结下次入账抵扣，账本不记负数",
        ],
      },
    });

    const ov = buildOverview({
      tasks: [conflictTask],
      group: conflictTask,
      stale_requirement_ids: ["M-402"],
    });
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);
    const inviteSpy = vi
      .spyOn(aiTeamApi, "manageCollaborator")
      .mockResolvedValue({ group_id: "g1", collaborators: [] });
    const setApproverSpy = vi
      .spyOn(aiTeamApi, "setApprover")
      .mockResolvedValue({
        group_id: "g1",
        approver_user_id: 3,
        approver_name: "陈敏",
      });
    const resolveSpy = vi
      .spyOn(aiTeamApi, "resolveConflict")
      .mockResolvedValue({
        group_id: "g1",
        pipeline_stage: "awaiting_human",
      });
    const askSpy = vi.spyOn(aiTeamApi, "createHumanRequest").mockResolvedValue({
      request_id: "hr-new",
      group_id: "g1",
      from_user_id: 1,
      from_user_name: "小李",
      target_user_id: 2,
      target_user_name: "小张",
      question: "网关超时时间是多少？",
      context: "",
      options: [],
      status: "pending",
      answer: "",
    });
    const syncSpy = vi
      .spyOn(aiTeamApi, "syncRequirement")
      .mockResolvedValue(buildOverview());
    const provCtx: AiTeamCitationContext = {
      msg_pk: 402,
      citation_code: "#M-402",
      thread_id: "th1",
      thread_title: "积分方案私密梳理",
      project_id: "customer-a",
      owner_user_id: 2,
      owner_name: "小张",
      observer_readonly: true,
      referenced_task_count: 2,
      requirement: null,
      context_messages: [
        {
          msg_pk: 402,
          citation_code: "#M-402",
          seq: 1,
          role: "user",
          speaker: "小张",
          badge: "原始记录",
          is_ai_suggestion: false,
          is_target: true,
          text: "积分兑换必须防止重复扣减",
          time_label: "10:00",
        },
      ],
      security_rules: [],
    };
    const citeSpy = vi
      .spyOn(aiTeamApi, "citationContext")
      .mockResolvedValue(provCtx);

    renderWorkspace({ urlGroupId: "g1" });

    // Conflict blocks approval button ("先统一意见" disabled)
    const blockedBtn = await screen.findByRole("button", {
      name: /先统一意见/,
    });
    expect(blockedBtn).toBeDisabled();

    // Resolve opinion conflict with 1 click
    fireEvent.click(
      screen.getByRole("button", {
        name: /采用折中方案：预冻结下次入账抵扣/,
      }),
    );
    await waitFor(() =>
      expect(resolveSpy).toHaveBeenCalledWith(
        "g1",
        "采用折中方案：预冻结下次入账抵扣，账本不记负数",
      ),
    );

    // Invite remaining colleague 陈敏 (id=3)
    fireEvent.click(screen.getByRole("button", { name: "+ 邀请同事" }));
    fireEvent.click(await screen.findByRole("button", { name: /陈敏/ }));
    await waitFor(() =>
      expect(inviteSpy).toHaveBeenCalledWith("g1", {
        action: "add",
        user_id: 3,
      }),
    );

    // Transfer final approver ("换人确认")
    fireEvent.click(screen.getByRole("button", { name: /换人确认/ }));
    expect(await screen.findByText("指定最终确认人")).toBeInTheDocument();
    const pickBtns = screen.getAllByRole("button", { name: /由他确认/ });
    fireEvent.click(pickBtns[0]);
    await waitFor(() => expect(setApproverSpy).toHaveBeenCalledWith("g1", 2));

    // Stale requirement sync ("按新要求自动改一版")
    fireEvent.click(screen.getByRole("button", { name: "按新要求自动改一版" }));
    await waitFor(() => expect(syncSpy).toHaveBeenCalledWith("g1", "M-402"));

    // Ask colleague ("找同事确认")
    fireEvent.click(screen.getByRole("button", { name: /找同事确认/ }));
    const askInput = await screen.findByPlaceholderText(/高并发兑换超出库存时/);
    fireEvent.change(askInput, { target: { value: "网关超时时间是多少？" } });
    fireEvent.click(screen.getByRole("button", { name: "发给同事" }));
    await waitFor(() =>
      expect(askSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          group_id: "g1",
          target_user_id: 2,
          question: "网关超时时间是多少？",
        }),
      ),
    );

    // Click referenced rule chip -> opens provenance drawer
    fireEvent.click(
      screen.getByRole("button", { name: /小张：积分兑换必须防止重复扣减/ }),
    );
    await waitFor(() => expect(citeSpy).toHaveBeenCalledWith(402));
  });

  it("opens the board publish dialog in ordinary mode with advanced settings collapsed", async () => {
    const ov = buildOverview();
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);
    vi.spyOn(aiTeamApi, "roles").mockResolvedValue(ov.available_roles);
    const boardView = renderWorkspace({ activeNav: "tasks" });
    fireEvent.click(
      (await screen.findAllByRole("button", { name: /发布任务/ }))[0],
    );
    const publishDialog = await screen.findByRole("dialog");
    expect(
      within(publishDialog).getByText("关键步骤需审批"),
    ).toBeInTheDocument();
    expect(
      within(publishDialog).getByRole("switch", { name: "关键步骤需审批" }),
    ).not.toBeChecked();
    expect(screen.queryByText(/熔断/)).not.toBeInTheDocument();

    const advToggle = screen.getByRole("button", { name: /可选设置/ });
    expect(advToggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(advToggle);
    expect(advToggle).toHaveAttribute("aria-expanded", "true");
    boardView.unmount();
  }, 15000);

  it("disables and restores a team rule without showing a task action", async () => {
    const ov = buildOverview();
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);
    vi.spyOn(aiTeamApi, "roles").mockResolvedValue(ov.available_roles);
    const disableExpSpy = vi
      .spyOn(aiTeamApi, "disableExperience")
      .mockResolvedValue({ exp_id: "E-12", status: "disabled" });
    const publishExpSpy = vi
      .spyOn(aiTeamApi, "publishExperience")
      .mockResolvedValue({ ...ov.team_experiences[0], status: "published" });
    const expView = renderWorkspace({ activeNav: "exp" });
    expect(
      await screen.findByRole("button", { name: /新增要求/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /发布任务/ }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "总结的经验" }));
    expect(screen.getByText("对账与退回验证")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "停用" }));
    await waitFor(() => expect(disableExpSpy).toHaveBeenCalledWith("E-12"));
    fireEvent.click(await screen.findByRole("button", { name: "撤销" }));
    await waitFor(() => expect(publishExpSpy).toHaveBeenCalledWith("E-12", {}));
    expView.unmount();
  }, 15000);

  it("shows live delivery sections from a draft event", async () => {
    const ov = buildOverview();
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);
    vi.spyOn(aiTeamApi, "roles").mockResolvedValue(ov.available_roles);
    const runningTask = buildTaskSummary({
      group_id: "g_sse",
      pipeline_stage: "executing",
      current_version: 0,
    });
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({
        tasks: [runningTask],
        group: runningTask,
        deliverable_versions: [],
      }),
    );
    let capturedOnEvent:
      | ((evt: { type: string; group_id: string; delta?: string }) => void)
      | undefined;
    vi.spyOn(aiTeamApi, "subscribeTaskEvents").mockImplementation(
      (_gid, cbs) => {
        capturedOnEvent = cbs.onEvent;
        return () => undefined;
      },
    );

    renderWorkspace({ activeNav: "tasks", urlGroupId: "g_sse" });
    await waitFor(() =>
      expect(screen.getByText(/AI 团队正在协同起草/)).toBeInTheDocument(),
    );

    capturedOnEvent?.({
      type: "draft_delta",
      group_id: "g_sse",
      delta: "## 实时流式生成的章节标题",
    });
    expect(
      await screen.findByText("实时流式生成的章节标题"),
    ).toBeInTheDocument();
  }, 15000);

  it("updates team duties, creates a team, invites a member, and saves AI roles", async () => {
    const ov = buildOverview();
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);
    vi.spyOn(aiTeamApi, "roles").mockResolvedValue(ov.available_roles);
    const dutySpy = vi.spyOn(aiTeamApi, "updateMemberDuty").mockResolvedValue({
      team_id: "ug_ai_team_default",
      user_id: 1,
      role_title: "产品负责人",
      responsibility: "负责核心场景验收与最终范围确认",
    });
    const createTeamSpy = vi.spyOn(userGroupsApi, "create").mockResolvedValue({
      user_group_id: "ug_new",
      name: "增长组",
      description: null,
      enabled: true,
      member_count: 1,
      created_at: 1,
      updated_at: 1,
    });
    const inviteSpy = vi.spyOn(invitesApi, "create").mockResolvedValue({
      id: 9,
      code: "INVTEAM99",
      note: null,
      created_by: 1,
      created_at: 1,
      expires_at: 2,
      used_at: null,
      used_by_user_id: null,
      revoked_at: null,
      status: "pending",
      invite_path: "/invite?code=INVTEAM99",
      invite_url: "http://localhost/invite?code=INVTEAM99",
      user_group_id: "ug_ai_team_default",
    });
    const updateRoleSpy = vi
      .spyOn(octopAgentsApi, "updateRole")
      .mockResolvedValue(
        {} as Awaited<ReturnType<typeof octopAgentsApi.updateRole>>,
      );
    renderWorkspace({ activeNav: "tasks" });
    fireEvent.click(screen.getByRole("button", { name: /产品研发团队 ▾/ }));
    const dutyInputs = await screen.findAllByPlaceholderText(/负责范围/);
    fireEvent.change(dutyInputs[0], {
      target: { value: "负责核心场景验收与最终范围确认" },
    });
    fireEvent.click(screen.getByRole("button", { name: /保存分工/ }));
    await waitFor(() =>
      expect(dutySpy).toHaveBeenCalledWith(
        "ug_ai_team_default",
        1,
        expect.objectContaining({
          responsibility: "负责核心场景验收与最终范围确认",
        }),
      ),
    );

    fireEvent.change(screen.getByPlaceholderText(/团队名称/), {
      target: { value: "增长组" },
    });
    fireEvent.click(screen.getByRole("button", { name: /创建团队并切换/ }));
    await waitFor(() => expect(createTeamSpy).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: /生成邀请链接/ }));
    await waitFor(() => expect(inviteSpy).toHaveBeenCalled());

    // Role drawer ("AI 分工")
    fireEvent.click(screen.getByRole("button", { name: /AI 分工/ }));
    const editRoleBtns = await screen.findAllByRole("button", {
      name: "修改分工说明",
    });
    fireEvent.click(editRoleBtns[0]);
    fireEvent.change(
      await screen.findByPlaceholderText(/说明这位 AI 成员重点关注什么/),
      { target: { value: "重点拆解岗位职责与风险项" } },
    );
    fireEvent.click(screen.getByRole("button", { name: /^保\s*存$/ }));
    await waitFor(() =>
      expect(updateRoleSpy).toHaveBeenCalledWith(
        "role_arch",
        expect.objectContaining({ system_prompt: "重点拆解岗位职责与风险项" }),
      ),
    );
  }, 15000);

  it("does not submit a question or task message during IME composition", async () => {
    const ov = buildOverview();
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);
    vi.spyOn(aiTeamApi, "roles").mockResolvedValue(ov.available_roles);
    const postMsgSpy = vi.spyOn(aiTeamApi, "postTaskMessage");

    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(buildOverview());
    const askSpy = vi.spyOn(aiTeamApi, "askTaskQuestion");
    renderWorkspace({ urlGroupId: "g1" });
    const composer = await screen.findByPlaceholderText(
      /围绕第 \d+ 版报告向 AI 提问/,
    );
    fireEvent.change(composer, { target: { value: "pinyin" } });
    fireEvent.keyDown(composer, {
      key: "Enter",
      keyCode: 229,
      isComposing: true,
    });
    expect(postMsgSpy).not.toHaveBeenCalled();
    expect(askSpy).not.toHaveBeenCalled();
  }, 15000);

  it("provides the 5-step guided tour from top bar, links Step 1 to Conversation, handles empty workspace gracefully, and supports minimize and completion", async () => {
    const onChangeNavSpy = vi.fn();
    const onOpenChatSpy = vi.fn();
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({
        tasks: [],
        group: null,
        deliverable_versions: [],
      }),
    );
    vi.spyOn(aiTeamApi, "listTasks").mockResolvedValue({
      current_user: buildOverview().current_user,
      active_team_id: "ug_default",
      teams: buildOverview().teams,
      demo_mode: false,
      llm_config: buildOverview().llm_config,
      tasks: [],
      human_requests: [],
      pending_collaborations: [],
    });

    renderWorkspace({
      onChangeNav: onChangeNavSpy,
      onOpenChat: onOpenChatSpy,
    });
    const entryBtn = await screen.findByRole("button", { name: "全程引导" });
    fireEvent.click(entryBtn);

    expect(await screen.findByText("5 步上手团队任务")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "开始引导" }));

    const dock = await screen.findByRole("region", {
      name: "团队任务全程引导",
    });
    expect(within(dock).getByText("1. 定下团队要求")).toBeInTheDocument();
    fireEvent.click(within(dock).getByRole("button", { name: "去对话" }));
    expect(onOpenChatSpy).toHaveBeenCalledTimes(1);

    // Step 2 -> Step 3 on empty workspace shows clear empty-state prompt and "新建任务" CTA
    fireEvent.click(within(dock).getByRole("button", { name: "下一步" }));
    expect(within(dock).getByText("2. 把任务交给 AI 团队")).toBeInTheDocument();
    fireEvent.click(within(dock).getByRole("button", { name: "下一步" }));
    expect(
      within(dock).getByText("3. 提意见，看看改了什么"),
    ).toBeInTheDocument();
    expect(
      within(dock).getByText(/当前还没有带初稿的任务，先新建任务/),
    ).toBeInTheDocument();

    // Minimize into compact pill and expand back
    fireEvent.click(within(dock).getByRole("button", { name: "收起引导" }));
    const pill = await screen.findByRole("button", {
      name: /展开全程引导，当前第 3 步/,
    });
    fireEvent.click(pill);
    const dockRestored = await screen.findByRole("region", {
      name: "团队任务全程引导",
    });
    expect(
      within(dockRestored).getByText("3. 提意见，看看改了什么"),
    ).toBeInTheDocument();

    // Step 4 -> Step 5 -> Finish
    fireEvent.click(
      within(dockRestored).getByRole("button", { name: "下一步" }),
    );
    fireEvent.click(
      within(dockRestored).getByRole("button", { name: "下一步" }),
    );
    expect(
      within(dockRestored).getByText("5. 把好做法留给团队"),
    ).toBeInTheDocument();
    fireEvent.click(
      within(dockRestored).getByRole("button", { name: "完成引导" }),
    );
    expect(await screen.findByText("引导已结束")).toBeInTheDocument();
  }, 15000);

  it("restores active tour across routes, surfaces in-progress task CTA before first draft, and supports direct step jump & restart", async () => {
    const userId = getMockAuthUser().id;
    localStorage.setItem(
      `ai_team_guided_tour_v2_${userId}`,
      JSON.stringify({
        active: true,
        minimized: false,
        stepIdx: 1,
        completed: ["define_rule"],
      }),
    );

    const draftingTask = buildTaskSummary({
      group_id: "g_drafting",
      name: "待生成初稿任务",
      pipeline_stage: "planning",
      current_version: 0,
      revision_count: 0,
      collaborators: [],
    });

    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({
        tasks: [draftingTask],
        group: draftingTask,
        deliverable_versions: [],
      }),
    );

    const view = renderWorkspace();
    const dock = await screen.findByRole("region", {
      name: "团队任务全程引导",
    });
    expect(within(dock).getByText("2. 把任务交给 AI 团队")).toBeInTheDocument();

    // Moving to Step 3 when only an un-drafted task exists offers "查看当前任务"
    fireEvent.click(within(dock).getByRole("button", { name: "下一步" }));
    expect(
      within(dock).getByText("3. 提意见，看看改了什么"),
    ).toBeInTheDocument();
    expect(within(dock).getByText(/正在准备初稿/)).toBeInTheDocument();
    expect(
      within(dock).getByRole("button", { name: "查看当前任务" }),
    ).toBeInTheDocument();

    // Exit tour and re-open welcome modal: shows saved progress, direct step jump, and clean restart
    fireEvent.click(within(dock).getByRole("button", { name: "退出引导" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "团队任务全程引导" }),
      ).not.toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole("button", { name: "全程引导" }));
    expect(await screen.findByText("5 步上手团队任务")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /继续引导（第 3 步）/ }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重新开始" }));
    const restartedDock = await screen.findByRole("region", {
      name: "团队任务全程引导",
    });
    expect(
      within(restartedDock).getByText("1. 定下团队要求"),
    ).toBeInTheDocument();
    const saved = JSON.parse(
      localStorage.getItem(`ai_team_guided_tour_v2_${userId}`) || "{}",
    );
    expect(saved.completed).toEqual([]);
    expect(saved.stepIdx).toBe(0);
    view.unmount();
  });
});
