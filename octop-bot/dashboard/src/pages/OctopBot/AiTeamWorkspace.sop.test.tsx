import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import * as transport from "../../api/request";
import { ApiResponseError } from "../../api/responseError";
import { aiTeamApi, type AiTeamOverview } from "../../api/modules/octopBot";
import {
  aiTeamSopApi,
  type SopNodeReceipt,
  type SopSubDecision,
  type SopTemplate,
  type TaskSopRun,
} from "../../api/modules/octopBot/sop";
import { NewTaskModal } from "./modals/NewTaskModal";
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
vi.mock("../../hooks/useIsMobile", () => ({ useIsMobile: () => false }));
vi.mock("../../utils/desktopBridge", () => ({
  isDesktopShell: () => false,
  getDesktopBridge: () => null,
}));

beforeEach(resetAiTeamWorkspaceTestEnv);

function snapshot(
  step: "request" | "running" | "failed" | "signoff",
): AiTeamOverview {
  const manual = step === "request";
  const done = step === "signoff";
  const run: TaskSopRun = {
    run_id: "r1",
    run_rev: 7,
    deliverable_version: done ? 2 : 0,
    group_id: "g1",
    sop_id: "s1",
    sop_version_id: "sv1",
    sop_name: "团队标准流程",
    sop_version: 1,
    graph: {
      schema_version: 1,
      nodes: [
        {
          id: "a",
          kind: "human",
          name: "需求产出",
          role: "产品",
          x: 0,
          y: 0,
          decision_options: [],
        },
        {
          id: "b",
          kind: "agent",
          name: "专家执行",
          role: "工程专家",
          x: 300,
          y: 0,
        },
        {
          id: "c",
          kind: "human",
          name: "人工签收",
          role: "负责人",
          x: 600,
          y: 0,
          decision_options: [],
        },
      ],
      edges: [
        { id: "ab", type: "normal", from: "a", to: "b" },
        { id: "bc", type: "normal", from: "b", to: "c" },
      ],
    },
    node_states: {
      a: {
        node_id: "a",
        status: manual ? "waiting" : "done",
        attempt: manual ? 0 : 1,
      },
      b: {
        node_id: "b",
        status: manual ? "todo" : done ? "done" : step,
        attempt: manual ? 0 : 1,
      },
      c: { node_id: "c", status: done ? "waiting" : "todo", attempt: 0 },
    },
    rework_counts: {},
    max_rework_cycles: 3,
    active_node_id: manual ? "a" : done ? "c" : "b",
    status:
      step === "failed"
        ? "blocked"
        : step === "running"
        ? "running"
        : "awaiting_human",
    receipts_by_node: {},
    transitions: [],
    artifacts: [],
    signoff_node_id: "c",
    signoff_gate: {
      allowed: done,
      reason: "",
      blocking_node_ids: done ? [] : ["b"],
    },
    created_at: 1,
    updated_at: 1,
  };
  const group = buildTaskSummary({
    pipeline_stage: manual
      ? "error"
      : step === "running"
      ? "executing"
      : "awaiting_human",
    current_version: done ? 2 : 0,
    collaborators: [],
    sop_summary: {
      run_id: run.run_id,
      sop_id: run.sop_id,
      sop_name: run.sop_name,
      sop_version: run.sop_version,
      status: run.status,
      has_rework: false,
      blocked: step === "failed",
      blocking_reason: "",
      active_node_id: run.active_node_id,
      nodes: run.graph.nodes.map((n) => ({
        ...n,
        status: run.node_states[n.id].status,
      })),
    },
  });
  return buildOverview({
    sop_run: run,
    group,
    tasks: [group],
    group_messages: [],
    deliverable_versions: done ? buildOverview().deliverable_versions : [],
    human_requests: [],
    pending_collaborations: [],
  });
}

function taskTemplate(run: TaskSopRun): SopTemplate {
  return {
    sop_id: run.sop_id,
    name: run.sop_name,
    draft: run.graph,
    published_graph: run.graph,
    description: "",
    draft_revision: 1,
    published_version: 1,
    published_version_id: run.sop_version_id,
    enabled: true,
    used_count: 0,
    source_label: "",
    created_by: 1,
    created_at: 1,
    updated_at: 1,
  };
}

