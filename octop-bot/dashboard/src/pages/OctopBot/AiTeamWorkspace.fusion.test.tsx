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
import { computeLineDiff, detectConstraintHint, taskStatusMeta, TOUR_STEPS } from "./aiTeamUtils";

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

  it("polls backend when task is planning/checking and renders system:llm_error alerts", async () => {
    const runningOv = buildOverview({
      group: {
        group_id: "g_async",
        group_kind: "task",
        owner_user_id: 1,
        owner_name: "小李",
        name: "后台异步任务",
        project_id: "default",
        pipeline_stage: "planning",
        pipeline_roles: [
          { agent_id: "ai-planner", name: "规划 AI", role_slot: "planner", order: 1 },
          { agent_id: "ai-executor", name: "执行 AI", role_slot: "executor", order: 2 },
        ],
        revision_count: 0,
        max_revisions: 2,
        budget_used_cents: 0,
        budget_limit_cents: 2500,
        current_version: 0,
      },
      group_messages: [
        {
          message_id: "err-1",
          role: "assistant",
          agent_id: "ai-planner",
          slot: "system:llm_error:1",
          sender_name: "规划 AI",
          text: "⚠️ 【模型调用失败已降级】HTTP 401",
          time_label: "10:00",
        },
      ],
      deliverable_versions: [],
    });
    const ovSpy = vi.spyOn(aiTeamApi, "overview").mockResolvedValue(runningOv);

    renderWorkspace({ urlGroupId: "g_async" });
    expect(await screen.findByText("后台流水线实时运行中...")).toBeInTheDocument();
    expect(screen.getByText(/模型调用失败已降级/)).toBeInTheDocument();
    await waitFor(() => expect(ovSpy).toHaveBeenCalledTimes(2), { timeout: 2500 });
  });

  it("unifies MyAI view without dual-mode toggle, detects constraint hints, and subscribes via SSE", async () => {
    expect(detectConstraintHint("所有导出接口必须不超过 5000 行且支持幂等")).toBe(true);
    expect(detectConstraintHint("你好")).toBe(false);

    const ov = buildOverview({
      my_ai_threads: [
        {
          thread_id: "th_priv",
          agent_id: "a1",
          title: "隐私需求草稿",
          project_id: "customer-a",
          visibility: "private",
          last_active: 1700000010,
          messages: [
            {
              msg_pk: 501,
              citation_code: "#M-501",
              seq: 1,
              role: "user",
              text: "所有导出接口必须不超过 5000 行并校验证书签名",
              is_ai_suggestion: false,
              time_label: "10:15",
            },
          ],
        },
      ],
    });
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);

    renderWorkspace({
      activeNav: "myai",
      selectedThreadId: "th_priv",
      selectedBot: {
        agent_id: "a1",
        name: "小李的专属助手",
        description: "desc",
        kind: "expert",
        enabled: true,
        is_shared: false,
        config_json: "{}",
      } as never,
      renderNativeBotChat: (slots) => (
        <div data-testid="native-chat">
          {slots.extraHeaderControls}
          {slots.renderMessageFooter?.({
            seq: 1,
            role: "user",
            msgPk: 501,
            content: "所有导出接口必须不超过 5000 行并校验证书签名",
          } as never)}
        </div>
      ),
    });

    await waitFor(() => expect(screen.getByText("🔒 仅自己可见")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "项目工作会话" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "原生 Bot 目录" })).not.toBeInTheDocument();
    expect(await screen.findByText(/识别到潜在约束/)).toBeInTheDocument();

    // SSE event callback drives lightweight taskDetail refresh on a running task
    const runningOv = buildOverview({
      group: {
        group_id: "g_sse",
        group_kind: "task",
        owner_user_id: 1,
        owner_name: "小李",
        name: "SSE 实时任务",
        project_id: "default",
        pipeline_stage: "executing",
        revision_count: 0,
        max_revisions: 2,
        budget_used_cents: 0,
        budget_limit_cents: 2500,
        current_version: 0,
      },
      deliverable_versions: [],
    });
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(runningOv);
    const detailSpy = vi.spyOn(aiTeamApi, "taskDetail").mockResolvedValue({
      group: runningOv.group!,
      group_messages: runningOv.group_messages,
      group_citations: runningOv.group_citations,
      deliverable_versions: runningOv.deliverable_versions,
    });
    let capturedOnEvent: ((evt: { type: string; group_id: string }) => void) | undefined;
    const subSpy = vi.spyOn(aiTeamApi, "subscribeTaskEvents").mockImplementation((_gid, cbs) => {
      capturedOnEvent = cbs.onEvent;
      return () => undefined;
    });

    renderWorkspace({ activeNav: "tasks", urlGroupId: "g_sse" });
    await waitFor(() => expect(subSpy).toHaveBeenCalledWith("g_sse", expect.any(Object), "ug_ai_team_default"));
    capturedOnEvent?.({ type: "stage", group_id: "g_sse" });
    await waitFor(() => expect(detailSpy).toHaveBeenCalledWith("g_sse", "ug_ai_team_default"));
  });

  it("renders rich GFM tables and fenced code blocks while preserving clickable #M-xxx citation pills outside code", async () => {
    const richMd = [
      "# 交付方案",
      "",
      "必须遵循 #M-402 的页数限制。",
      "",
      "| 字段 | 类型 |",
      "| --- | --- |",
      "| user_id | BIGINT |",
      "",
      "```sql",
      "-- code block #M-999 must stay plain text",
      "SELECT * FROM users;",
      "```",
    ].join("\n");
    const ov = buildOverview({
      deliverable_versions: [
        {
          version: 2,
          title: "富文本交付物",
          content_md: richMd,
          content_hash: "abcdef1234567890",
          page_summary: "v2",
          input_doc_name: "访谈.md",
          checker_verdict: "passed",
          checker_summary: "ok",
          human_status: "pending",
          human_comment: "",
          citations: [],
          experiences: [],
        },
      ],
    });
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);

    renderWorkspace({ urlGroupId: "g1" });
    expect(await screen.findByText(/必须遵循/)).toBeInTheDocument();
    // Semantic GFM table and SQL code rendered properly
    expect(document.querySelector("table")).not.toBeNull();
    expect(screen.getByText("BIGINT")).toBeInTheDocument();
    expect(screen.getByText(/SELECT \* FROM users/)).toBeInTheDocument();

    // #M-402 is clickable pill button; #M-999 inside fenced SQL block is NOT a button
    expect(screen.getByRole("button", { name: "#M-402" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "#M-999" })).toBeNull();
  });

  it("supports halted recovery actions, manual deliverable submit, and archived board toggle", async () => {
    const haltedOv = buildOverview({
      group: {
        group_id: "g_halted",
        group_kind: "task",
        owner_user_id: 1,
        owner_name: "小李",
        name: "熔断恢复测试任务",
        project_id: "default",
        pipeline_stage: "halted",
        halt_reason: "llm_error",
        revision_count: 0,
        max_revisions: 2,
        budget_used_cents: 100,
        budget_limit_cents: 2500,
        current_version: 0,
      },
      deliverable_versions: [],
    });
    const ovSpy = vi.spyOn(aiTeamApi, "overview").mockResolvedValue(haltedOv);
    const resumeSpy = vi
      .spyOn(aiTeamApi, "resumeTask")
      .mockResolvedValue({ ...haltedOv, async_running: true });
    const createDelivSpy = vi
      .spyOn(aiTeamApi, "createDeliverable")
      .mockResolvedValue({ version: 1, pipeline_stage: "awaiting_human" });

    renderWorkspace({ urlGroupId: "g_halted" });
    expect(await screen.findByText(/模型调用异常/)).toBeInTheDocument();

    const resumeBtn = screen.getByRole("button", { name: "重新执行流水线" });
    expect(resumeBtn).toBeEnabled();
    fireEvent.click(resumeBtn);
    await waitFor(() => expect(resumeSpy).toHaveBeenCalledWith("g_halted", true));

    // Manual edit modal submits new deliverable version
    fireEvent.click(screen.getByRole("button", { name: "手动编辑提交新版" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "提交新版交付物（进入待测试）" }),
    );
    await waitFor(() =>
      expect(createDelivSpy).toHaveBeenCalledWith(
        "g_halted",
        expect.objectContaining({ title: "熔断恢复测试任务" }),
      ),
    );

    // Return to board and toggle archived visibility
    fireEvent.click(screen.getByRole("button", { name: "看板" }));
    fireEvent.click(await screen.findByRole("button", { name: "显示已归档" }));
    await waitFor(() =>
      expect(ovSpy).toHaveBeenCalledWith("g_halted", "ug_ai_team_default", true, true),
    );
  });

  it("blocks Enter send during IME composition and copies deliverable Markdown", async () => {
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(buildOverview());
    const postSpy = vi.spyOn(aiTeamApi, "postTaskMessage");
    const writeTextSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextSpy },
      configurable: true,
    });

    renderWorkspace({ urlGroupId: "g1" });
    const textarea = await screen.findByPlaceholderText(/补充要求或 @指定角色/);
    fireEvent.change(textarea, { target: { value: "zhongwen" } });
    fireEvent.keyDown(textarea, { key: "Enter", keyCode: 229, isComposing: true });
    expect(postSpy).not.toHaveBeenCalled();

    const copyBtn = await screen.findByRole("button", { name: "复制" });
    fireEvent.click(copyBtn);
    await waitFor(() => expect(writeTextSpy).toHaveBeenCalledWith(expect.stringContaining("# 客户 A 需求说明")));
  });

  it("requires Popconfirm before disabling experience and supports toast Undo", async () => {
    const pubExpOv = buildOverview({
      team_experiences: [
        {
          exp_id: "E-12",
          project_id: "customer-a",
          title: "幂等防重规范",
          applicable_when: "扣减接口",
          not_applicable_when: "只读接口",
          action_steps: "校验幂等键",
          source_group_id: "g1",
          source_revision_note: "v1->v2",
          status: "published",
          version: 1,
          reviewed_by_name: "小李",
        },
      ],
    });
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(pubExpOv);
    const disableSpy = vi.spyOn(aiTeamApi, "disableExperience").mockResolvedValue({ exp_id: "E-12", status: "disabled" });
    const publishSpy = vi.spyOn(aiTeamApi, "publishExperience").mockResolvedValue({
      ...pubExpOv.team_experiences[0],
      status: "published",
    });

    renderWorkspace({ activeNav: "exp" });
    const disableBtn = await screen.findByRole("button", { name: /^停\s*用$/ });
    fireEvent.click(disableBtn);
    expect(disableSpy).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByRole("button", { name: "确认停用" }));
    await waitFor(() => expect(disableSpy).toHaveBeenCalledWith("E-12"));

    const undoBtn = await screen.findByRole("button", { name: "撤销" });
    fireEvent.click(undoBtn);
    await waitFor(() => expect(publishSpy).toHaveBeenCalledWith("E-12", {}));
  });

  it("collapses NewTaskModal advanced options by default and expands on demand", async () => {
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(buildOverview());
    vi.spyOn(aiTeamApi, "roles").mockResolvedValue(buildOverview().available_roles);

    renderWorkspace();
    fireEvent.click(await screen.findByRole("button", { name: "新建任务" }));

    const advToggle = await screen.findByRole("button", { name: /高级选项/ });
    expect(advToggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(advToggle);
    expect(advToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/参与 AI 角色及执行顺序/)).toBeInTheDocument();
  });
});
