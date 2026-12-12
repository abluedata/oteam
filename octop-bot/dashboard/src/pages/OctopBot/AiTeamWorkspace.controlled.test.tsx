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
import { aiTeamApi } from "../../api/modules/octopBot";
import AiTeamWorkspace from "./AiTeamWorkspace";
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
function show(path = "/team-tasks?new=controlled", groupId?: string) {
  const select = vi.fn();
  render(
    <MemoryRouter initialEntries={[path]}>
      <AiTeamWorkspace
        activeNav="tasks"
        taskDirectory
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

beforeEach(() => {
  resetAiTeamWorkspaceTestEnv();
  vi.spyOn(aiTeamApi, "overview").mockResolvedValue(buildOverview());
  vi.spyOn(transport, "request").mockResolvedValue({ target_id: "group a" });
});

it("preserves the direct creation link and starts a single agent in the team workspace", async () => {
  localStorage.setItem('oteam.teamTasks.last.[1,"ug_ai_team_default"]', "g2");
  const select = show();
  const dialog = within(await screen.findByRole("dialog"));
  expect(select).not.toHaveBeenCalled();
  const create = dialog.getByRole("button", { name: "controlledGoal.create" });
  expect(create).toBeDisabled();
  fireEvent.change(dialog.getByLabelText("controlledGoal.goal"), {
    target: { value: "  整理采购撤回规则  " },
  });
  fireEvent.click(create);
  await screen.findByText("/remote?target_id=group%20a");
  expect(transport.request).toHaveBeenCalledTimes(1);
  const [path, init] = vi.mocked(transport.request).mock.calls[0];
  expect(path).toBe("/organization/goals");
  expect(init?.method).toBe("POST");
  expect(JSON.parse(String(init?.body))).toMatchObject({
    team_id: "ug_ai_team_default",
    project_id: "default",
    command_id: expect.any(String),
    decider_id: 1,
    intent: {
      goal: "整理采购撤回规则",
      mode: "auto",
      agents: [],
      visibility: "workspace",
      allow_delegate: false,
      prototype_first: false,
    },
  });
});

it("opens from the directory, requires a fixed agent and limits a private goal to the owner", async () => {
  vi.mocked(aiTeamApi.overview).mockResolvedValue(
    buildOverview({ tasks: [], group: null }),
  );
  show("/team-tasks");
  fireEvent.click(
    await screen.findByRole("button", { name: "controlledGoal.new" }),
  );
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("controlledGoal.goal"), {
    target: { value: "撤回原型" },
  });
  const advanced = dialog.getByText("controlledGoal.options");
  expect(advanced.closest("details")).not.toHaveAttribute("open");
  fireEvent.click(advanced);
  fireEvent.click(dialog.getByRole("radio", { name: "controlledGoal.fixed" }));
  const create = dialog.getByRole("button", { name: "controlledGoal.create" });
  expect(create).toBeDisabled();
  fireEvent.mouseDown(
    dialog.getByRole("combobox", { name: "controlledGoal.agents" }),
  );
  fireEvent.click(await screen.findByText("执行 AI"));
  fireEvent.click(dialog.getByLabelText("controlledGoal.prototypeFirst"));
  fireEvent.change(dialog.getByLabelText("controlledGoal.decision"), {
    target: { value: "允许全量撤回？" },
  });
  const decider = dialog.getByLabelText("controlledGoal.decider");
  fireEvent.change(decider, { target: { value: "2" } });
  expect(decider).toHaveValue("2");
  fireEvent.change(dialog.getByLabelText("controlledGoal.visibility"), {
    target: { value: "private" },
  });
  expect(decider).toHaveValue("1");
  expect(decider).toBeDisabled();
  expect(create).toBeEnabled();
  fireEvent.click(create);
  await screen.findByText("/remote?target_id=group%20a");
  const [, init] = vi.mocked(transport.request).mock.calls[0];
  expect(JSON.parse(String(init?.body))).toMatchObject({
    decider_id: 1,
    intent: {
      mode: "fixed",
      agents: ["ai-executor"],
      visibility: "private",
      decision: "允许全量撤回？",
      prototype_first: true,
    },
  });
});

it("reuses the command on manual retry and keeps personal goals private", async () => {
  vi.mocked(aiTeamApi.overview).mockResolvedValue(
    buildOverview({ active_team_id: null, teams: [] }),
  );
  vi.mocked(transport.request).mockRejectedValueOnce(new Error("lost receipt"));
  show();
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByLabelText("controlledGoal.visibility")).toBeDisabled();
  fireEvent.change(dialog.getByLabelText("controlledGoal.goal"), {
    target: { value: "整理客户反馈" },
  });
  const create = dialog.getByRole("button", { name: "controlledGoal.create" });
  fireEvent.click(create);
  await screen.findByText("lost receipt");
  expect(transport.request).toHaveBeenCalledTimes(1);
  fireEvent.click(create);
  await screen.findByText("/remote?target_id=group%20a");
  const [first, second] = vi.mocked(transport.request).mock.calls;
  expect(first).toEqual(second);
  expect(JSON.parse(String(first[1]?.body))).toMatchObject({
    team_id: null,
    intent: { visibility: "private" },
  });
});