it.each(["prefill", "picker"])(
  "pins the %s SOP version without submitting ordinary roles or engine overrides",
  async (source) => {
    const ov = snapshot("request");
    const create = vi.spyOn(aiTeamApi, "createTask").mockResolvedValue(ov);
    const run = ov.sop_run!;
    const template = taskTemplate(run);
    const prefill = {
      sop_template_id: source === "prefill" ? run.sop_id : null,
      name: "新流程",
      goal: "核对交付物",
    };
    const modal = (published: SopTemplate) => (
      <NewTaskModal
        open
        currentUserId={1}
        users={ov.users}
        availableRoles={ov.available_roles}
        sopTemplates={[published]}
        prefill={prefill}
        onClose={vi.fn()}
        toast={vi.fn()}
      />
    );
    const { rerender } = render(modal(template));
    if (source === "picker") {
      fireEvent.mouseDown(
        screen.getByRole("combobox", { name: "套用团队 SOP 画布" }),
      );
      fireEvent.click(await screen.findByText(/团队标准流程 \(v1/));
    }
    rerender(
      modal({ ...template, published_version: 2, published_version_id: "sv2" }),
    );
    expect(
      within(screen.getByRole("dialog")).getByText(/团队标准流程 \(v1/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/参与的 AI 成员/)).toBeNull();
    expect(screen.getByDisplayValue("新流程")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "发布任务" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const [payload] = create.mock.calls[0];
    expect(payload.sop_template_id).toBe(run.sop_id);
    expect(payload.sop_version_id).toBe(run.sop_version_id);
    expect(payload).not.toHaveProperty("member_agent_ids");
    expect(payload).not.toHaveProperty("role_engines");
  },
);

it("opens the captured draft immediately even when the overview still lists only old templates", async () => {
  const ov = snapshot("signoff");
  const run = ov.sop_run!;
  run.status = "signed_off";
  ov.sop_templates = [taskTemplate(run)];
  vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);
  const captured = {
    ...taskTemplate(run),
    sop_id: "captured",
    name: "沉淀的标准流程",
    draft_revision: 6,
    published_version: 0,
    published_version_id: null,
    published_graph: null,
  };
  vi.spyOn(aiTeamSopApi, "captureFromTask").mockResolvedValue(captured);
  const get = vi
    .spyOn(aiTeamSopApi, "getTemplate")
    .mockRejectedValue(new Error("尚未同步"));
  const put = vi
    .spyOn(aiTeamSopApi, "updateDraft")
    .mockResolvedValue({ ...captured, draft_revision: 7 });
  vi.spyOn(aiTeamSopApi, "publishTemplate").mockResolvedValue({
    ...captured,
    published_version: 1,
    draft_revision: 7,
  });
  renderWorkspace({ urlGroupId: "g1" });
  fireEvent.click(
    (await screen.findAllByRole("button", { name: "沉淀到画布流程库" }))[0],
  );
  await screen.findByDisplayValue("需求产出");
  expect(get).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "保存并发布新版本" }));
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith(
      "captured",
      expect.objectContaining({
        name: captured.name,
        expected_revision: 6,
        graph: run.graph,
      }),
    ),
  );
});

