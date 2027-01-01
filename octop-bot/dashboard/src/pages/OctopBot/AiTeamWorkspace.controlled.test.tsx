import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import * as transport from "../../api/request";
import type { Target, Snapshot } from "../../api/modules/remote/types";
import { aiTeamApi } from "../../api/modules/octopBot";
import AiTeamWorkspace from "./AiTeamWorkspace";
import { ControlledGoalDetail } from "./workspace/ControlledGoalDetail";
import {
  buildOverview,
  buildTaskSummary,
  getMockAuthUser,
  resetAiTeamWorkspaceTestEnv,
} from "./workspace/__tests__/aiTeamWorkspaceTestFixtures";

vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => getMockAuthUser(),
}));
vi.mock("../../context/AgentContext", () => ({
  useAgent: () => ({ agents: [], refresh: vi.fn() }),
}));
vi.mock("../../hooks/useIsMobile", () => ({ useIsMobile: () => false }));

function Location() {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
}

function show(path = "/octop-bot?new=controlled", groupId?: string) {
  const select = vi.fn();
  render(
    <MemoryRouter initialEntries={[path]}>
      <AiTeamWorkspace
        activeNav="tasks"
        taskDirectory={false}
        urlGroupId={groupId}
        onSelectTaskUrl={select}
        onChangeNav={vi.fn()}
        bots={[]}
        onOpenSearch={vi.fn()}
        onOpenCreateBot={vi.fn()}
        onOpenCreateManaged={vi.fn()}
        onOpenBotSettings={vi.fn()}
        onRefreshNativeWorkspace={vi.fn()}
      />
      <Location />
    </MemoryRouter>,
  );
  return select;
}

async function defaultRequest(path: string) {
  if (path === "/organization/goals") return { target_id: "group a" };
  if (path === "/remote/targets") return { items: [] };
  throw new Error("Unexpected request: " + path);
}

beforeEach(() => {
  resetAiTeamWorkspaceTestEnv();
  vi.spyOn(aiTeamApi, "overview").mockResolvedValue(buildOverview());
  vi.spyOn(aiTeamApi, "roles").mockResolvedValue(
    buildOverview().available_roles,
  );
  vi.spyOn(transport, "request").mockImplementation(defaultRequest);
});

it("opens the unified publish modal with controlled mode ON via ?new=controlled and submits a goal", async () => {
  localStorage.setItem('oteam.teamTasks.last.[1,"ug_ai_team_default"]', "g2");
  const select = show();
  const dialog = within(await screen.findByRole("dialog"));
  expect(select).not.toHaveBeenCalled();
  expect(dialog.getByRole("switch", { name: "关键步骤需审批" })).toBeChecked();

  const goalInput = dialog.getByPlaceholderText(/说说要做什么/);
  fireEvent.change(goalInput, { target: { value: "  整理采购撤回规则  " } });
  fireEvent.click(dialog.getByRole("button", { name: /发布任务/ }));

  await waitFor(() =>
    expect(transport.request).toHaveBeenCalledWith(
      "/organization/goals",
      expect.objectContaining({ method: "POST" }),
    ),
  );
  await waitFor(() => expect(select).toHaveBeenCalledWith("group a"));
  expect(screen.getByRole("status")).not.toHaveTextContent("/remote");
  const call = vi
    .mocked(transport.request)
    .mock.calls.find(([path]) => path === "/organization/goals");
  expect(call).toBeTruthy();
  expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({
    team_id: "ug_ai_team_default",
    project_id: "default",
    command_id: expect.any(String),
    decider_id: 1,
    intent: {
      goal: "整理采购撤回规则",
      allow_delegate: true,
      independent_inputs: false,
      independent_review: true,
      mode: "auto",
      agents: [],
      visibility: "workspace",
      prototype_first: true,
    },
  });
});

