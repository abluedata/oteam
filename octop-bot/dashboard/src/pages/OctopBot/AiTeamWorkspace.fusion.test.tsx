import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider } from "antd";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invitesApi } from "../../api/modules/invites";
import { octopAgentsApi } from "../../api/modules/octopAgents";
import {
  aiTeamApi,
  type AiTeamCitationContext,
  type AiTeamOverview,
} from "../../api/modules/octopBot";
import { userGroupsApi } from "../../api/modules/userGroups";
import AiTeamWorkspace from "./AiTeamWorkspace";
import { computeLineDiff, taskStatusMeta, TOUR_STEPS } from "./aiTeamUtils";

vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({
    id: 1,
    role: "admin",
    username: "xiaoli",
    display_name: "小李",
    permissions: [
      "experts",
      "tasks",
      "token_usage",
      "channels",
      "user_groups",
      "users",
    ],
  }),
}));
vi.mock("../../context/AgentContext", () => ({
  useAgent: () => ({ agents: [], refresh: vi.fn() }),
}));
vi.mock("../../hooks/useIsMobile", () => ({
  useIsMobile: () => false,
}));
vi.mock("../../utils/desktopBridge", () => ({
  isBotOnlyDesktop: () => false,
}));

function buildOverview(overrides?: Partial<AiTeamOverview>): AiTeamOverview {
  return {
    current_user: {
      id: 1,
      username: "xiaoli",
      display_name: "小李",
      job_title: "产品负责人",
      team_name: "通用 AI 团队",
      initial: "L",
    },
    active_team_id: "ug_ai_team_default",
    teams: [
      {
        team_id: "ug_ai_team_default",
        name: "通用 AI 团队",
        description: "测试团队",
        member_count: 2,
      },
    ],
    available_roles: [
      {
        agent_id: "role_arch",
        name: "架构师 AI",
        description: "负责架构",
        system_prompt: "你是架构师",
        default_model: "",
        owner_user_id: 1,
        is_shared: true,
        is_preset: false,
        color: "",
        icon_name: "",
      },
      {
        agent_id: "ai-checker",
        name: "检查 AI",
        description: "内置预设",
        system_prompt: "",
        default_model: "",
        owner_user_id: 1,
        is_shared: true,
        is_preset: true,
        color: "",
        icon_name: "",
      },
    ],
    demo_mode: false,
    users: [],
    llm_config: {
      provider_name: "DeepSeek",
      base_url: "https://api.deepseek.com/v1",
      api_key: "",
      model: "deepseek-chat",
      enabled: false,
      has_api_key: false,
    },
    tasks: [
      {
        group_id: "g1",
        group_kind: "task",
        owner_user_id: 1,
        owner_name: "小李",
        name: "客户 A 需求说明",
        project_id: "customer-a",
        pipeline_stage: "awaiting_human",
        pipeline_roles: [
          {
            agent_id: "role_arch",
            name: "架构师 AI",
            role_slot: "planner",
            order: 1,
          },
          {
            agent_id: "ai-checker",
            name: "检查 AI",
            role_slot: "checker",
            order: 2,
          },
        ],
        revision_count: 1,
        max_revisions: 2,
        budget_used_cents: 650,
        budget_limit_cents: 2500,
        current_version: 2,
      },
      {
        group_id: "g2",
        group_kind: "task",
        owner_user_id: 1,
        owner_name: "小李",
        name: "已完成复盘文档",
        project_id: "customer-a",
        pipeline_stage: "approved",
        revision_count: 0,
        max_revisions: 2,
        budget_used_cents: 400,
        budget_limit_cents: 2500,
        current_version: 1,
      },
      {
        group_id: "g3",
        group_kind: "task",
        owner_user_id: 1,
        owner_name: "小李",
        name: "缺失信息任务",
        project_id: "customer-a",
        pipeline_stage: "need_info",
        revision_count: 0,
        max_revisions: 2,
        budget_used_cents: 100,
        budget_limit_cents: 2500,
        current_version: 0,
      },
    ],
    group: {
      group_id: "g1",
      group_kind: "task",
      owner_user_id: 1,
      owner_name: "小李",
      name: "客户 A 需求说明",
      project_id: "customer-a",
      pipeline_stage: "awaiting_human",
      pipeline_roles: [
        {
          agent_id: "role_arch",
          name: "架构师 AI",
          role_slot: "planner",
          order: 1,
        },
        {
          agent_id: "ai-checker",
          name: "检查 AI",
          role_slot: "checker",
          order: 2,
        },
      ],
      revision_count: 1,
      max_revisions: 2,
      budget_used_cents: 650,
      budget_limit_cents: 2500,
      current_version: 2,
    },
    group_messages: [
      {
        message_id: "m1",
        role: "assistant",
        agent_id: "role_arch",
        slot: "stage-2:executor",
        sender_name: "架构师 AI",
        text: "已完成 v2 修订。",
        time_label: "19:06",
      },
    ],
    group_citations: [
      {
        msg_pk: 402,
        citation_code: "#M-402",
        owner_name: "小张",
        quote_excerpt: "正文不超过 10 页",
        requirement_id: "M-402",
        requirement_status: "active",
        requirement_version: 1,
      },
    ],
    stale_requirement_ids: [],
    deliverable_versions: [
      {
        version: 2,
        title: "客户 A 需求说明",
        content_md: "# 客户 A 需求说明\n正文符合 #M-402 约束。\n### v2 修订\n- 增加验收条件",
        content_hash: "abcdef1234567890",
        page_summary: "正文 8/10 页 ✓",
        input_doc_name: "访谈.md",
        checker_verdict: "passed",
        checker_summary: "v2 检查通过",
        human_status: "pending",
        human_comment: "",
        citations: [],
        experiences: [{ exp_id: "E-12", version: 1, title: "补充验收标准" }],
      },
      {
        version: 1,
        title: "客户 A 需求说明",
        content_md: "# 客户 A 需求说明\n初版内容。",
        content_hash: "1111222233334444",
        page_summary: "正文 8/10 页 ✓",
        input_doc_name: "访谈.md",
        checker_verdict: "passed",
        checker_summary: "v1 检查通过",
        human_status: "rejected",
        human_comment: "缺少验收条件",
        citations: [],
        experiences: [],
      },
    ],
    project_requirements: [],
    team_experiences: [
      {
        exp_id: "E-13",
        project_id: "customer-a",
        title: "候选经验",
        applicable_when: "正式交付",
        not_applicable_when: "草稿",
        action_steps: "检查边界",
        source_group_id: "g1",
        source_revision_note: "来源 v1->v2",
        status: "candidate",
        version: 1,
        reviewed_by_name: "",
      },
    ],
    my_ai_threads: [
      {
        thread_id: "th1",
        agent_id: "a1",
        title: "客户 A 需求梳理",
        project_id: "customer-a",
        visibility: "public",
        last_active: 1700000000,
        messages: [
          {
            msg_pk: 402,
            citation_code: "#M-402",
            seq: 1,
            role: "user",
            text: "正文不超过 10 页",
            is_ai_suggestion: false,
            time_label: "10:00",
          },
        ],
      },
    ],
    public_threads: [
      {
        thread_id: "th1",
        thread_title: "客户 A 需求梳理",
        project_id: "customer-a",
        owner_user_id: 2,
        owner_name: "小张",
        observer_readonly: true,
        msg_pk: 402,
        citation_code: "#M-402",
        msg_role: "user",
        is_ai_suggestion: false,
        authority_tag: "已确认项目要求 v1",
        requirement_id: "M-402",
        requirement_status: "active",
        requirement_version: 1,
        text: "正文不超过 10 页",
        time_label: "10:00",
      },
    ],
    ...overrides,
  };
}