it("requires a real output and keeps the draft when archiving wins the decision race", async () => {
  const ov = snapshot("request");
  ov.group!.goal = "补充导出权限需求";
  const run = ov.sop_run!;
  run.node_states.a.requires_output = true;
  const next = snapshot("running").sop_run!;
  run.graph.nodes[1] = {
    ...run.graph.nodes[1],
    kind: "human",
    name: "开发者确认",
    decision_options: [],
  };
  next.graph = run.graph;
  next.status = "awaiting_human";
  next.node_states.a.last_receipt_id = "a1";
  next.node_states.b.status = "waiting";
  next.node_states.b.input_node_ids = ["a"];
  next.receipts_by_node.a = [
    {
      group_id: run.group_id,
      run_id: run.run_id,
      node_id: "a",
      receipt_id: "a1",
      attempt: 1,
      node_kind: "human",
      passed: true,
      summary: "通过",
      checks: [],
      artifact_content: "按部门限制导出",
      created_at: 1,
    },
  ];
  const decide = vi
    .spyOn(aiTeamSopApi, "submitDecision")
    .mockRejectedValueOnce(
      new ApiResponseError(
        409,
        { code: "CONFLICT", message: "任务已归档，请先恢复后重试" },
        null,
      ),
    )
    .mockResolvedValueOnce(next);
  vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);
  vi.spyOn(aiTeamSopApi, "rerunFromNode").mockResolvedValue({
    ...run,
    node_states: {
      ...run.node_states,
      a: { ...run.node_states.a, attempt: 1 },
    },
    receipts_by_node: next.receipts_by_node,
  });
  renderWorkspace({ urlGroupId: "g1" });
  const box = () => screen.getByRole("textbox", { name: "需求产出" });
  const submit = () => screen.getByRole("button", { name: "提交产出" });
  await screen.findByTestId("task-sop-runtime-view");
  expect(screen.getByText("补充导出权限需求")).toBeVisible();
  expect(box()).toBeRequired();
  expect(submit()).toBeDisabled();
  fireEvent.change(box(), { target: { value: "  \n " } });
  fireEvent.click(submit());
  expect(decide).not.toHaveBeenCalled();
  fireEvent.change(box(), { target: { value: "  按部门限制导出  " } });
  fireEvent.click(screen.getByRole("tab", { name: /操作留痕/ }));
  fireEvent.click(screen.getByRole("tab", { name: "节点凭据与控制" }));
  fireEvent.click(screen.getByRole("button", { name: /开发者确认/ }));
  fireEvent.click(screen.getByRole("button", { name: /需求产出/ }));
  fireEvent.click(screen.getByRole("button", { name: "协同对话与交付物" }));
  fireEvent.click(screen.getByRole("button", { name: "SOP 运行态画布" }));
  expect(box()).toHaveValue("  按部门限制导出  ");
  fireEvent.click(submit());
  await screen.findByText("任务已归档，请先恢复后重试");
  expect(decide).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("textbox", { name: "人工产出或说明" })).toBeNull();
  expect(box()).toHaveValue("  按部门限制导出  ");
  fireEvent.click(submit());
  expect(decide).toHaveBeenLastCalledWith(
    "g1",
    "a",
    "通过",
    "按部门限制导出",
    "ug_ai_team_default",
  );
  expect(
    await screen.findByRole("textbox", { name: "人工产出或说明" }),
  ).toHaveValue("");
  expect(screen.getByText("按部门限制导出", { selector: "pre" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /需求产出/ }));
  fireEvent.click(await screen.findByRole("button", { name: "从此节点重跑" }));
  await waitFor(() => expect(box()).toHaveValue(""));
  expect(screen.queryByText("按部门限制导出", { selector: "pre" })).toBeNull();
});

function subflowReview() {
  const ov = snapshot("failed");
  const run = ov.sop_run!;
  run.status = "awaiting_human";
  run.graph.nodes[1] = { ...run.graph.nodes[1], kind: "sub", name: "发布复核" };
  const decision: SopSubDecision = {
    node_id: "b::inner::review",
    name: "审核发布范围",
    rule: "核对试用范围",
    decision_options: ["仅限内部", "全量开放"],
    is_signoff: false,
    requires_output: false,
    input_node_ids: [],
  };
  run.node_states.b = {
    node_id: "b",
    status: "waiting",
    attempt: 1,
    sub_decisions: [decision],
  };
  return { ov, run, decision };
}