it("defaults controlled switch OFF from board publish button and validates fixed agents when toggled ON", async () => {
  vi.mocked(aiTeamApi.overview).mockResolvedValue(
    buildOverview({ tasks: [], group: null }),
  );
  show("/octop-bot");
  fireEvent.click(
    (await screen.findAllByRole("button", { name: /发布任务/ }))[0],
  );
  const dialog = within(await screen.findByRole("dialog"));
  const toggle = dialog.getByRole("switch", { name: "关键步骤需审批" });
  expect(toggle).not.toBeChecked();

  fireEvent.click(toggle);
  expect(toggle).toBeChecked();
  fireEvent.change(dialog.getByPlaceholderText(/说说要做什么/), {
    target: { value: "撤回原型" },
  });
  fireEvent.click(dialog.getByRole("radio", { name: "controlledGoal.fixed" }));
  fireEvent.click(dialog.getByRole("button", { name: /发布任务/ }));

  await screen.findByText("controlledGoal.required");
  expect(
    vi
      .mocked(transport.request)
      .mock.calls.filter(([path]) => path === "/organization/goals"),
  ).toHaveLength(0);
});

it("reuses command_id on manual retry and keeps personal goals private", async () => {
  vi.mocked(aiTeamApi.overview).mockResolvedValue(
    buildOverview({ active_team_id: null, teams: [] }),
  );
  vi.mocked(transport.request).mockImplementation(async (path) => {
    if (path === "/organization/goals") throw new Error("lost receipt");
    return defaultRequest(path);
  });
  show();
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByPlaceholderText(/说说要做什么/), {
    target: { value: "整理客户反馈" },
  });
  const submit = dialog.getByRole("button", { name: /发布任务/ });
  fireEvent.click(submit);
  await screen.findByText("lost receipt");

  vi.mocked(transport.request).mockImplementation(defaultRequest);
  fireEvent.click(submit);
  await waitFor(() =>
    expect(
      vi
        .mocked(transport.request)
        .mock.calls.filter(([path]) => path === "/organization/goals"),
    ).toHaveLength(2),
  );
  const goalCalls = vi
    .mocked(transport.request)
    .mock.calls.filter(([path]) => path === "/organization/goals");
  expect(goalCalls[0]).toEqual(goalCalls[1]);
  expect(JSON.parse(String(goalCalls[0][1]?.body))).toMatchObject({
    team_id: null,
    intent: { visibility: "private" },
  });
});

function controlledTask(owner: number) {
  const group = buildTaskSummary({ controlled: true, group_id: "goal-1" });
  vi.mocked(aiTeamApi.overview).mockResolvedValue(
    buildOverview({ group, tasks: [group] }),
  );
  const decider = owner === 1 ? 2 : 1;
  const target = {
    target_type: "team_task",
    target_id: group.group_id,
    title: "验收采购计划原型",
    run_id: "run-1",
    status: "waiting",
    capabilities:
      owner === 1
        ? ["append", "pause", "stop", "reply", "authorize_execution"]
        : [
            "reply",
            "confirm_prototype",
            "confirm_decision",
            "accept_delivery",
            "reject",
          ],
  } satisfies Target;
  const snapshot: Snapshot = {
    ...target,
    stream_id: "stream-1",
    epoch: 1,
    through_seq: 1,
    generation: 1,
    requirements_version: 1,
    pending: [
      {
        pending_id: "prototype-1",
        kind: "prototype",
        seat_id: "decider",
        assignee_id: decider,
        requirements_version: 1,
        revision: 1,
        summary: "确认采购原型",
        expires_at: 0,
      },
    ],
    steps: [],
    appends: [],
    messages: [],
  };
  const goal = {
    group_id: group.group_id,
    owner_id: owner,
    project_id: "demo",
    revoked: false,
    plan: {
      decider,
      visibility: "task",
      intent: {
        goal: "验收采购计划原型",
        mode: "hybrid",
        prototype_first: true,
        build_contract: true,
        source_ids: [],
        action_budget: 16,
      },
      nodes: [
        {
          node_id: "prototype",
          kind: "Human",
          action: "prototype",
          children: [],
        },
        {
          node_id: "execution",
          kind: "Human",
          action: "execution",
          children: [],
        },
        { node_id: "contract", kind: "Tool", action: "contract", children: [] },
        {
          node_id: "handover",
          kind: "Workflow",
          action: "handover",
          children: [
            {
              node_id: "verify",
              kind: "Condition",
              action: "verify",
              children: [],
            },
          ],
        },
      ],
    },
  };
  vi.mocked(transport.request).mockImplementation(async (path) => {
    if (path === "/organization/goals/goal-1") return goal;
    if (path === "/remote/targets") return { items: [target] };
    if (path.startsWith("/remote/runs/run-1?")) return snapshot;
    if (path.startsWith("/remote/runs/run-1/events?")) return { events: [] };
    if (path === "/organization/goals/goal-1/revoke")
      return { target_id: group.group_id };
    throw new Error("Unexpected request: " + path);
  });
  show("/team-tasks/goal-1", "goal-1");
}