function renderWorkspace(props?: Partial<React.ComponentProps<typeof AiTeamWorkspace>>) {
  return render(
    <ConfigProvider>
      <MemoryRouter>
        <AiTeamWorkspace
          activeNav="tasks"
          onChangeNav={vi.fn()}
          bots={[]}
          onOpenSearch={vi.fn()}
          onOpenCreateBot={vi.fn()}
          onOpenCreateManaged={vi.fn()}
          onOpenCreateFreeGroup={vi.fn()}
          onOpenBotSettings={vi.fn()}
          onRefreshNativeWorkspace={vi.fn()}
          {...props}
        />
      </MemoryRouter>
    </ConfigProvider>,
  );
}

describe("AiTeamWorkspace fusion invariants & full interactive flows", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("maps all 7 backend pipeline stages strictly to 5 converged UI statuses", () => {
    expect(taskStatusMeta("planning").label).toBe("进行中");
    expect(taskStatusMeta("executing").label).toBe("进行中");
    expect(taskStatusMeta("checking").label).toBe("进行中");
    expect(taskStatusMeta("need_info").label).toBe("待补充");
    expect(taskStatusMeta("awaiting_human").label).toBe("待测试");
    expect(taskStatusMeta("approved").label).toBe("已完成");
    expect(taskStatusMeta("halted").label).toBe("已熔断");
  });

  it("computes exact LCS line diff and exposes 7 stable end-to-end tour steps", () => {
    const diff = computeLineDiff("a\nb\nc", "a\nb2\nc\nd");
    expect(diff.some((l) => l.kind === "del" && l.text === "b")).toBe(true);
    expect(diff.some((l) => l.kind === "add" && l.text === "b2")).toBe(true);
    expect(diff.some((l) => l.kind === "add" && l.text === "d")).toBe(true);
    expect(TOUR_STEPS).toHaveLength(7);
    expect(TOUR_STEPS.every((s) => Boolean(s.targetAttr) && Boolean(s.navTarget))).toBe(true);
  });

  it("renders Plan C Organization Board overview, switches into 5-status task detail, custom roles, diff, and panel collapse", async () => {
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(buildOverview());

    renderWorkspace();

    await waitFor(() =>
      expect(screen.getByText("组织任务巡检看板")).toBeInTheDocument(),
    );
    expect(screen.queryByText("团队任务流")).not.toBeInTheDocument();
    expect(screen.getAllByText("客户 A 需求说明").length).toBeGreaterThan(0);
    expect(screen.getAllByText("待测试").length).toBeGreaterThan(0);
    expect(screen.getAllByText("已完成").length).toBeGreaterThan(0);
    expect(screen.getAllByText("待补充").length).toBeGreaterThan(0);
    expect(screen.queryByText("待验收")).not.toBeInTheDocument();
    expect(screen.queryByText("原生 Bot 模式")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Bot 工具箱/ })).not.toBeInTheDocument();

    // Filter by status in Plan C Board, then drill into detail view by clicking a task card
    fireEvent.click(screen.getByRole("button", { name: "已完成" }));
    expect(screen.getByText("显示 1 / 3 个团队交付任务")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "全部状态" }));

    fireEvent.click(screen.getByText("客户 A 需求说明"));

    // Custom role pipeline + #M-402 citation mounts without ai-executor hardcode
    expect(await screen.findByText(/正文不超过 10 页/)).toBeInTheDocument();
    expect(screen.getAllByText(/架构师 AI/).length).toBeGreaterThan(0);

    // Diff toggle works
    fireEvent.click(screen.getByRole("button", { name: "对比 v1 变更" }));
    expect(screen.getByRole("button", { name: "返回正文视图" })).toBeInTheDocument();

    // Right panel collapses via button & expands via mid-header pill
    fireEvent.click(screen.getByRole("button", { name: "收起右栏" }));
    const expandBtn = await screen.findByRole("button", { name: /展开交付物/ });
    fireEvent.click(expandBtn);
    expect(await screen.findByRole("button", { name: "交付物正文" })).toBeInTheDocument();

    // Return back to Organization Board via detail header back button
    fireEvent.click(screen.getByRole("button", { name: "看板" }));
    expect(await screen.findByText("组织任务巡检看板")).toBeInTheDocument();
  });

  it("opens 540px Citation Provenance Drawer, enforces human_only lock for non-owner, and handles need_info empty deliverable", async () => {
    const provCtx: AiTeamCitationContext = {
      msg_pk: 402,
      citation_code: "#M-402",
      thread_id: "th1",
      thread_title: "客户 A 需求梳理",
      project_id: "customer-a",
      owner_user_id: 2,
      owner_name: "小张",
      observer_readonly: true,
      referenced_task_count: 1,
      requirement: null,
      context_messages: [
        {
          msg_pk: 402,
          citation_code: "#M-402",
          seq: 1,
          role: "user",
          speaker: "小张",
          badge: "真人 · 原文 #M-402",
          is_ai_suggestion: false,
          is_target: true,
          text: "正文不超过 10 页",
          time_label: "10:00",
        },
      ],
      security_rules: ["旁观者只读不可修改原要求"],
    };
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({
        // Logged in as owner 1, viewing task owned by user 2 -> locked
        group: {
          group_id: "g_other",
          group_kind: "task",
          owner_user_id: 2,
          owner_name: "小张",
          name: "他人负责的任务",
          project_id: "customer-a",
          pipeline_stage: "need_info",
          revision_count: 0,
          max_revisions: 2,
          budget_used_cents: 0,
          budget_limit_cents: 2500,
          current_version: 0,
        },
        deliverable_versions: [],
      }),
    );
    const citeSpy = vi.spyOn(aiTeamApi, "citationContext").mockResolvedValue(provCtx);

    renderWorkspace({ urlGroupId: "g_other" });
    await waitFor(() => expect(screen.getByText("他人负责的任务")).toBeInTheDocument());
    expect(screen.getByText(/当前任务尚无交付物版本/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "等待生成交付物" })).toBeDisabled();

    // Click citation card -> opens 540px provenance drawer in read-only mode
    fireEvent.click(screen.getByText(/查看原文溯源/));
    await waitFor(() => expect(citeSpy).toHaveBeenCalledWith(402));
    expect(await screen.findByText(/旁观只读边界/)).toBeInTheDocument();
  });

  it("supports Team creation, Invite generation, Role system_prompt editing, Task settings & 5-step Guided Tour", async () => {
    const ov = buildOverview();
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);
    vi.spyOn(aiTeamApi, "roles").mockResolvedValue(ov.available_roles);
    const updateRoleSpy = vi.spyOn(octopAgentsApi, "updateRole").mockResolvedValue({});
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

    renderWorkspace();
    await waitFor(() => expect(screen.getByText(/通用 AI 团队 ▾/)).toBeInTheDocument());

    // 1. Open Team modal -> create team & invite
    fireEvent.click(screen.getByRole("button", { name: /通用 AI 团队/ }));
    const teamInput = await screen.findByPlaceholderText(/产品研发交付组/);
    fireEvent.change(teamInput, { target: { value: "增长组" } });
    fireEvent.click(screen.getByRole("button", { name: /创建团队并切换/ }));
    await waitFor(() =>
      expect(createTeamSpy).toHaveBeenCalledWith(
        expect.objectContaining({ name: "增长组" }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: /生成一次性邀请链接/ }));
    await waitFor(() => expect(inviteSpy).toHaveBeenCalledTimes(1));
    expect(inviteSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        note: "邀请加入智能组织团队",
      }),
    );
    expect(["ug_ai_team_default", "ug_new"]).toContain(
      inviteSpy.mock.calls[0][0]?.user_group_id,
    );

    // 2. Open Role Library Drawer -> edit system_prompt
    fireEvent.click(screen.getByRole("button", { name: /角色与提示词库/ }));
    const editBtns = await screen.findAllByRole("button", { name: "编辑提示词" });
    fireEvent.click(editBtns[0]);
    const promptArea = await screen.findByPlaceholderText(/定义该角色的思考原则/);
    fireEvent.change(promptArea, { target: { value: "新的架构系统提示词" } });
    fireEvent.click(screen.getByRole("button", { name: "保存角色与提示词" }));
    await waitFor(() =>
      expect(updateRoleSpy).toHaveBeenCalledWith(
        "role_arch",
        expect.objectContaining({ system_prompt: "新的架构系统提示词" }),
      ),
    );

    // 3. Start 7-step Guided Tour & verify non-blocking dock + stepper + step highlight (NEVER wipes production DB)
    const seedSpy = vi.spyOn(aiTeamApi, "seedDemo");
    fireEvent.click(screen.getByRole("button", { name: /全流程引导/ }));
    fireEvent.click(await screen.findByRole("button", { name: "开始 7 步引导" }));
    expect(await screen.findByText(/智能组织全流程 · 1\/7/)).toBeInTheDocument();
    expect(seedSpy).not.toHaveBeenCalled();

    // Advance step 1 via 1-click assist -> moves to step 2
    fireEvent.click(screen.getByRole("button", { name: /打开角色库并进入下一步/ }));
    expect(await screen.findByText(/智能组织全流程 · 2\/7/)).toBeInTheDocument();

    // Minimize -> shows "引导进度 2/7"
    fireEvent.click(screen.getByRole("button", { name: "最小化" }));
    expect(await screen.findByText(/引导进度 2\/7/)).toBeInTheDocument();
  }, 15000);
});