it.each(["waiting", "failed"] as const)(
  "submits the active nested decision from a %s subflow and explicitly signs off its next output",
  async (status) => {
    const { ov, run, decision } = subflowReview();
    if (status === "failed") {
      ov.sop_run = {
        ...run,
        run_rev: 6,
        status: "blocked",
        node_states: {
          ...run.node_states,
          b: {
            node_id: "b",
            status: "failed",
            attempt: 1,
            summary: "子流程未通过",
          },
        },
      };
    }
    const input = "b::inner::draft";
    const signoff = {
      ...decision,
      node_id: "b::inner::accept",
      name: "确认发布",
      decision_options: [],
      is_signoff: true,
      input_node_ids: [input],
    };
    const review: TaskSopRun = {
      ...run,
      run_rev: 10,
      deliverable_version: 2,
      status: "awaiting_human",
      node_states: {
        ...run.node_states,
        b: {
          node_id: "b",
          status: "waiting",
          attempt: 1,
          sub_decisions: [signoff],
        },
      },
      receipts_by_node: {
        [input]: [1, 2].map((version) => ({
          node_id: input,
          node_kind: "agent",
          receipt_id: `draft-${version}`,
          run_id: run.run_id,
          group_id: run.group_id,
          attempt: version,
          deliverable_version: version,
          artifact_content: `发布说明 v${version}`,
          passed: true,
          summary: "已起草",
          created_at: 1,
          checks: [],
        })),
      },
    };
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);
    renderWorkspace({ urlGroupId: "g1" });
    if (status === "failed") {
      const rerun = vi
        .spyOn(aiTeamSopApi, "rerunFromNode")
        .mockResolvedValue(run);
      fireEvent.click(
        await screen.findByRole("button", { name: "从此节点重跑" }),
      );
      expect(rerun).toHaveBeenCalledWith("g1", "b", {}, "ug_ai_team_default");
    }
    await screen.findByText("子流程 · 审核发布范围");
    expect(screen.getByText("核对试用范围")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /执行此节点|从此节点重跑/ }),
    ).toBeNull();
    const request = vi
      .spyOn(transport, "request")
      .mockResolvedValueOnce(review)
      .mockResolvedValueOnce(snapshot("signoff").sop_run);
    const note = () => screen.getByRole("textbox", { name: "人工产出或说明" });
    fireEvent.change(note(), { target: { value: "  先在团队试用  " } });
    fireEvent.click(screen.getByRole("button", { name: "仅限内部" }));
    const accept = await screen.findByRole("button", {
      name: "确认签收子流程",
    });
    expect(request).toHaveBeenCalledTimes(1);
    const path = "/octop-bot/ai-team/tasks/g1/sop/nodes/b/";
    const [url, init] = request.mock.calls[0];
    expect(url).toBe(path + "execute");
    expect(JSON.parse(String(init?.body))).toEqual({
      team_id: "ug_ai_team_default",
      payload: {
        expected_run_rev: 7,
        expected_deliverable_version: 0,
        decisions: {
          "b::inner::review": { decision: "仅限内部", note: "先在团队试用" },
        },
      },
    });
    expect(screen.getByText("发布说明 v2")).toBeVisible();
    expect(screen.queryByText("发布说明 v1")).toBeNull();
    expect(note()).toHaveValue("");
    expect(
      screen.getByRole("button", { name: "确认签收 SOP 任务" }),
    ).toBeDisabled();
    fireEvent.change(note(), { target: { value: "已核对最终稿" } });
    fireEvent.click(accept);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "确认签收 SOP 任务" }),
      ).toBeEnabled(),
    );
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][0]).toBe(path + "execute");
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({
      team_id: "ug_ai_team_default",
      payload: {
        expected_run_rev: 10,
        expected_deliverable_version: 2,
        decisions: {
          "b::inner::accept": { decision: "签收", note: "已核对最终稿" },
        },
      },
    });
  },
);

it("requires a nested human output and keeps it when the run changes before submission", async () => {
  const { ov, decision } = subflowReview();
  decision.requires_output = true;
  decision.decision_options = [];
  vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);
  const execute = vi
    .spyOn(aiTeamSopApi, "executeNode")
    .mockRejectedValue(
      new ApiResponseError(
        409,
        { code: "CONFLICT", message: "流程已更新，请刷新后重新确认" },
        null,
      ),
    );
  renderWorkspace({ urlGroupId: "g1" });
  const output = await screen.findByRole("textbox", { name: decision.name });
  const submit = screen.getByRole("button", { name: "提交产出" });
  expect(output).toBeRequired();
  fireEvent.change(output, { target: { value: "  " } });
  expect(submit).toBeDisabled();
  fireEvent.change(output, { target: { value: "  研发组  " } });
  fireEvent.click(submit);
  await screen.findByText("流程已更新，请刷新后重新确认");
  expect(output).toHaveValue("  研发组  ");
  expect(execute).toHaveBeenCalledWith(
    "g1",
    "b",
    expect.objectContaining({
      decisions: { "b::inner::review": { decision: "通过", note: "研发组" } },
    }),
    "ug_ai_team_default",
  );
});