it("describes the actual workspace copy and expert stages in a private task drawer", async () => {
  vi.mocked(transport.request).mockResolvedValueOnce({
    group_id: "private-task",
    project_id: "xiao-o",
    owner_id: 1,
    plan: {
      personal_chat: true,
      workspace_grant: { name: "项目目录" },
      experts: [{ agent_id: "qa", name: "质量专家" }],
      decider: 1,
      visibility: "private",
      intent: { goal: "复核说明", mode: "auto", source_ids: [] },
      nodes: ["decompose", "draft-0", "synthesis"].map((node_id) => ({
        node_id,
        kind: "Agent",
        action: "draft",
        agent: node_id === "draft-0" ? "qa" : "ai-planner",
        children: [],
      })),
    },
  });
  render(
    <MemoryRouter>
      <ControlledGoalDetail groupId="private-task" overview={buildOverview()} />
    </MemoryRouter>,
  );
  await screen.findByText("复核说明");
  expect(
    screen.getByText("chat.publishTask.execution.breakdownHint"),
  ).toBeVisible();
  expect(screen.queryByText("controlledGoal.textOnly")).toBeNull();
  expect(screen.queryByText("teamTaskDirectory.board")).toBeNull();
  expect(screen.queryByText("xiao-o")).toBeNull();
  expect(screen.getByText("拆解任务")).toBeVisible();
  expect(screen.getByText("质量专家")).toBeVisible();
  expect(screen.getByText("汇总结果")).toBeVisible();
});

it("shows a single named private assignment without planning stages", async () => {
  vi.mocked(transport.request).mockResolvedValueOnce({
    group_id: "private-task",
    project_id: "xiao-o",
    owner_id: 1,
    plan: {
      personal_chat: true,
      strategy: "single",
      workspace_grant: { name: "项目目录" },
      experts: [{ agent_id: "dev", name: "工程专家" }],
      decider: 1,
      visibility: "private",
      intent: { goal: "实现功能并测试", mode: "auto", source_ids: [] },
      nodes: [
        {
          node_id: "draft-0",
          kind: "Agent",
          action: "draft",
          agent: "dev",
          children: [],
        },
      ],
    },
  });
  render(
    <MemoryRouter>
      <ControlledGoalDetail groupId="private-task" overview={buildOverview()} />
    </MemoryRouter>,
  );
  expect(await screen.findByText("独立执行")).toBeVisible();
  expect(screen.getByText("工程专家")).toBeVisible();
  expect(screen.queryByText("拆解任务")).toBeNull();
  expect(screen.queryByText("汇总结果")).toBeNull();
});

it("shows the plan instead of the legacy composer and confirms owner revocation", async () => {
  controlledTask(1);
  await screen.findByText("验收采购计划原型");
  expect(transport.request).toHaveBeenCalledWith("/organization/goals/goal-1");
  expect(screen.getByText("prototype").closest("li")).toHaveTextContent("小张");
  expect(screen.getByText("execution").closest("li")).toHaveTextContent("小李");
  expect(screen.getByText("contract")).toBeVisible();
  expect(screen.getByText("controlledGoal.buildContract")).toBeVisible();
  expect(screen.getByText("verify")).toBeVisible();
  await waitFor(() => {
    expect(
      screen.getByRole("button", { name: "remote.action.pause" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "remote.action.stop" }),
    ).toBeEnabled();
  });
  expect(aiTeamApi.subscribeTaskEvents).not.toHaveBeenCalled();
  expect(
    screen.queryByText("已完成第 2 版方案修订，补充了对账与退回验证说明。"),
  ).not.toBeInTheDocument();
  fireEvent.click(
    screen.getByRole("button", { name: "controlledGoal.revoke" }),
  );
  expect(transport.request).not.toHaveBeenCalledWith(
    "/organization/goals/goal-1/revoke",
    expect.anything(),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "controlledGoal.confirm" }),
  );
  await screen.findByText("controlledGoal.revoked");
  expect(
    screen.queryByRole("button", { name: "remote.action.pause" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "remote.action.stop" }),
  ).not.toBeInTheDocument();
  expect(transport.request).toHaveBeenCalledWith(
    "/organization/goals/goal-1/revoke",
    { method: "POST" },
  );
  expect(
    screen.queryByRole("button", { name: "controlledGoal.revoke" }),
  ).not.toBeInTheDocument();
});