function controlledTask(owner: number) {
  const group = buildTaskSummary({ controlled: true, group_id: "goal-1" });
  vi.mocked(aiTeamApi.overview).mockResolvedValue(
    buildOverview({ group, tasks: [group] }),
  );
  vi.mocked(transport.request).mockResolvedValueOnce({
    group_id: group.group_id,
    owner_id: owner,
    project_id: "demo",
    revoked: false,
    plan: {
      decider: 2,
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
  });
  show("/team-tasks/goal-1", "goal-1");
}

it("shows the plan instead of the legacy composer and confirms owner revocation", async () => {
  controlledTask(1);
  await screen.findByText("验收采购计划原型");
  expect(transport.request).toHaveBeenCalledWith("/organization/goals/goal-1");
  expect(screen.getByText("prototype").closest("li")).toHaveTextContent("小张");
  expect(screen.getByText("execution").closest("li")).toHaveTextContent("小李");
  expect(screen.getByText("contract")).toBeVisible();
  expect(screen.getByText("controlledGoal.buildContract")).toBeVisible();
  expect(screen.getByText("verify")).toBeVisible();
  expect(aiTeamApi.subscribeTaskEvents).not.toHaveBeenCalled();
  expect(
    screen.queryByText("已完成第 2 版方案修订，补充了对账与退回验证说明。"),
  ).not.toBeInTheDocument();
  fireEvent.click(
    screen.getByRole("button", { name: "controlledGoal.revoke" }),
  );
  expect(transport.request).toHaveBeenCalledTimes(1);
  fireEvent.click(
    await screen.findByRole("button", { name: "controlledGoal.confirm" }),
  );
  await screen.findByText("controlledGoal.revoked");
  expect(transport.request).toHaveBeenLastCalledWith(
    "/organization/goals/goal-1/revoke",
    { method: "POST" },
  );
  expect(
    screen.queryByRole("button", { name: "controlledGoal.revoke" }),
  ).not.toBeInTheDocument();
});

it("offers a non-owner only the control link", async () => {
  controlledTask(2);
  const control = await screen.findByRole("button", {
    name: "controlledGoal.control",
  });
  expect(
    screen.queryByRole("button", { name: "controlledGoal.revoke" }),
  ).not.toBeInTheDocument();
  fireEvent.click(control);
  await waitFor(() =>
    expect(screen.getByText("/remote?target_id=goal-1")).toBeVisible(),
  );
});

it.each([true, false])(
  "only sends build_contract after explicit prototype opt-in, enabled=%s",
  async (enabled) => {
    show();
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.change(dialog.getByLabelText("controlledGoal.goal"), {
      target: { value: "采购撤回接口" },
    });
    fireEvent.click(dialog.getByText("controlledGoal.options"));
    const prototype = dialog.getByLabelText("controlledGoal.prototypeFirst");
    expect(
      dialog.queryByLabelText("controlledGoal.buildContract"),
    ).not.toBeInTheDocument();
    fireEvent.click(prototype);
    const check = dialog.getByLabelText("controlledGoal.buildContract");
    expect(check).not.toBeChecked();
    fireEvent.click(check);
    expect(
      dialog.queryByText("controlledGoal.textOnly"),
    ).not.toBeInTheDocument();
    if (!enabled) {
      fireEvent.click(prototype);
      expect(
        dialog.queryByLabelText("controlledGoal.buildContract"),
      ).not.toBeInTheDocument();
      fireEvent.click(prototype);
      expect(
        dialog.getByLabelText("controlledGoal.buildContract"),
      ).not.toBeChecked();
    }
    fireEvent.click(
      dialog.getByRole("button", { name: "controlledGoal.create" }),
    );
    await screen.findByText("/remote?target_id=group%20a");
    const [, init] = vi.mocked(transport.request).mock.calls[0];
    const { intent } = JSON.parse(String(init?.body));
    expect(intent.prototype_first).toBe(true);
    if (enabled) expect(intent.build_contract).toBe(true);
    else expect(intent).not.toHaveProperty("build_contract");
  },
);