it("prevents a non-approver from signing a subflow through the list view", async () => {
  const { ov, decision } = subflowReview();
  ov.group!.approver_user_id = 2;
  decision.is_signoff = true;
  decision.decision_options = [];
  vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);
  renderWorkspace({ urlGroupId: "g1" });
  fireEvent.click(await screen.findByRole("button", { name: "清单视图" }));
  expect(
    screen.getByRole("button", { name: "仅任务验收人可签收子流程" }),
  ).toBeDisabled();
  expect(
    screen.queryByRole("button", { name: /执行此节点|确认签收子流程/ }),
  ).toBeNull();
});

it("shows only the active incoming receipts for human review", async () => {
  const ov = snapshot("request");
  const run = ov.sop_run!;
  run.graph.nodes.push(
    { ...run.graph.nodes[1], id: "d", name: "新专家节点", y: 250 },
    { ...run.graph.nodes[1], id: "e", name: "最终交付", x: 900 },
  );
  run.graph.nodes[0].name = "开发者确认";
  run.graph.nodes[2].name = "需求产出者检验";
  run.graph.edges.push(
    { id: "ad", type: "normal", from: "a", to: "d" },
    { id: "dc", type: "normal", from: "d", to: "c" },
    { id: "ce", type: "normal", from: "c", to: "e" },
  );
  run.node_states.a = { node_id: "a", status: "done", attempt: 1 };
  run.node_states.e = { node_id: "e", status: "todo", attempt: 0 };
  run.active_node_id = "c";
  run.signoff_node_id = "";
  run.node_states.b = {
    node_id: "b",
    status: "done",
    attempt: 2,
    last_receipt_id: "b2",
  };
  run.node_states.d = {
    node_id: "d",
    status: "done",
    attempt: 1,
    last_receipt_id: "d1",
  };
  run.node_states.c = {
    node_id: "c",
    status: "waiting",
    attempt: 1,
    input_node_ids: ["b", "d"],
  };
  const receipt = (id: string, text: string): SopNodeReceipt => ({
    group_id: run.group_id,
    run_id: run.run_id,
    node_id: id[0],
    receipt_id: id,
    attempt: Number(id[1]),
    node_kind: id[0] === "c" ? "human" : "agent",
    passed: true,
    summary: "通过",
    checks: [],
    artifact_content: text,
    created_at: 1,
  });
  run.receipts_by_node = {
    b: [receipt("b1", "旧版设计"), receipt("b2", "当前设计稿")],
    d: [receipt("d1", "本次校验报告")],
    c: [receipt("c1", "上轮确认意见")],
  };
  vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);
  renderWorkspace({ urlGroupId: "g1" });
  const panel = within(await screen.findByRole("complementary"));
  expect(panel.getByText("专家执行")).toBeVisible();
  expect(panel.getByText("当前设计稿")).toBeVisible();
  expect(panel.getByText("新专家节点")).toBeVisible();
  expect(panel.getByText("本次校验报告")).toBeVisible();
  expect(panel.queryByText(/旧版设计|上轮确认意见/)).toBeNull();
  expect(panel.getByRole("button", { name: /^通\s*过$/ })).toBeEnabled();
});

