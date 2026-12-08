import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { ConfigProvider } from "antd";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invitesApi } from "../../api/modules/invites";
import { octopAgentsApi } from "../../api/modules/octopAgents";
import {
  aiTeamApi,
  type AiTeamCitationContext,
  type AiTeamOverview,
  type AiTeamTaskSummary,
} from "../../api/modules/octopBot";
import { userGroupsApi } from "../../api/modules/userGroups";
import AiTeamWorkspace from "./AiTeamWorkspace";
import {
  buildMarkdownDiffSummary,
  distillExperienceSentence,
  extractTaskTitle,
  taskStatusMeta,
} from "./aiTeamUtils";

let mockAuthUser = {
  id: 1,
  role: "admin",
  username: "xiaoli",
  display_name: "小李",
  permissions: [
    "chat",
    "octop_bot",
    "octop_bot_exp",
    "experts",
    "tasks",
    "token_usage",
    "channels",
    "user_groups",
    "users",
  ],
};

vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => mockAuthUser,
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

function buildTaskSummary(
  overrides?: Partial<AiTeamTaskSummary>,
): AiTeamTaskSummary {
  return {
    group_id: "g1",
    group_kind: "task",
    user_group_id: "ug_ai_team_default",
    creator_user_id: 1,
    creator_name: "小李",
    approver_user_id: 1,
    approver_name: "小李",
    owner_user_id: 1,
    owner_name: "小李",
    name: "客户 A 会员积分系统方案",
    project_id: "customer-a",
    goal: "为老客户设计积分兑换方案",
    pipeline_stage: "awaiting_human",
    pipeline_roles: [
      {
        agent_id: "role_arch",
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
    revision_count: 1,
    current_version: 2,
    collaborators: [
      {
        user_id: 2,
        user_name: "小张",
        role_title: "后端负责人",
        initial: "张",
        focus: "核对接口防重与高并发扣减",
        status: "pending",
        last_comment: "",
      },
      {
        user_id: 3,
        user_name: "陈敏",
        role_title: "质量负责人",
        initial: "陈",
        focus: "核对对账与退回验证",
        status: "confirmed",
        last_comment: "验收条件清晰",
      },
    ],
    conflict: null,
    execution: null,
    execution_plan: {
      has_high_risk: true,
      steps: [
        {
          id: "act_doc",
          label: "归档最新版方案并同步给所有参与人",
          risk: "low",
          reversible: true,
          status: "pending",
          risk_note: "可随时撤回",
        },
        {
          id: "act_external",
          label: "同步正式规则至外部业务配置中心",
          risk: "high",
          reversible: false,
          status: "pending",
          risk_note: "对外生效后不可自动撤回",
        },
      ],
    },
    applied_author_ids: [2, 3],
    referenced_rules_count: 2,
    ...overrides,
  };
}

function buildOverview(overrides?: Partial<AiTeamOverview>): AiTeamOverview {
  const g1 = buildTaskSummary();
  const g2 = buildTaskSummary({
    group_id: "g2",
    creator_user_id: 2,
    creator_name: "小张",
    approver_user_id: 3,
    approver_name: "陈敏",
    owner_user_id: 3,
    owner_name: "陈敏",
    name: "积分兑换接口联调说明",
    pipeline_stage: "awaiting_human",
    current_version: 1,
    collaborators: [
      {
        user_id: 1,
        user_name: "小李",
        role_title: "产品负责人",
        initial: "李",
        focus: "确认前台提示文案与兑换规则",
        status: "pending",
        last_comment: "",
      },
    ],
  });
  const g3 = buildTaskSummary({
    group_id: "g3",
    creator_user_id: 3,
    creator_name: "陈敏",
    approver_user_id: 3,
    approver_name: "陈敏",
    owner_user_id: 3,
    owner_name: "陈敏",
    name: "Q4 渠道复盘报告",
    pipeline_stage: "approved",
    current_version: 1,
    collaborators: [],
  });

  return {
    current_user: {
      id: 1,
      username: "xiaoli",
      display_name: "小李",
      job_title: "产品负责人",
      role_title: "产品负责人",
      responsibility: "负责用户场景、业务规则与上线范围确认",
      team_name: "产品研发团队",
      initial: "李",
      pending_count: 2,
    },
    active_team_id: "ug_ai_team_default",
    teams: [
      {
        team_id: "ug_ai_team_default",
        name: "产品研发团队",
        description: "核心产研协作团队",
        member_count: 3,
      },
    ],
    available_roles: [
      {
        agent_id: "role_arch",
        name: "规划 AI",
        description: "拆解需求与梳理团队要求",
        system_prompt: "你是规划 AI",
        default_model: "",
        owner_user_id: 1,
        is_shared: true,
        is_preset: false,
        color: "",
        icon_name: "",
      },
      {
        agent_id: "ai-executor",
        name: "执行 AI",
        description: "起草与修订方案正文",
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
        description: "核对遗漏并自动补齐",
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
    users: [
      {
        id: 1,
        username: "xiaoli",
        display_name: "小李",
        job_title: "产品负责人",
        role_title: "产品负责人",
        responsibility: "负责用户场景与上线范围确认",
        team_name: "产品研发团队",
        initial: "李",
      },
      {
        id: 2,
        username: "xiaozhang",
        display_name: "小张",
        job_title: "后端负责人",
        role_title: "后端负责人",
        responsibility: "负责接口防重与高并发扣减",
        team_name: "产品研发团队",
        initial: "张",
      },
      {
        id: 3,
        username: "chenmin",
        display_name: "陈敏",
        role_title: "质量负责人",
        job_title: "质量负责人",
        responsibility: "负责异常退回与对账验证",
        team_name: "产品研发团队",
        initial: "陈",
      },
    ],
    llm_config: {
      provider_name: "DeepSeek",
      base_url: "https://api.deepseek.com/v1",
      api_key: "",
      model: "deepseek-chat",
      enabled: false,
      has_api_key: false,
    },
    tasks: [g1, g2, g3],
    group: g1,
    group_messages: [
      {
        message_id: "m1",
        role: "assistant",
        agent_id: "ai-executor",
        slot: "stage-2:executor",
        sender_name: "执行 AI",
        text: "已完成第 2 版方案修订，补充了对账与退回验证说明。",
        time_label: "19:06",
      },
    ],
    group_citations: [
      {
        msg_pk: 402,
        citation_code: "#M-402",
        owner_name: "小张",
        quote_excerpt: "积分兑换必须防止重复扣减",
        requirement_id: "M-402",
        requirement_status: "active",
        requirement_version: 1,
      },
    ],
    stale_requirement_ids: [],
    human_requests: [
      {
        request_id: "hr-1",
        group_id: "g2",
        task_title: "积分兑换接口联调说明",
        from_user_id: 2,
        from_user_name: "小张",
        target_user_id: 1,
        target_user_name: "小李",
        target_role_title: "产品负责人",
        question: "优惠券与双倍积分活动能否同时叠加？",
        context: "关系到兑换结算金额计算顺序",
        options: ["不可叠加，优先抵扣优惠券", "允许同时叠加"],
        status: "pending",
        answer: "",
        time_label: "刚刚",
      },
    ],
    pending_collaborations: [g2],
    deliverable_versions: [
      {
        version: 2,
        title: "客户 A 会员积分系统方案",
        content_md: [
          "# 客户 A 会员积分系统方案",
          "",
          "必须遵循 #M-402 的防重保护要求。",
          "",
          "## 核心结算规则",
          "- **新增幂等校验**：同一请求单号 5 分钟内不重复扣减积分",
          "- 扣减失败时立即退回预占额度",
          "",
          "| 字段 | 说明 |",
          "| --- | --- |",
          "| request_id | 幂等单号 |",
        ].join("\n"),
        content_hash: "abcdef1234567890",
        page_summary: "第 2 版",
        input_doc_name: "访谈.md",
        author_label: "AI 结合陈敏意见修订",
        checker_verdict: "passed",
        checker_summary: "已核对核心流程",
        check_fixed: "已自动补齐：弱网连续点击下的前端禁用提示",
        check_attention: "请小张重点核对幂等单号有效期是否满足网关重试窗口",
        human_status: "pending",
        human_comment: "",
        citations: [],
        experiences: [{ exp_id: "E-12", version: 1, title: "对账与退回验证" }],
      },
      {
        version: 1,
        title: "客户 A 会员积分系统方案",
        content_md: [
          "# 客户 A 会员积分系统方案",
          "",
          "必须遵循 #M-402 的防重保护要求。",
          "",
          "## 核心结算规则",
          "- 直接扣减账户可用积分",
        ].join("\n"),
        content_hash: "1111222233334444",
        page_summary: "第 1 版",
        input_doc_name: "访谈.md",
        checker_verdict: "passed",
        checker_summary: "初稿完成",
        human_status: "rejected",
        human_comment: "补充幂等单号与失败退回说明",
        citations: [],
        experiences: [],
      },
    ],
    project_requirements: [
      {
        req_id: "M-402",
        project_id: "customer-a",
        source_thread_id: "th1",
        source_msg_pk: 402,
        title: "积分兑换防重保护",
        statement: "积分兑换必须防止重复扣减",
        status: "active",
        version: 1,
        confirmed_by: 2,
        confirmed_by_name: "小张",
        used_task_count: 2,
      },
    ],
    team_experiences: [
      {
        exp_id: "E-12",
        project_id: "customer-a",
        title: "对账与退回验证",
        applicable_when: "资金或积分变更",
        not_applicable_when: "纯展示页",
        action_steps: "资金或积分变更需列出对账与退回验证",
        source_group_id: "g1",
        source_revision_note: "v1->v2",
        status: "published",
        version: 1,
        reviewed_by_name: "陈敏",
        author_user_id: 3,
        author_name: "陈敏",
        used_task_count: 1,
      },
    ],
    ...overrides,
  };
}

function renderWorkspace(
  props?: Partial<React.ComponentProps<typeof AiTeamWorkspace>>,
) {
  return render(
    <ConfigProvider>
      <MemoryRouter>
        <AiTeamWorkspace
          activeNav="tasks"
          onChangeNav={vi.fn()}
          onOpenChat={vi.fn()}
          bots={[]}
          onOpenSearch={vi.fn()}
          onOpenCreateBot={vi.fn()}
          onOpenCreateManaged={vi.fn()}
          onOpenBotSettings={vi.fn()}
          onRefreshNativeWorkspace={vi.fn()}
          {...props}
        />
      </MemoryRouter>
    </ConfigProvider>,
  );
}

describe("AiTeamWorkspace intelligent organization flows & execution guardrails", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    mockAuthUser = {
      id: 1,
      role: "admin",
      username: "xiaoli",
      display_name: "小李",
      permissions: [
        "chat",
        "octop_bot",
        "octop_bot_exp",
        "experts",
        "tasks",
        "token_usage",
        "channels",
        "user_groups",
        "users",
      ],
    };
    vi.spyOn(aiTeamApi, "subscribeTaskEvents").mockImplementation(
      () => () => undefined,
    );
    vi.spyOn(aiTeamApi, "listTasks").mockImplementation(async () => {
      const ov = await aiTeamApi.overview();
      return {
        current_user: ov.current_user,
        active_team_id: ov.active_team_id,
        teams: ov.teams,
        demo_mode: ov.demo_mode,
        llm_config: ov.llm_config,
        tasks: ov.tasks,
        human_requests: ov.human_requests,
        pending_collaborations: ov.pending_collaborations,
      };
    });
    vi.spyOn(aiTeamApi, "taskDetail").mockImplementation(async (gid) => {
      const ov = await aiTeamApi.overview(gid);
      const grp =
        ov.group ??
        ov.tasks.find((t) => t.group_id === gid) ??
        buildTaskSummary({ group_id: gid });
      return {
        group: grp,
        group_messages: ov.group_messages,
        group_citations: ov.group_citations,
        stale_requirement_ids: ov.stale_requirement_ids,
        deliverable_versions: ov.deliverable_versions,
        team_experiences: ov.team_experiences,
        human_requests: (ov.human_requests ?? []).filter(
          (r) => r.group_id === grp.group_id,
        ),
      };
    });
  });

  it("maps all pipeline stages to 3 converged labels and builds structured Markdown diff blocks", () => {
    expect(taskStatusMeta("planning")).toEqual({
      label: "进行中",
      tone: "brand",
    });
    expect(taskStatusMeta("executing")).toEqual({
      label: "进行中",
      tone: "brand",
    });
    expect(taskStatusMeta("checking")).toEqual({
      label: "进行中",
      tone: "brand",
    });
    expect(taskStatusMeta("executing_actions")).toEqual({
      label: "进行中",
      tone: "brand",
    });
    expect(taskStatusMeta("need_info")).toEqual({
      label: "待处理",
      tone: "amber",
    });
    expect(taskStatusMeta("paused")).toEqual({
      label: "待处理",
      tone: "amber",
    });
    expect(taskStatusMeta("awaiting_human", buildTaskSummary())).toEqual({
      label: "待处理",
      tone: "amber",
    });
    expect(
      taskStatusMeta("awaiting_human", buildTaskSummary({ collaborators: [] })),
    ).toEqual({ label: "待处理", tone: "amber" });
    expect(taskStatusMeta("exec_countdown")).toEqual({
      label: "待处理",
      tone: "amber",
    });
    expect(taskStatusMeta("exec_stopped")).toEqual({
      label: "待处理",
      tone: "red",
    });
    expect(taskStatusMeta("approved")).toEqual({
      label: "已完成",
      tone: "green",
    });
    expect(taskStatusMeta("error")).toEqual({ label: "待处理", tone: "red" });
    expect(
      taskStatusMeta(
        "awaiting_human",
        buildTaskSummary({
          conflict: {
            id: "c1",
            topic: "规则分歧",
            sides: [],
            ai_suggestion: "",
            options: [],
          },
        }),
      ),
    ).toEqual({ label: "待处理", tone: "red" });

    const oldMd = [
      "# 标题",
      "",
      "## 第一节",
      "保持不变",
      "",
      "## 第二节",
      "- 旧规则",
    ].join("\n");
    const newMd = [
      "# 标题",
      "",
      "## 第一节",
      "保持不变",
      "",
      "## 第二节",
      "- 新规则",
      "- 新增补充项",
    ].join("\n");

    const fullDiff = buildMarkdownDiffSummary(oldMd, newMd, false);
    expect(fullDiff.addLines).toBeGreaterThanOrEqual(2);
    expect(fullDiff.delLines).toBeGreaterThanOrEqual(1);
    expect(
      fullDiff.segments.some((s) => s.kind === "add" && s.badge === "改为"),
    ).toBe(true);

    const changesOnly = buildMarkdownDiffSummary(oldMd, newMd, true);
    expect(
      changesOnly.segments.some(
        (s) => s.kind === "same" && s.markdown.includes("## 第二节"),
      ),
    ).toBe(true);
    expect(
      changesOnly.segments.some((s) => s.markdown.includes("保持不变")),
    ).toBe(false);
    expect(changesOnly.segments.some((s) => s.kind === "collapsed")).toBe(true);

    // Table diff preserves column headers inside modified row segments even in onlyChanges mode
    const oldTable = [
      "## 配额表",
      "| 字段 | 上限 |",
      "| --- | --- |",
      "| 单日兑换 | 2 |",
    ].join("\n");
    const newTable = [
      "## 配额表",
      "| 字段 | 上限 |",
      "| --- | --- |",
      "| 单日兑换 | 3 |",
    ].join("\n");
    const tblDiff = buildMarkdownDiffSummary(oldTable, newTable, true);
    expect(tblDiff.modBlocks).toBe(1);
    expect(tblDiff.addBlocks).toBe(0);
    expect(tblDiff.delBlocks).toBe(0);
    const modSeg = tblDiff.segments.find((s) => s.badge === "改为");
    expect(modSeg?.markdown).toContain("| 字段 | 上限 |");
    expect(modSeg?.markdown).toContain("| 单日兑换 | 3 |");

    // Full diff keeps table headers for unchanged middle rows (replace attachments, keep links & perms, append sampling)
    const oldMigrationTable = [
      "| 核对项 | 验收标准 |",
      "| --- | --- |",
      "| 附件 | 校验附件可下载 |",
      "| 链接 | 站内链接无 404 |",
      "| 权限 | 继承原有空间权限 |",
    ].join("\n");
    const newMigrationTable = [
      "| 核对项 | 验收标准 |",
      "| --- | --- |",
      "| 附件 | 校验附件可下载并记录异常附件清单 |",
      "| 链接 | 站内链接无 404 |",
      "| 权限 | 继承原有空间权限 |",
      "| 文档抽检 | 抽检五篇知识文档核对排版 |",
    ].join("\n");
    const fullTableDiff = buildMarkdownDiffSummary(
      oldMigrationTable,
      newMigrationTable,
      false,
    );
    expect(fullTableDiff.modBlocks).toBe(1);
    expect(fullTableDiff.addBlocks).toBe(1);
    expect(fullTableDiff.delBlocks).toBe(0);
    const middleSameSeg = fullTableDiff.segments.find(
      (s) => s.kind === "same" && s.markdown.includes("站内链接无 404"),
    );
    expect(middleSameSeg?.markdown).toContain("| 核对项 | 验收标准 |");
    expect(middleSameSeg?.markdown).toContain("| --- | --- |");
    expect(middleSameSeg?.markdown).toContain("| 链接 | 站内链接无 404 |");
    expect(middleSameSeg?.markdown).toContain("| 权限 | 继承原有空间权限 |");
    const addedSamplingSeg = fullTableDiff.segments.find(
      (s) => s.kind === "add" && s.badge === "新增",
    );
    expect(addedSamplingSeg?.markdown).toContain("| 核对项 | 验收标准 |");
    expect(addedSamplingSeg?.markdown).toContain("抽检五篇知识文档");

    expect(extractTaskTitle("请帮我设计一套老客户积分兑换方案。")).toContain(
      "一套老客户积分兑换方案",
    );
    expect(distillExperienceSentence("增加幂等校验")).toContain("增加幂等校验");
  });

  it("renders 3-section Organization Panorama, replies to decision request, confirms collaborator sign-off, and navigates into task detail", async () => {
    const ov = buildOverview();
    const ovSpy = vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);
    const replySpy = vi
      .spyOn(aiTeamApi, "replyHumanRequest")
      .mockResolvedValue({ request_id: "hr-1", status: "answered" });
    const collabSpy = vi
      .spyOn(aiTeamApi, "manageCollaborator")
      .mockResolvedValue({ ok: true, collaborators: [] });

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

  it("renders visual Markdown diff with formatted GFM tables, citation pills, and changes-only toggle", async () => {
    const richOv = buildOverview({
      deliverable_versions: [
        {
          version: 2,
          title: "富文本交付物",
          content_md: [
            "# 交付方案",
            "",
            "必须遵循 #M-402 的防重限制。",
            "",
            "| 字段 | 类型 |",
            "| --- | --- |",
            "| user_id | BIGINT |",
            "",
            "```sql",
            "-- code block #M-999 stays plain text",
            "SELECT * FROM users;",
            "```",
          ].join("\n"),
          content_hash: "abcdef1234567890",
          page_summary: "v2",
          input_doc_name: "访谈.md",
          checker_verdict: "passed",
          checker_summary: "ok",
          check_fixed: "已自动补齐：表结构索引说明",
          check_attention: "请后端确认字段类型",
          human_status: "pending",
          human_comment: "",
          citations: [],
          experiences: [],
        },
        {
          version: 1,
          title: "富文本交付物",
          content_md: "# 交付方案\n\n初版简述。",
          content_hash: "1111222233334444",
          page_summary: "v1",
          input_doc_name: "访谈.md",
          checker_verdict: "passed",
          checker_summary: "ok",
          human_status: "rejected",
          human_comment: "请补充数据库表结构",
          citations: [],
          experiences: [],
        },
      ],
    });
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(richOv);

    renderWorkspace({ urlGroupId: "g1" });

    // v2 defaults to visual Markdown diff mode ("对比改动")
    expect(await screen.findByText(/第 1 版 → 第 2 版/)).toBeInTheDocument();
    expect(screen.getByText(/检查 AI 已处理：/)).toBeInTheDocument();
    expect(document.querySelector("table")).not.toBeNull();
    expect(screen.getByText("BIGINT")).toBeInTheDocument();

    // Toggle 只看改动 -> 看完整对比
    fireEvent.click(screen.getByRole("button", { name: "只看改动" }));
    expect(
      screen.getByRole("button", { name: "看完整对比" }),
    ).toBeInTheDocument();

    // Switch to 查看全文 -> verify #M-402 is clickable button while #M-999 in SQL block is not
    fireEvent.click(screen.getByRole("button", { name: "查看全文" }));
    expect(screen.getByRole("button", { name: "#M-402" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "#M-999" })).toBeNull();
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
      .mockResolvedValue({ ok: true, collaborators: [] });
    const setApproverSpy = vi
      .spyOn(aiTeamApi, "setApprover")
      .mockResolvedValue({ group_id: "g1", approver_user_id: 3 });
    const resolveSpy = vi
      .spyOn(aiTeamApi, "resolveConflict")
      .mockResolvedValue(buildOverview());
    const askSpy = vi.spyOn(aiTeamApi, "createHumanRequest").mockResolvedValue({
      request_id: "hr-new",
      group_id: "g1",
      from_user_id: 1,
      from_user_name: "小李",
      target_user_id: 2,
      target_user_name: "小张",
      question: "网关超时时间是多少？",
      status: "pending",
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

  it("enforces all 3 post-approval AI execution interception layers and explicit error retry", async () => {
    // 1. Collaborator gate blocks premature self-approval when 小张 is still pending
    const unconfirmedOv = buildOverview();
    const ovSpy = vi
      .spyOn(aiTeamApi, "overview")
      .mockResolvedValue(unconfirmedOv);
    const approveSpy = vi
      .spyOn(aiTeamApi, "approveDeliverable")
      .mockResolvedValue({ version: 2, pipeline_stage: "exec_countdown" });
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
        },
      ],
    });
    ovSpy.mockResolvedValue(
      buildOverview({ tasks: [readyTask], group: readyTask }),
    );
    const view1 = renderWorkspace({ urlGroupId: "g1" });
    const readyApproveBtn = await screen.findByRole("button", {
      name: /确认并交给 AI 执行/,
    });
    expect(readyApproveBtn).toBeEnabled();
    fireEvent.click(readyApproveBtn);

    expect(await screen.findByText("确认交由 AI 执行")).toBeInTheDocument();
    expect(screen.getByText("高风险 · 不可自动撤回")).toBeInTheDocument();
    const confirmStartBtn = screen.getByRole("button", {
      name: "确认并开始（8 秒内可撤回）",
    });
    expect(confirmStartBtn).toBeDisabled();

    fireEvent.click(
      screen.getByLabelText("我已核对以上动作和影响范围，确认由 AI 执行"),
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
        countdown_left: 7,
        current_step_idx: 0,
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
      await screen.findByText(/秒后 AI 开始执行已批准的操作/),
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
        current_step_idx: 1,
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
        current_step_idx: 1,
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

  it("manages unified Team Rules, New Task modal without budget fields, updates member duties, streams SSE draft_delta, and guards IME Enter", async () => {
    const ov = buildOverview();
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);
    vi.spyOn(aiTeamApi, "roles").mockResolvedValue(ov.available_roles);
    const disableExpSpy = vi
      .spyOn(aiTeamApi, "disableExperience")
      .mockResolvedValue({ exp_id: "E-12", status: "disabled" });
    const publishExpSpy = vi
      .spyOn(aiTeamApi, "publishExperience")
      .mockResolvedValue({ ...ov.team_experiences[0], status: "published" });
    const dutySpy = vi
      .spyOn(aiTeamApi, "updateMemberDuty")
      .mockResolvedValue({ ok: true });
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
      .mockResolvedValue({});
    const postMsgSpy = vi.spyOn(aiTeamApi, "postTaskMessage");

    // 1. New Task modal has zero budget/circuit-breaker fields and collapsed advanced settings
    const boardView = renderWorkspace({ activeNav: "tasks" });
    fireEvent.click(
      (await screen.findAllByRole("button", { name: /新建任务/ }))[0],
    );
    expect(await screen.findByText("把一件事交给 AI 团队")).toBeInTheDocument();
    expect(screen.queryByText(/预算/)).not.toBeInTheDocument();
    expect(screen.queryByText(/熔断/)).not.toBeInTheDocument();

    const advToggle = screen.getByRole("button", { name: /可选设置/ });
    expect(advToggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(advToggle);
    expect(advToggle).toHaveAttribute("aria-expanded", "true");
    boardView.unmount();

    // 2. Unified Team Rules ("团队要求"): top-bar CTA + filter + 1-click disable + Undo toast
    const expView = renderWorkspace({ activeNav: "exp" });
    expect(
      await screen.findByRole("button", { name: /新增要求/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /新建任务/ }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "总结的经验" }));
    expect(screen.getByText("对账与退回验证")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "停用" }));
    await waitFor(() => expect(disableExpSpy).toHaveBeenCalledWith("E-12"));
    fireEvent.click(await screen.findByRole("button", { name: "撤销" }));
    await waitFor(() => expect(publishExpSpy).toHaveBeenCalledWith("E-12", {}));
    expView.unmount();

    // 3. Team modal duties + Role drawer + SSE draft_delta + IME guard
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

    // Team Management Modal: edit member duty & save + create team + invite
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

    // IME guard check on a non-working task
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

  it("enforces role-gated LLM error recovery, live collaborator sync on board & detail, URL task targeting, and full table diff rendering", async () => {
    // 1. Regular member (non-admin) sees guidance + Retry on error task, NO model edit button
    mockAuthUser = {
      id: 1,
      role: "user",
      username: "xuning",
      display_name: "许宁",
      permissions: ["experts", "tasks"],
    };
    const errorTask = buildTaskSummary({
      group_id: "g_err_user",
      name: "知识库迁移验收清单",
      pipeline_stage: "error",
      error_message: "尚未配置可用大模型",
      current_version: 0,
    });
    const retrySpy = vi
      .spyOn(aiTeamApi, "retryTask")
      .mockResolvedValue({ group_id: "g_err_user", async_running: true });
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
        checker_verdict: "passed",
        checker_summary: "ok",
        check_fixed: "",
        check_attention: "",
        human_status: "pending",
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
        checker_verdict: "passed",
        checker_summary: "ok",
        check_fixed: "",
        check_attention: "",
        human_status: "rejected",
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
      name: /确认并交给 AI 执行/,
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
      buildOverview({ tasks: [], group: null, deliverable_versions: [] }),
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
    const newTaskBtns = await screen.findAllByRole("button", {
      name: /新建任务/,
    });
    fireEvent.click(newTaskBtns[0]);
    const goalInput = await screen.findByPlaceholderText(/说说要做什么/);
    fireEvent.change(goalInput, { target: { value: "整理验收清单" } });
    fireEvent.click(screen.getByRole("button", { name: /交给 AI 团队/ }));
    await waitFor(() =>
      expect(onSelectTaskUrlSpy).toHaveBeenCalledWith("g_created_99"),
    );
    expect(onChangeNavSpy).not.toHaveBeenCalledWith("tasks");
  }, 15000);

  it("handles multi-table diffs, retained table rows before prose, standalone pipes, and borderless tables", () => {
    const oldMd = [
      "## 表一：附件核对",
      "| 核对项 | 标准 |",
      "| --- | --- |",
      "| 附件 | 可下载 |",
      "",
      "## 表二：发布审批",
      "| 环节 | 审批人 |",
      "| --- | --- |",
      "| 灰度 | 研发 |",
      "| 正式 | 负责人 |",
      "",
      "补充说明：保留一行正文",
      "",
      "纯文本 A | B 不属于表格",
    ].join("\n");

    const newMd = [
      "## 表一：附件核对",
      "| 核对项 | 标准 |",
      "| --- | --- |",
      "| 附件 | 可下载 |",
      "",
      "## 表二：发布审批",
      "| 环节 | 审批人 |",
      "| --- | --- |",
      "| 灰度 | 研发与测试 |",
      "| 正式 | 负责人 |",
      "",
      "补充说明：保留一行正文",
      "",
      "纯文本 A | B 已修改",
    ].join("\n");

    const fullDiff = buildMarkdownDiffSummary(oldMd, newMd, false);
    const secondTableChanged = fullDiff.segments.find(
      (s) => s.kind === "add" && s.markdown.includes("研发与测试"),
    );
    expect(secondTableChanged).toBeTruthy();
    expect(secondTableChanged?.markdown).toContain("| 环节 | 审批人 |");
    expect(secondTableChanged?.markdown).not.toContain("| 核对项 | 标准 |");

    const retainedSecondTableRow = fullDiff.segments.find(
      (s) => s.kind === "same" && s.markdown.includes("| 正式 | 负责人 |"),
    );
    expect(retainedSecondTableRow?.markdown).toContain("| 环节 | 审批人 |");
    expect(retainedSecondTableRow?.markdown).not.toContain("补充说明");

    const pipeProseChanged = fullDiff.segments.find(
      (s) => s.kind === "add" && s.markdown.includes("纯文本 A | B 已修改"),
    );
    expect(pipeProseChanged?.markdown).not.toContain("| 环节 | 审批人 |");

    // Borderless valid GFM table
    const oldBorderless = [
      "项目 | 状态",
      "--- | ---",
      "迁移 | 待办",
      "验收 | 保留",
    ].join("\n");
    const newBorderless = [
      "项目 | 状态",
      "--- | ---",
      "迁移 | 完成",
      "验收 | 保留",
    ].join("\n");
    const borderlessDiff = buildMarkdownDiffSummary(
      oldBorderless,
      newBorderless,
      false,
    );
    const retainedBorderless = borderlessDiff.segments.find(
      (s) => s.kind === "same" && s.markdown.includes("验收 | 保留"),
    );
    expect(retainedBorderless?.markdown).toContain("项目 | 状态\n--- | ---");
  });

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
    mockAuthUser = {
      id: 2,
      role: "user",
      username: "colleague",
      display_name: "同事乙",
      permissions: ["experts"],
    };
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

  it("restores active tour across routes, surfaces in-progress task CTA before first draft, and supports direct step jump & restart", async () => {
    const userId = mockAuthUser.id;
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

  it("renders live external engine tool progress, thinking snippet, and planning stage_delta without redundant refreshes", async () => {
    const planningTask = buildTaskSummary({
      group_id: "g_live",
      name: "Java 接口排查",
      pipeline_stage: "planning",
      current_version: 0,
    });
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({
        tasks: [planningTask],
        group: planningTask,
        deliverable_versions: [],
      }),
    );
    const detailSpy = vi.spyOn(aiTeamApi, "taskDetail").mockResolvedValue({
      group: planningTask,
      group_messages: [],
      group_citations: [],
      stale_requirement_ids: [],
      deliverable_versions: [],
      team_experiences: [],
    });
    let capturedOnEvent:
      | ((evt: Record<string, unknown>) => void)
      | undefined;
    vi.spyOn(aiTeamApi, "subscribeTaskEvents").mockImplementation(
      (_gid, cbs) => {
        capturedOnEvent = cbs.onEvent as (evt: Record<string, unknown>) => void;
        return () => undefined;
      },
    );

    const view = renderWorkspace({ activeNav: "tasks", urlGroupId: "g_live" });
    await waitFor(() =>
      expect(screen.getByText(/AI 团队正在协同起草/)).toBeInTheDocument(),
    );
    detailSpy.mockClear();

    capturedOnEvent?.({
      type: "engine_started",
      group_id: "g_live",
      runner: "antigravity",
      stage: "planning",
      role_name: "Chief",
    });
    capturedOnEvent?.({
      type: "thinking_progress",
      group_id: "g_live",
      stage: "planning",
      role_name: "Chief",
      text: "正在定位 yuncheng-boot-plus 后端 Controller 入口",
    });
    capturedOnEvent?.({
      type: "tool_progress",
      group_id: "g_live",
      stage: "planning",
      role_name: "Chief",
      call_id: "c1",
      title: "read_file: yuncheng-boot-plus/pom.xml",
      status: "running",
    });

    const liveBox = await screen.findByRole("status", {
      name: "实时执行动态",
    });
    expect(within(liveBox).getByText(/Chief · antigravity/)).toBeInTheDocument();
    expect(
      within(liveBox).getByText(/正在定位 yuncheng-boot-plus 后端 Controller 入口/),
    ).toBeInTheDocument();
    expect(
      within(liveBox).getByText("read_file: yuncheng-boot-plus/pom.xml"),
    ).toBeInTheDocument();
    expect(within(liveBox).getByText("进行中")).toBeInTheDocument();

    capturedOnEvent?.({
      type: "tool_finished",
      group_id: "g_live",
      stage: "planning",
      role_name: "Chief",
      call_id: "c1",
      title: "read_file: yuncheng-boot-plus/pom.xml",
      status: "completed",
    });
    expect(await within(liveBox).findByText("完成")).toBeInTheDocument();

    capturedOnEvent?.({
      type: "stage_delta",
      group_id: "g_live",
      stage: "planning",
      delta: "## 规划大纲\n1. 后端模块入口",
    });
    expect(await screen.findByText("规划大纲")).toBeInTheDocument();
    // High-frequency live activity events must NOT trigger redundant taskDetail fetches
    expect(detailSpy).not.toHaveBeenCalled();

    view.unmount();
  });

  it("guides pause before editing task AI roles while running, saves & resumes, and updates preset roles via team API", async () => {
    const runningGroup = buildTaskSummary({
      group_id: "g_roles_live",
      name: "运行中分工调整验证",
      pipeline_stage: "executing",
      current_version: 0,
      pipeline_roles: [
        { agent_id: "ai-planner", name: "规划 AI", role_slot: "planner", order: 1 },
        { agent_id: "ai-executor", name: "执行 AI", role_slot: "executor", order: 2 },
        { agent_id: "ai-checker", name: "检查 AI", role_slot: "checker", order: 3 },
      ],
    });
    const pausedGroup = {
      ...runningGroup,
      pipeline_stage: "paused" as const,
    };
    const updatedRolesGroup = {
      ...pausedGroup,
      pipeline_roles: [
        { agent_id: "ai-planner", name: "规划 AI", role_slot: "planner", order: 1 },
        { agent_id: "ai-executor", name: "执行 AI", role_slot: "executor", order: 2 },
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

    vi.spyOn(aiTeamApi, "overview").mockImplementation(async () => buildState());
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
      .mockResolvedValue({});

    const view = renderWorkspace({
      activeNav: "tasks",
      urlGroupId: "g_roles_live",
    });

    // Click "调整分工" while task is executing
    const editBtns = await screen.findAllByRole("button", { name: /调整分工/ });
    fireEvent.click(editBtns[0]);

    // Running banner & "暂停并调整" button appear; checkboxes are locked
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(/请先暂停再调整分工/),
    ).toBeInTheDocument();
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

  it("defaults to read-only Q&A after report generation, removes right-panel revise button, and supports adopting answer as revision", async () => {
    const taskWithReport = buildTaskSummary({
      group_id: "g_qa_report",
      name: "当前项目是否有 computer use 类似的功能",
      pipeline_stage: "awaiting_human",
      current_version: 1,
    });
    const reportVer = {
      version: 1,
      title: "当前项目是否有 computer use 类似的功能",
      content_md: "# 调研报告\n\n已具备浏览器和远程桌面基础能力。",
      content_hash: "h1",
      page_summary: "调研结论",
      input_doc_name: "任务输入资料.md",
      author_label: "执行 AI",
      checker_verdict: "passed" as const,
      check_fixed: "已核对核心流程与团队要求一致",
      check_attention: "",
      checker_summary: "",
      human_status: "pending" as const,
      human_comment: "",
      citations: [],
      experiences: [],
      time_label: "08:40",
    };
    const baseOv = buildOverview({
      tasks: [taskWithReport],
      group: taskWithReport,
      deliverable_versions: [reportVer],
      group_messages: [
        {
          message_id: "m_done",
          role: "assistant",
          agent_id: "ai-executor",
          slot: "stage-2:executor",
          sender_name: "执行 AI",
          sender_user_id: null,
          sender_role_title: "",
          text: "执行 AI已完成交付物正文。",
          time_label: "08:40",
        },
        {
          message_id: "m_qa_ans",
          role: "assistant",
          agent_id: "ai-executor",
          slot: "qa:answer",
          sender_name: "执行 AI",
          sender_user_id: null,
          sender_role_title: "",
          text: "主要还差通用桌面视觉坐标点击闭环。",
          time_label: "08:41",
        },
      ],
    });

    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(baseOv);
    vi.spyOn(aiTeamApi, "taskDetail").mockResolvedValue({
      group: taskWithReport,
      group_messages: baseOv.group_messages,
      group_citations: [],
      stale_requirement_ids: [],
      deliverable_versions: [reportVer],
      team_experiences: [],
      human_requests: [],
    });

    let capturedOnEvent: ((evt: any) => void) | null = null;
    vi.spyOn(aiTeamApi, "subscribeTaskEvents").mockImplementation(
      (_gid, handlers) => {
        capturedOnEvent = handlers.onEvent;
        return () => {};
      },
    );
    const askSpy = vi
      .spyOn(aiTeamApi, "askTaskQuestion")
      .mockResolvedValue({ qa_running: true });
    const postSpy = vi
      .spyOn(aiTeamApi, "postTaskMessage")
      .mockResolvedValue({ async_running: true });
    const rejectSpy = vi
      .spyOn(aiTeamApi, "rejectDeliverable")
      .mockResolvedValue({
        group_id: "g_qa_report",
        running: true,
        pipeline_stage: "planning",
      } as any);

    const view = renderWorkspace({
      activeNav: "tasks",
      urlGroupId: "g_qa_report",
    });

    // Right panel has NO "提修改意见" button; only left mode switch carries it
    await screen.findByText("只读答疑 · 未改报告");
    const reviseButtons = screen.getAllByRole("button", { name: /提修改意见/ });
    expect(reviseButtons).toHaveLength(1);
    expect(reviseButtons[0]).toHaveAttribute("aria-pressed", "false");

    // Left composer defaults to "向 AI 提问"
    const askModeBtn = screen.getByRole("button", { name: /向 AI 提问/ });
    expect(askModeBtn).toHaveAttribute("aria-pressed", "true");
    const input = screen.getByPlaceholderText(/围绕第 1 版报告向 AI 提问/);
    fireEvent.change(input, { target: { value: "远程桌面具体在哪个模块？" } });
    fireEvent.click(screen.getByRole("button", { name: /^提问$/ }));

    await waitFor(() =>
      expect(askSpy).toHaveBeenCalledWith("g_qa_report", {
        text: "远程桌面具体在哪个模块？",
        version: 1,
        attachment_name: null,
        attachment_content: null,
      }),
    );
    expect(postSpy).not.toHaveBeenCalled();

    // SSE qa_delta renders live answer, qa_finished clears streaming state
    act(() => {
      capturedOnEvent?.({
        type: "qa_delta",
        group_id: "g_qa_report",
        agent_id: "ai-executor",
        role_name: "执行 AI",
        delta: "在 bridge 模块实现。",
      });
    });
    expect(await screen.findByText(/在 bridge 模块实现/)).toBeInTheDocument();
    act(() => {
      capturedOnEvent?.({
        type: "qa_finished",
        group_id: "g_qa_report",
      });
    });

    // Clicking "按此修改报告" on a Q&A answer calls rejectDeliverable for v1
    fireEvent.click(await screen.findByRole("button", { name: /按此修改报告/ }));
    await waitFor(() =>
      expect(rejectSpy).toHaveBeenCalledWith(
        "g_qa_report",
        1,
        expect.stringContaining("主要还差通用桌面视觉坐标点击闭环"),
      ),
    );

    // Switching left composer to "提修改意见" dispatches postTaskMessage
    fireEvent.click(reviseButtons[0]);
    expect(reviseButtons[0]).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(input, { target: { value: "请补充安全权限章节" } });
    fireEvent.click(screen.getByRole("button", { name: /提交意见并改稿/ }));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith("g_qa_report", {
        text: "请补充安全权限章节",
        attachment_name: null,
        attachment_content: null,
      }),
    );

    view.unmount();
  });
});