it("keeps non-owner controls in-place without jumping to /remote and hides revocation", async () => {
  controlledTask(2);
  await screen.findByText("验收采购计划原型");
  const controls = within(await screen.findByTestId("goal-inline-controls"));
  expect(
    await controls.findByRole("button", {
      name: "remote.action.confirm_prototype",
    }),
  ).toBeEnabled();
  expect(
    controls.getByRole("button", { name: "remote.action.reject" }),
  ).toBeEnabled();
  expect(
    screen.queryByRole("button", { name: "remote.action.stop" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "controlledGoal.control" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "controlledGoal.revoke" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("status")).not.toHaveTextContent("/remote");
});

it("slims down personal task governance drawer when compactGovernance is enabled", async () => {
  vi.mocked(transport.request).mockResolvedValueOnce({
    group_id: "private-task",
    project_id: "xiao-o",
    owner_id: 1,
    name: "跨仓库联调开发",
    plan: {
      personal_chat: true,
      strategy: "single",
      workspace_grant: { name: "ai-team" },
      experts: [{ agent_id: "dev", name: "工程专家" }],
      decider: 1,
      visibility: "private",
      intent: {
        goal: "很长的目标正文不需要在治理面板重复铺开",
        mode: "auto",
        source_ids: [],
        action_budget: 16,
      },
      nodes: [
        {
          node_id: "draft-0",
          kind: "Agent",
          action: "draft",
          agent: "dev",
          children: [],
        },
      ],
    },
  });
  render(
    <MemoryRouter>
      <ControlledGoalDetail
        inDrawer
        compactGovernance
        groupId="private-task"
        overview={buildOverview()}
      />
    </MemoryRouter>,
  );
  expect(await screen.findByTestId("compact-governance-summary")).toBeVisible();
  expect(screen.getByText(/ai-team/)).toBeVisible();
  expect(screen.getByText("工程专家")).toBeVisible();
  expect(
    screen.queryByText("很长的目标正文不需要在治理面板重复铺开"),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText("chat.publishTask.execution.progress"),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "controlledGoal.control" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "controlledGoal.revoke" }),
  ).toBeVisible();
});

it.each([true, false])(
  "only sends build_contract after explicit prototype opt-in, enabled=%s",
  async (enabled) => {
    show();
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.change(dialog.getByPlaceholderText(/说说要做什么/), {
      target: { value: "采购撤回接口" },
    });
    const prototype = dialog.getByLabelText("controlledGoal.prototypeFirst");
    expect(prototype).toBeChecked();
    const check = dialog.getByLabelText("controlledGoal.buildContract");
    expect(check).not.toBeChecked();
    if (enabled) {
      fireEvent.click(check);
      expect(check).toBeChecked();
    } else {
      fireEvent.click(check);
      fireEvent.click(prototype);
      expect(
        dialog.queryByLabelText("controlledGoal.buildContract"),
      ).not.toBeInTheDocument();
      fireEvent.click(prototype);
      expect(
        dialog.getByLabelText("controlledGoal.buildContract"),
      ).not.toBeChecked();
    }
    fireEvent.click(dialog.getByRole("button", { name: /发布任务/ }));
    await waitFor(() =>
      expect(transport.request).toHaveBeenCalledWith(
        "/organization/goals",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const call = vi
      .mocked(transport.request)
      .mock.calls.find(([path]) => path === "/organization/goals");
    const { intent } = JSON.parse(String(call?.[1]?.body));
    expect(intent.prototype_first).toBe(true);
    if (enabled) expect(intent.build_contract).toBe(true);
    else expect(intent).not.toHaveProperty("build_contract");
  },
);