it("uses one SOP snapshot for manual submission, progress, engine failure, retry and signoff", async () => {
  let ov = snapshot("request");
  ov.sop_run!.graph.nodes[0].decision_options = ["通过", "补充说明"];
  vi.spyOn(aiTeamApi, "overview").mockImplementation(async () => ov);
  const decide = vi
    .spyOn(aiTeamSopApi, "submitDecision")
    .mockImplementation(async () => {
      ov = snapshot("running");
      return ov.sop_run!;
    });
  const retry = vi
    .spyOn(aiTeamSopApi, "rerunFromNode")
    .mockImplementation(async () => {
      ov = snapshot("running");
      return ov.sop_run!;
    });
  renderWorkspace({ urlGroupId: "g1" });
  const openProgress = async () => {
    fireEvent.click(
      await screen.findByRole("button", { name: "协同对话与交付物" }),
    );
    return screen.findByRole("group", { name: "SOP 协同进度" });
  };
  const returnToCanvas = () =>
    fireEvent.click(screen.getByRole("button", { name: "SOP 运行态画布" }));
  const update = async (step: "failed" | "signoff") => {
    ov = snapshot(step);
    const [, events] = vi
      .mocked(aiTeamApi.subscribeTaskEvents)
      .mock.calls.at(-1)!;
    await act(async () =>
      events.onEvent({
        type: "stage_changed",
        group_id: "g1",
        pipeline_stage: "awaiting_human",
      }),
    );
  };
  const progress = await openProgress();
  expect(progress).toHaveTextContent(
    /需求产出.*等待人工处理.*专家执行.*待触发.*人工签收/,
  );
  expect(progress).not.toHaveTextContent(
    /提出|规划 AI|执行 AI|检查 AI|待小李确认/,
  );
  expect(screen.queryByText("重试")).toBeNull();
  expect(screen.queryByPlaceholderText(/发送后将生成新版报告/)).toBeNull();
  returnToCanvas();
  expect(screen.getByRole("button", { name: "补充说明" })).toBeEnabled();
  fireEvent.change(screen.getByRole("textbox", { name: "人工产出或说明" }), {
    target: { value: "交付设计图" },
  });
  fireEvent.click(screen.getByRole("button", { name: /^通\s*过$/ }));
  await waitFor(() =>
    expect(decide).toHaveBeenCalledWith(
      "g1",
      "a",
      "通过",
      "交付设计图",
      "ug_ai_team_default",
    ),
  );
  const running = await openProgress();
  await waitFor(() =>
    expect(running).toHaveTextContent(/需求产出.*已通过.*专家执行.*运行中/),
  );
  expect(screen.queryByText(/暂停任务|AI 团队正在协同起草/)).toBeNull();
  await update("failed");
  expect(running).toHaveTextContent(/专家执行.*执行失败/);
  returnToCanvas();
  expect(screen.queryByText(/沿回退线打回/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "从此节点重跑" }));
  await waitFor(() =>
    expect(retry).toHaveBeenCalledWith("g1", "b", {}, "ug_ai_team_default"),
  );
  expect(await screen.findByText("运行中…")).toBeInTheDocument();
  await update("signoff");
  expect(screen.queryByRole("textbox", { name: "人工产出或说明" })).toBeNull();
  expect(
    screen.getByRole("button", { name: "确认签收 SOP 任务" }),
  ).toBeEnabled();
  const ready = await openProgress();
  expect(within(ready).getByText("人工签收").parentElement).toHaveAttribute(
    "aria-current",
    "step",
  );
  expect(screen.getByText("只读答疑 · 不重写报告")).toBeInTheDocument();
  expect(
    screen.queryByText(/验收并保存交付物|直接编辑|提交意见并改稿/),
  ).toBeNull();
});

