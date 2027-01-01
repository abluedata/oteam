import { render } from "@testing-library/react";
import { ConfigProvider } from "antd";
import { MemoryRouter } from "react-router-dom";
import { vi } from "vitest";
import {
  aiTeamApi,
  type AiTeamOverview,
  type AiTeamTaskSummary,
} from "../../../../api/modules/octopBot";
import AiTeamWorkspace, {
  type AiTeamWorkspaceProps,
} from "../../AiTeamWorkspace";

export interface MockAuthUser {
  id: number;
  role: string;
  username: string;
  display_name: string;
  permissions: string[];
}

export function buildDefaultMockAuthUser(): MockAuthUser {
  return {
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
}

let currentMockAuthUser: MockAuthUser = buildDefaultMockAuthUser();

export function getMockAuthUser(): MockAuthUser {
  return currentMockAuthUser;
}

export function setMockAuthUser(user: MockAuthUser): void {
  currentMockAuthUser = user;
}

export function buildTaskSummary(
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

export function buildOverview(
  overrides?: Partial<AiTeamOverview>,
): AiTeamOverview {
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

export function renderWorkspace(props?: Partial<AiTeamWorkspaceProps>) {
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

export function resetAiTeamWorkspaceTestEnv(): void {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  setMockAuthUser(buildDefaultMockAuthUser());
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
      sop_run: ov.sop_run,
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
}