it.each([
  ["check", "done"],
  ["preview", "done"],
  ["check", "overridden"],
] as const)(
  "revalidates a stale %s (%s) without restarting the downstream editor",
  async (kind, status) => {
    const ov = snapshot("signoff");
    const run = ov.sop_run!;
    run.graph.nodes[0] = { ...run.graph.nodes[0], kind, name: "交付复核" };
    run.node_states.a = { ...run.node_states.a, status, last_receipt_id: "a1" };
    const receipt: SopNodeReceipt = {
      receipt_id: "a1",
      group_id: run.group_id,
      run_id: run.run_id,
      node_id: "a",
      node_kind: kind,
      attempt: 1,
      deliverable_version: 1,
      passed: status === "done",
      summary: "初稿复核",
      checks: [],
      created_at: 1,
    };
    run.receipts_by_node.a = [receipt];
    const ready: TaskSopRun = {
      ...run,
      run_rev: run.run_rev + 1,
      node_states: {
        ...run.node_states,
        a: { node_id: "a", status: "done", attempt: 2, last_receipt_id: "a2" },
      },
      receipts_by_node: {
        a: [
          receipt,
          {
            ...receipt,
            receipt_id: "a2",
            attempt: 2,
            deliverable_version: 2,
            passed: true,
          },
        ],
      },
    };
    run.status = "blocked";
    run.active_node_id = "a";
    run.signoff_gate = {
      allowed: false,
      reason: "交付物已换版",
      blocking_node_ids: ["a"],
    };
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);
    const execute = vi
      .spyOn(aiTeamSopApi, "executeNode")
      .mockResolvedValue(ready);
    const rerun = vi
      .spyOn(aiTeamSopApi, "rerunFromNode")
      .mockResolvedValue(run);
    renderWorkspace({ urlGroupId: "g1" });
    await screen.findByTestId("task-sop-runtime-view");
    if (kind === "preview") {
      fireEvent.click(screen.getByRole("button", { name: "清单视图" }));
    }
    const sign = screen.getByRole("button", { name: "确认签收 SOP 任务" });
    expect(sign).toBeDisabled();
    expect(screen.queryByRole("button", { name: "从此节点重跑" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "复验当前版本" }));
    await waitFor(() => expect(sign).toBeEnabled());
    expect(execute).toHaveBeenCalledWith("g1", "a", {}, "ug_ai_team_default");
    expect(rerun).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /交付复核/ }));
    fireEvent.click(screen.getByRole("button", { name: "从此节点重跑" }));
    await waitFor(() =>
      expect(rerun).toHaveBeenCalledWith("g1", "a", {}, "ug_ai_team_default"),
    );
  },
);

it("confirms the latest high-risk version after parallel experts join at signoff", async () => {
  const ov = snapshot("signoff");
  const run = ov.sop_run!;
  run.graph.nodes[0] = {
    ...run.graph.nodes[1],
    id: "a",
    name: "专家复核",
    y: 250,
  };
  run.graph.edges[0] = { id: "ac", type: "normal", from: "a", to: "c" };
  run.node_states.c.input_node_ids = ["a", "b"];
  for (const [index, id] of ["a", "b"].entries()) {
    const receiptId = `${id}1`;
    run.node_states[id].last_receipt_id = receiptId;
    run.receipts_by_node[id] = [
      {
        receipt_id: receiptId,
        run_id: run.run_id,
        group_id: run.group_id,
        node_id: id,
        node_kind: "agent",
        attempt: 1,
        deliverable_version: index + 1,
        passed: true,
        summary: "通过",
        checks: [],
        artifact_content: `专家报告 v${index + 1}`,
        created_at: 1,
      },
    ];
  }
  ov.group!.execution_plan = { steps: [], has_high_risk: true };
  vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);
  const sign = vi
    .spyOn(aiTeamSopApi, "signoffRun")
    .mockResolvedValue({ ...run, status: "signed_off" });
  renderWorkspace({ urlGroupId: "g1" });
  fireEvent.click(await screen.findByRole("button", { name: /专家复核/ }));
  expect(screen.getByText("专家报告 v1")).toBeVisible();
  const accept = screen.getByRole("button", { name: "确认签收 SOP 任务" });
  expect(accept).toBeEnabled();
  fireEvent.click(accept);
  const modal = await screen.findByRole("dialog", {
    name: "确认签收高风险交付物",
  });
  expect(sign).not.toHaveBeenCalled();
  fireEvent.click(
    within(modal).getByRole("button", { name: "仅保存验收结果" }),
  );
  await waitFor(() =>
    expect(sign).toHaveBeenCalledWith("g1", "ug_ai_team_default", true, {
      expected_deliverable_version: 2,
      expected_run_rev: 7,
    }),
  );
});
