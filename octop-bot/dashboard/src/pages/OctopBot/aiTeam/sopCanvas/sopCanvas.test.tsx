import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as transport from "../../../../api/request";
import { octopSettingsApi } from "../../../../api/modules/settings";
import {
  aiTeamSopApi,
  type SopAiEditSuggestion,
  type SopTemplate,
  type TaskSopRun,
} from "../../../../api/modules/octopBot/sop";
import {
  computeAutoLayout,
  computeEdgeGeometry,
  createBlankSopGraph,
  studioHistoryReducer,
  validateSopGraphClient,
} from "./sopCanvasGeometry";
import { SopStudioView, type SopStudioViewProps } from "./SopStudioView";
import { SopTemplatesSection } from "./SopTemplatesSection";
import { TaskSopRuntimeView } from "./TaskSopRuntimeView";
import { TaskBoardView } from "../TaskBoardView";

const SAMPLE_TEMPLATE: SopTemplate = {
  sop_id: "sop_bugfix",
  user_group_id: "team_1",
  name: "研发缺陷修复与回归",
  description: "专家修复 -> 自动回归 -> 人工签收",
  draft: createBlankSopGraph(),
  draft_revision: 2,
  published_version: 1,
  published_version_id: "ver_1",
  published_graph: createBlankSopGraph(),
  enabled: true,
  used_count: 3,
  source_label: "团队预置",
  created_by: 1,
  created_at: 1735400000,
  updated_at: 1735400000,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function studio(overrides: Partial<SopStudioViewProps> = {}) {
  return (
    <SopStudioView
      templates={[SAMPLE_TEMPLATE]}
      initialSopId={SAMPLE_TEMPLATE.sop_id}
      activeTeamId="team_1"
      roleOptions={[{ name: "工程专家", agent_id: "ai-executor" }]}
      onBack={vi.fn()}
      onTemplatesChanged={vi.fn().mockResolvedValue(undefined)}
      onLaunchWithSop={vi.fn()}
      toast={vi.fn()}
      {...overrides}
    />
  );
}

const suggestion: SopAiEditSuggestion = {
  base_revision: 2,
  summary: "预览建议",
  operations: [],
  preview_graph: createBlankSopGraph(),
  validation: { valid: true, errors: [], warnings: [] },
};

function preview() {
  fireEvent.click(screen.getByRole("button", { name: /\+ 安全审计与回退环/ }));
}

async function save() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "保存并发布新版本" }));
  });
}

function buildBlockedRun(): TaskSopRun {
  const graph = createBlankSopGraph();
  return {
    run_id: "run_1",
    run_rev: 8,
    deliverable_version: 3,
    group_id: "group_1",
    sop_id: "sop_bugfix",
    sop_version_id: "ver_1",
    sop_name: "研发缺陷修复与回归",
    sop_version: 1,
    graph,
    node_states: {
      sn1: {
        node_id: "sn1",
        status: "done",
        attempt: 1,
        role: "工程专家",
        summary: "已提交初版修复",
      },
      sn2: {
        node_id: "sn2",
        status: "failed",
        last_receipt_id: "rcpt_1",
        attempt: 1,
        role: "系统校验",
        exit_code: 1,
        summary: "越权导出校验失败",
      },
      sn3: {
        node_id: "sn3",
        status: "todo",
        attempt: 0,
        role: "负责人",
        summary: "等待前置通过",
      },
    },
    rework_counts: {},
    max_rework_cycles: 3,
    active_node_id: "sn2",
    status: "blocked",
    receipts_by_node: {
      sn2: [
        {
          receipt_id: "rcpt_1",
          deliverable_version: 3,
          run_id: "run_1",
          group_id: "group_1",
          node_id: "sn2",
          attempt: 1,
          node_kind: "check",
          check_id: "deliverable_quality",
          exit_code: 1,
          passed: false,
          summary: "1 项断言失败",
          checks: [
            {
              item: "成员数据隔离",
              expect: "2 笔",
              actual: "4 笔（越权）",
              pass: false,
            },
          ],
          artifact_title: "校验报告 v1",
          artifact_content: "exit_code=1",
          created_at: 1735400100,
        },
      ],
    },
    transitions: [
      {
        transition_id: "tr_1",
        run_id: "run_1",
        group_id: "group_1",
        action: "fail",
        from_node_id: "sn2",
        actor_name: "系统校验",
        reason: "exit 1 阻断签收",
        created_at: 1735400100,
      },
    ],
    artifacts: [],
    signoff_node_id: "sn3",
    signoff_gate: {
      allowed: false,
      reason: "自动检查节点「系统自动校验」未通过 (exit 1)，已锁住签收门禁",
      blocking_node_ids: ["sn2"],
    },
    created_at: 1735400000,
    updated_at: 1735400100,
  };
}

describe("SOP Canvas Geometry, Validation & Undo/Redo", () => {
  it("computes normal Bezier and bottom-arc rework edge paths", () => {
    const normal = computeEdgeGeometry(
      { x: 40, y: 100 },
      { x: 380, y: 100 },
      "normal",
    );
    const rework = computeEdgeGeometry(
      { x: 380, y: 100 },
      { x: 40, y: 100 },
      "rework",
    );
    expect(normal.path).toMatch(/^M /);
    expect(rework.labelY).toBeGreaterThan(238);
  });

  it("rejects forward cycles, non-upstream rework edges, and self-referencing subflows", () => {
    const valid = validateSopGraphClient(createBlankSopGraph(), "sop_1");
    expect(valid.valid).toBe(true);

    const cyclic = createBlankSopGraph();
    cyclic.edges.push({
      id: "bad_cyc",
      from: "sn3",
      to: "sn1",
      type: "normal",
      label: "非法环",
    });
    expect(
      validateSopGraphClient(cyclic, "sop_1").errors.some(
        (e) => e.code === "forward_cycle",
      ),
    ).toBe(true);

    const badRework = createBlankSopGraph();
    badRework.edges.push({
      id: "bad_rw",
      from: "sn1",
      to: "sn3",
      type: "rework",
      label: "向下游回退",
    });
    expect(
      validateSopGraphClient(badRework, "sop_1").errors.some(
        (e) => e.code === "rework_not_upstream",
      ),
    ).toBe(true);

    const selfSub = createBlankSopGraph();
    selfSub.nodes.push({
      id: "sub1",
      name: "自引用子流程",
      kind: "sub",
      role: "子流程",
      sub_sop_id: "sop_1",
      x: 900,
      y: 108,
    });
    expect(
      validateSopGraphClient(selfSub, "sop_1").errors.some(
        (e) => e.code === "subflow_self_cycle",
      ),
    ).toBe(true);
  });

  it("supports undo and redo cleanly through studioHistoryReducer", () => {
    const initial = createBlankSopGraph();
    let state = studioHistoryReducer(
      { past: [], present: initial, future: [], dirty: false },
      { type: "RESET", graph: initial, dirty: false },
    );
    const laidOut = computeAutoLayout({
      ...initial,
      nodes: [
        ...initial.nodes,
        {
          id: "sn4",
          name: "预览构建",
          kind: "preview",
          role: "工程专家",
          x: 960,
          y: 108,
        },
      ],
    });
    state = studioHistoryReducer(state, { type: "COMMIT", graph: laidOut });
    expect(state.present.nodes).toHaveLength(4);
    expect(state.past).toHaveLength(1);

    state = studioHistoryReducer(state, { type: "UNDO" });
    expect(state.present.nodes).toHaveLength(3);
    expect(state.future).toHaveLength(1);

    state = studioHistoryReducer(state, { type: "REDO" });
    expect(state.present.nodes).toHaveLength(4);
  });
});

describe("SOP Studio & Runtime Views", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(octopSettingsApi, "timezone").mockResolvedValue({
      timezone: "UTC",
    });
  });

  function renderRuntime(run: TaskSopRun, highRisk = false) {
    const onRunUpdated = vi.fn();
    const toast = vi.fn();
    const view = (snapshot: TaskSopRun) => (
      <TaskSopRuntimeView
        groupId={snapshot.group_id}
        taskTitle="订单导出修复"
        decisionDrafts={{}}
        onChangeDecisionDraft={vi.fn()}
        highRisk={highRisk}
        isTaskOwner
        isTaskApprover
        activeTeamId="team_1"
        roleOptions={[{ name: "工程专家", agent_id: "ai-executor" }]}
        run={snapshot}
        onRunUpdated={onRunUpdated}
        onEditTemplate={vi.fn()}
        onCapturedTemplate={vi.fn()}
        toast={toast}
      />
    );
    const { rerender } = render(view(run));
    const signoff = () =>
      screen.getByRole("button", { name: /确认签收 SOP 任务/ });
    return {
      signoff,
      onRunUpdated,
      toast,
      update: (next: TaskSopRun) => rerender(view(next)),
    };
  }

  function renderRework(run: TaskSopRun) {
    const view = renderRuntime(run);
    expect(view.signoff()).toBeDisabled();
    expect(screen.getByText(/第 1 轮 · exit 1/)).toBeVisible();
    fireEvent.click(
      screen.getByRole("button", { name: /沿回退线打回修复并复验/ }),
    );
    return view;
  }

  function buildReadyRun() {
    const run = buildBlockedRun();
    run.status = "awaiting_human";
    run.active_node_id = "sn3";
    run.node_states.sn2 = {
      ...run.node_states.sn2,
      status: "done",
      summary: "检查通过",
      exit_code: 0,
    };
    run.node_states.sn3.status = "waiting";
    run.signoff_gate = { allowed: true, reason: "", blocking_node_ids: [] };
    const [receipt] = run.receipts_by_node.sn2;
    receipt.passed = true;
    receipt.exit_code = 0;
    receipt.summary = "检查通过";
    receipt.artifact_content = "exit_code=0";
    receipt.checks[0] = { ...receipt.checks[0], pass: true, actual: "2 笔" };
    return run;
  }

  it.each([false, true])(
    "signs the versions reviewed at first click (high risk: %s)",
    async (highRisk) => {
      const run = buildReadyRun();
      const request = vi
        .spyOn(transport, "request")
        .mockResolvedValue({ ...run, status: "signed_off" });
      const { signoff, update, onRunUpdated } = renderRuntime(run, highRisk);
      fireEvent.click(signoff());
      if (highRisk) {
        await screen.findByRole("dialog", { name: "确认签收高风险交付物" });
        update({ ...run, run_rev: 9, deliverable_version: 4 });
        fireEvent.click(screen.getByRole("button", { name: "仅保存验收结果" }));
      }
      await waitFor(() => expect(onRunUpdated).toHaveBeenCalledTimes(1));
      const [path, init] = request.mock.calls[0];
      expect(init?.method).toBe("POST");
      const url = new URL(path, "http://localhost");
      expect(url.pathname).toBe("/octop-bot/ai-team/tasks/group_1/sop/signoff");
      expect(Object.fromEntries(url.searchParams)).toEqual({
        team_id: "team_1",
        expected_deliverable_version: "3",
        expected_run_rev: "8",
        ...(highRisk ? { confirmed_high_risk: "true" } : {}),
      });
    },
  );

  it("revokes signoff and labels the previous check after a code binding change", () => {
    const ready = buildReadyRun();
    const { signoff, update } = renderRuntime(ready);
    expect(signoff()).toBeEnabled();
    update({
      ...ready,
      run_rev: ready.run_rev + 1,
      status: "blocked",
      active_node_id: "sn2",
      node_states: {
        ...ready.node_states,
        sn2: { node_id: "sn2", status: "waiting", attempt: 1 },
        sn3: { node_id: "sn3", status: "todo", attempt: 0 },
      },
      signoff_gate: {
        allowed: false,
        reason: "系统自动校验尚未完成",
        blocking_node_ids: ["sn2", "sn3"],
      },
    });
    expect(signoff()).toBeDisabled();
    expect(screen.getByText(/历史凭据，不能用于本次签收/)).toBeVisible();
    expect(screen.getByText(/第 1 轮 · exit 0/)).toBeVisible();
    expect(screen.getByRole("button", { name: "执行此节点" })).toBeEnabled();
  });

  it("keeps the reviewed failure pinned while a newer attempt fails", async () => {
    const run = buildBlockedRun();
    const request = vi
      .spyOn(transport, "request")
      .mockRejectedValue(new Error("流程已更新，请刷新后重试"));
    const { update, toast, onRunUpdated, signoff } = renderRuntime(run);
    fireEvent.click(screen.getByRole("button", { name: "写理由例外放行" }));
    fireEvent.change(await screen.findByPlaceholderText(/具体放行理由/), {
      target: { value: "已人工复核第三版" },
    });
    const next = buildBlockedRun();
    next.deliverable_version = 4;
    next.run_rev = 11;
    next.node_states.sn2.last_receipt_id = "rcpt_2";
    next.receipts_by_node.sn2.push({
      ...next.receipts_by_node.sn2[0],
      receipt_id: "rcpt_2",
      attempt: 2,
      deliverable_version: 4,
    });
    update(next);
    fireEvent.click(screen.getByRole("button", { name: "确认例外放行" }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith("流程已更新，请刷新后重试", "error"),
    );
    const [path, init] = request.mock.calls[0];
    expect(path).toBe(
      "/octop-bot/ai-team/tasks/group_1/sop/nodes/sn2/override",
    );
    expect(JSON.parse(String(init?.body))).toEqual({
      team_id: "team_1",
      reason: "已人工复核第三版",
      action: "pass",
      expected_receipt_id: "rcpt_1",
      expected_deliverable_version: 3,
      expected_run_rev: 8,
    });
    expect(onRunUpdated).not.toHaveBeenCalled();
    expect(signoff()).toBeDisabled();
  });

  it("offers a rerun instead of an override for an outdated failure", () => {
    renderRuntime({ ...buildBlockedRun(), deliverable_version: 4 });
    expect(screen.queryByRole("button", { name: "写理由例外放行" })).toBeNull();
    expect(screen.getByRole("button", { name: "从此节点重跑" })).toBeEnabled();
  });

  it("submits the chosen rework edge and hides exhausted choices", async () => {
    const run = buildBlockedRun();
    run.graph.edges.push(
      {
        id: "second",
        from: "sn2",
        to: "sn1",
        type: "rework",
        label: "补充数据",
        max_traversals: 2,
      },
      {
        id: "spent",
        from: "sn2",
        to: "sn1",
        type: "rework",
        label: "耗尽路径",
        max_traversals: 1,
      },
    );
    run.rework_counts = { second: 1, spent: 1 };
    const request = vi.spyOn(transport, "request").mockResolvedValue(run);
    const { update, onRunUpdated } = renderRuntime(run);
    expect(screen.queryByRole("button", { name: /打回.*耗尽路径/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: /打回.*失败打回修复/ }),
    ).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: /打回.*补充数据/ }));
    await waitFor(() => expect(onRunUpdated).toHaveBeenCalledOnce());
    expect(JSON.parse(String(request.mock.calls[0][1]?.body)).edge_id).toBe(
      "second",
    );
    update({ ...run, rework_counts: { se3: 3, second: 2, spent: 1 } });
    expect(screen.queryByRole("button", { name: /打回.*复验/ })).toBeNull();
  });

  it("keeps signoff locked after the server queues a repair until the new check passes", async () => {
    const blocked = buildBlockedRun();
    const running: TaskSopRun = {
      ...blocked,
      active_node_id: "sn1",
      status: "running",
      rework_counts: { se3: 1 },
      node_states: {
        ...blocked.node_states,
        sn1: {
          node_id: "sn1",
          status: "running",
          attempt: 1,
          role: "工程专家",
        },
        sn2: { node_id: "sn2", status: "todo", attempt: 1, role: "系统校验" },
      },
      signoff_gate: {
        allowed: false,
        reason: "专家正在修复",
        blocking_node_ids: ["sn1", "sn2", "sn3"],
      },
    };
    const request = vi.spyOn(transport, "request").mockResolvedValue(running);
    const { signoff, onRunUpdated, toast, update } = renderRework(blocked);
    await waitFor(() => expect(onRunUpdated).toHaveBeenCalledWith(running));
    expect(request).toHaveBeenCalledExactlyOnceWith(
      "/octop-bot/ai-team/tasks/group_1/sop/nodes/sn2/rework",
      expect.objectContaining({ method: "POST" }),
    );
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({
      team_id: "team_1",
      edge_id: "se3",
      reason: expect.stringMatching(/打回/),
      auto_recheck: true,
      fix_payload: {},
    });
    expect(toast).toHaveBeenCalledWith("已提交打回修复与复验", "success");
    update(running);
    expect(signoff()).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: /沿回退线打回修复并复验/ }),
    ).toBeNull();
    const [first] = blocked.receipts_by_node.sn2;
    update({
      ...running,
      status: "awaiting_human",
      active_node_id: "sn3",
      node_states: {
        sn1: {
          ...blocked.node_states.sn1,
          attempt: 2,
          summary: "已提交补充修复",
        },
        sn2: {
          ...blocked.node_states.sn2,
          status: "done",
          attempt: 2,
          exit_code: 0,
          summary: "复验 1/1 通过",
        },
        sn3: {
          ...blocked.node_states.sn3,
          status: "waiting",
          summary: "等待验收",
        },
      },
      receipts_by_node: {
        sn2: [
          first,
          {
            ...first,
            receipt_id: "rcpt_2",
            attempt: 2,
            passed: true,
            exit_code: 0,
            summary: "复验通过",
            checks: [{ ...first.checks[0], pass: true, actual: "2 笔" }],
            artifact_content: "exit_code=0",
          },
        ],
      },
      signoff_gate: { allowed: true, reason: "", blocking_node_ids: [] },
    });
    expect(signoff()).toBeEnabled();
  });

  it("reports a blocked recheck as a failure and keeps signoff locked", async () => {
    const blocked = buildBlockedRun();
    const failed = buildBlockedRun();
    failed.rework_counts = { se3: 1 };
    failed.node_states.sn2.summary = "第二轮复验仍未通过";
    failed.node_states.sn2.attempt = 2;
    failed.receipts_by_node.sn2.push({
      ...failed.receipts_by_node.sn2[0],
      receipt_id: "rcpt_2",
      attempt: 2,
      summary: "第二轮复验仍未通过",
    });
    vi.spyOn(transport, "request").mockResolvedValue(failed);
    const { signoff, onRunUpdated, toast, update } = renderRework(blocked);
    await waitFor(() => expect(onRunUpdated).toHaveBeenCalledWith(failed));
    expect(toast).toHaveBeenCalledExactlyOnceWith(
      "第二轮复验仍未通过",
      "error",
    );
    update(failed);
    expect(screen.getByText(/第 2 轮 · exit 1/)).toBeVisible();
    expect(signoff()).toBeDisabled();
  });

  it("keeps the original evidence and allows retry on a rejected repair request", async () => {
    vi.spyOn(transport, "request").mockRejectedValue(
      new Error("流程已更新，请刷新后重试"),
    );
    const { signoff, onRunUpdated, toast } = renderRework(buildBlockedRun());
    await waitFor(() =>
      expect(toast).toHaveBeenCalledExactlyOnceWith(
        "流程已更新，请刷新后重试",
        "error",
      ),
    );
    expect(onRunUpdated).not.toHaveBeenCalled();
    expect(signoff()).toBeDisabled();
    expect(screen.getByText(/第 1 轮 · exit 1/)).toBeVisible();
    expect(
      screen.getByRole("button", { name: /沿回退线打回修复并复验/ }),
    ).toBeEnabled();
  });

  it("binds the selected expert id when changing who retries a failed agent", async () => {
    const run = buildBlockedRun();
    run.active_node_id = "sn1";
    run.node_states.sn1.status = "failed";
    run.node_states.sn2.status = "todo";
    const assign = vi
      .spyOn(aiTeamSopApi, "assignExpert")
      .mockResolvedValue(run);
    render(
      <TaskSopRuntimeView
        groupId={run.group_id}
        taskTitle="验证执行引擎"
        decisionDrafts={{}}
        onChangeDecisionDraft={vi.fn()}
        isTaskOwner
        isTaskApprover
        activeTeamId="team_1"
        roleOptions={[{ name: "接口专家", agent_id: "expert-api" }]}
        run={run}
        onRunUpdated={vi.fn()}
        onEditTemplate={vi.fn()}
        onCapturedTemplate={vi.fn()}
        toast={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "调整专家" }));
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "负责专家" }));
    fireEvent.click(await screen.findByText("接口专家"));
    fireEvent.click(screen.getByRole("button", { name: "确认调整" }));
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith(
        "group_1",
        "sn1",
        "接口专家",
        "expert-api",
        "team_1",
      ),
    );
  });

  it("withholds writes until the requested template arrives and ignores a late fetch or list refresh", async () => {
    const pending = deferred<SopTemplate>();
    vi.spyOn(aiTeamSopApi, "getTemplate").mockReturnValue(pending.promise);
    const { rerender } = render(studio({ templates: [] }));
    expect(screen.getByRole("status")).toHaveTextContent("正在加载");
    expect(
      screen.queryByRole("button", { name: /保存|安全审计与回退环/ }),
    ).toBeNull();
    rerender(studio());
    fireEvent.change(await screen.findByDisplayValue("专家执行产出"), {
      target: { value: "保留本地修改" },
    });
    await act(async () => pending.resolve(SAMPLE_TEMPLATE));
    rerender(studio({ templates: [{ ...SAMPLE_TEMPLATE }] }));
    expect(screen.getByDisplayValue("保留本地修改")).toBeVisible();
  });

  it("retries with the revision returned by PUT even when publishing fails", async () => {
    const toast = vi.fn();
    const put = vi
      .spyOn(aiTeamSopApi, "updateDraft")
      .mockResolvedValue({ ...SAMPLE_TEMPLATE, draft_revision: 3 });
    vi.spyOn(aiTeamSopApi, "publishTemplate").mockRejectedValue(
      new Error("发布失败"),
    );
    render(studio({ toast }));
    await save();
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith("发布失败", "error"),
    );
    await save();
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    expect(put.mock.calls.map(([, body]) => body.expected_revision)).toEqual([
      2, 3,
    ]);
  });

  it.each(["template", "team", "revision", "node", "metadata"])(
    "discards late AI suggestions after a change to %s",
    async (change) => {
      const pending = deferred<SopAiEditSuggestion>();
      const suggest = vi
        .spyOn(aiTeamSopApi, "suggestEdit")
        .mockReturnValue(pending.promise);
      const other = { ...SAMPLE_TEMPLATE, sop_id: "other", name: "另一份模板" };
      const { rerender } = render(
        studio({ templates: [SAMPLE_TEMPLATE, other] }),
      );
      preview();
      expect(suggest).toHaveBeenCalledOnce();
      if (change === "template") {
        fireEvent.mouseDown(
          screen.getByRole("combobox", { name: "当前编排的 SOP 画布" }),
        );
        fireEvent.click(await screen.findByText("另一份模板 (v1)"));
        expect(screen.getByText("另一份模板")).toBeVisible();
      } else if (change === "team") {
        rerender(
          studio({
            activeTeamId: "team_2",
            templates: [{ ...SAMPLE_TEMPLATE, user_group_id: "team_2" }],
          }),
        );
      } else if (change === "node") {
        fireEvent.change(screen.getByDisplayValue("专家执行产出"), {
          target: { value: "新节点名" },
        });
      } else if (change === "metadata") {
        fireEvent.mouseDown(screen.getByTestId("sop-canvas-stage-studio"));
        fireEvent.change(screen.getByPlaceholderText("输入 SOP 流程名称"), {
          target: { value: "新流程名" },
        });
      }
      await act(async () =>
        pending.resolve({
          ...suggestion,
          base_revision: change === "revision" ? 1 : 2,
        }),
      );
      expect(screen.queryByRole("button", { name: "应用变更" })).toBeNull();
    },
  );

  it("invalidates a visible preview on edit and uses the synchronized revision for the next suggestion", async () => {
    const suggest = vi
      .spyOn(aiTeamSopApi, "suggestEdit")
      .mockResolvedValueOnce(suggestion)
      .mockResolvedValueOnce({ ...suggestion, base_revision: 3 });
    vi.spyOn(aiTeamSopApi, "updateDraft").mockResolvedValue({
      ...SAMPLE_TEMPLATE,
      draft_revision: 3,
    });
    render(studio());
    preview();
    await screen.findByRole("button", { name: "应用变更" });
    fireEvent.change(screen.getByDisplayValue("专家执行产出"), {
      target: { value: "新增本地编辑" },
    });
    expect(screen.queryByRole("button", { name: "应用变更" })).toBeNull();
    preview();
    await screen.findByRole("button", { name: "应用变更" });
    expect(suggest.mock.calls[1][1].base_revision).toBe(3);
  });

  it("withdraws a preview when a newer revision is reported for the same template", async () => {
    vi.spyOn(aiTeamSopApi, "suggestEdit").mockResolvedValue(suggestion);
    const { rerender } = render(studio());
    preview();
    await screen.findByRole("button", { name: "应用变更" });
    rerender(
      studio({ templates: [{ ...SAMPLE_TEMPLATE, draft_revision: 3 }] }),
    );
    expect(screen.queryByRole("button", { name: "应用变更" })).toBeNull();
  });

  it.each(["team_1", null])(
    "publishes the saved revision and discards the pending preview (team: %s)",
    async (activeTeamId) => {
      const pending = deferred<SopAiEditSuggestion>();
      vi.spyOn(aiTeamSopApi, "suggestEdit").mockReturnValue(pending.promise);
      const template = { ...SAMPLE_TEMPLATE, user_group_id: activeTeamId };
      const saved = { ...template, draft_revision: 3 };
      vi.spyOn(aiTeamSopApi, "updateDraft").mockResolvedValue(saved);
      const request = vi.spyOn(transport, "request").mockResolvedValue({
        ...saved,
        published_version: 2,
        published_version_id: "ver_2",
      });
      render(studio({ templates: [template], activeTeamId }));
      preview();
      await save();
      expect(request).toHaveBeenCalledOnce();
      const [path, init] = request.mock.calls[0];
      expect(init?.method).toBe("POST");
      const url = new URL(path, "http://localhost");
      expect(url.pathname).toBe("/octop-bot/ai-team/sops/sop_bugfix/publish");
      expect(Object.fromEntries(url.searchParams)).toEqual({
        expected_draft_revision: String(saved.draft_revision),
        ...(activeTeamId ? { team_id: activeTeamId } : {}),
      });
      await act(async () => pending.resolve(suggestion));
      expect(screen.queryByRole("button", { name: "应用变更" })).toBeNull();
    },
  );

  it("keeps edits made while the AI draft sync is in flight", async () => {
    const pending = deferred<SopTemplate>();
    const put = vi
      .spyOn(aiTeamSopApi, "updateDraft")
      .mockReturnValue(pending.promise);
    const suggest = vi.spyOn(aiTeamSopApi, "suggestEdit");
    vi.spyOn(aiTeamSopApi, "publishTemplate").mockRejectedValue(
      new Error("发布失败"),
    );
    render(studio());
    const input = screen.getByDisplayValue("专家执行产出");
    fireEvent.change(input, { target: { value: "第一次修改" } });
    preview();
    fireEvent.change(input, { target: { value: "第二次修改" } });
    await act(async () =>
      pending.resolve({ ...SAMPLE_TEMPLATE, draft_revision: 3 }),
    );
    expect(suggest).not.toHaveBeenCalled();
    expect(screen.getByText("未保存")).toBeVisible();
    await save();
    expect(put.mock.calls[1][1].expected_revision).toBe(3);
    expect(put.mock.calls[1][1].graph?.nodes[0].name).toBe("第二次修改");
  });

  it("requires pytest paths and submits one path or test selector per line", async () => {
    const put = vi
      .spyOn(aiTeamSopApi, "updateDraft")
      .mockResolvedValue({ ...SAMPLE_TEMPLATE, draft_revision: 3 });
    vi.spyOn(aiTeamSopApi, "publishTemplate").mockRejectedValue(
      new Error("发布失败"),
    );
    render(studio());
    fireEvent.click(screen.getByText("系统自动校验"));
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "服务端校验器" }));
    fireEvent.click(await screen.findByText(/受控单元测试回归/));
    const paths = screen.getByRole("textbox", { name: "pytest 测试路径" });
    expect(paths).toBeRequired();
    fireEvent.change(paths, { target: { value: "  \n" } });
    expect(
      screen.getByRole("button", { name: "保存并发布新版本" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "保存发布并发起任务" }),
    ).toBeDisabled();
    fireEvent.change(paths, {
      target: { value: "tests/test_x.py\n tests/test_y.py::test_case " },
    });
    await save();
    expect(put.mock.calls[0][1].graph?.nodes[1]).toMatchObject({
      check_id: "pytest_subset_gate",
      check_params: {
        paths: ["tests/test_x.py", "tests/test_y.py::test_case"],
      },
    });
  });

  it("adds nodes, previews AI incremental edit, and supports undo in SopStudioView", async () => {
    const editedGraph = createBlankSopGraph();
    editedGraph.nodes.splice(2, 0, {
      id: "sec_1",
      name: "安全与权限审计",
      kind: "check",
      role: "安全审计专家",
      check_id: "security_audit_gate",
      x: 704,
      y: 108,
    });
    vi.spyOn(aiTeamSopApi, "suggestEdit").mockResolvedValue({
      base_revision: 2,
      summary: "已在签收前插入安全与权限审计节点与回退环",
      operations: [
        { op: "add_node", detail: "新增安全与权限审计节点", node_id: "sec_1" },
      ],
      preview_graph: editedGraph,
      validation: { valid: true, errors: [], warnings: [] },
    });

    render(studio());
    preview();
    await waitFor(() =>
      expect(screen.getByText(/已在签收前插入安全与权限审计节点/)).toBeTruthy(),
    );

    fireEvent.click(screen.getByRole("button", { name: /应用变更/ }));
    expect(screen.getByText("安全与权限审计")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    expect(screen.queryByText("安全与权限审计")).toBeNull();
  });

  it("renders SOP template cards on the board and filters SOP-bound tasks", () => {
    const onOpenStudio = vi.fn();
    const onLaunchWithSop = vi.fn();

    render(
      <TaskBoardView
        currentUser={{
          id: 1,
          username: "admin",
          display_name: "张晨",
          job_title: "负责人",
          team_name: "产品研发团队",
          initial: "张",
        }}
        users={[]}
        tasks={[
          {
            group_id: "g_sop",
            name: "订单导出权限修复",
            project_id: "default",
            owner_user_id: 1,
            owner_name: "张晨",
            pipeline_stage: "executing",
            revision_count: 1,
            current_version: 1,
            sop_summary: {
              run_id: "run_1",
              sop_id: "sop_bugfix",
              sop_name: "研发缺陷修复与回归",
              sop_version: 1,
              status: "blocked",
              has_rework: true,
              blocked: true,
              blocking_reason: "exit 1",
              nodes: [
                { id: "sn1", name: "专家修复", kind: "agent", status: "done" },
                {
                  id: "sn2",
                  name: "自动校验",
                  kind: "check",
                  status: "failed",
                  exit_code: 1,
                },
              ],
            },
          },
          {
            group_id: "g_plain",
            name: "普通一次性会议纪要",
            project_id: "default",
            owner_user_id: 1,
            owner_name: "张晨",
            pipeline_stage: "executing",
            revision_count: 0,
            current_version: 0,
          },
        ]}
        activeGroup={null}
        humanRequests={[]}
        pendingCollaborations={[]}
        requirements={[]}
        experiences={[]}
        sopTemplates={[SAMPLE_TEMPLATE]}
        boardStatusFilter="in_progress"
        onChangeFilter={vi.fn()}
        onSelectTask={vi.fn()}
        onQuickConfirmCollaborator={vi.fn().mockResolvedValue(undefined)}
        onReplyHumanRequest={vi.fn().mockResolvedValue(undefined)}
        onOpenNewTask={vi.fn()}
        onOpenSopStudio={onOpenStudio}
        onLaunchWithSop={onLaunchWithSop}
      />,
    );

    expect(screen.getByText("团队 SOP 画布模板")).toBeTruthy();
    expect(screen.getByText("↺ 含回退环")).toBeTruthy();
    expect(screen.getByText("普通一次性会议纪要")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "只看套用 SOP" }));
    expect(screen.queryByText("普通一次性会议纪要")).toBeNull();
    expect(screen.getByText("订单导出权限修复")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /用此流程发起/ }));
    expect(onLaunchWithSop).toHaveBeenCalledWith(SAMPLE_TEMPLATE);

    fireEvent.click(screen.getByRole("button", { name: "画布编排" }));
    expect(onOpenStudio).toHaveBeenCalledWith("sop_bugfix");
  });

  it("renders SopTemplatesSection toggle button in full library mode", async () => {
    const onToggle = vi.fn().mockResolvedValue(undefined);
    render(
      <SopTemplatesSection
        templates={[SAMPLE_TEMPLATE]}
        compact={false}
        onCreateNew={vi.fn()}
        onOpenStudio={vi.fn()}
        onLaunchWithSop={vi.fn()}
        onToggleEnabled={onToggle}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "停用" }));
    await waitFor(() => expect(onToggle).toHaveBeenCalledWith(SAMPLE_TEMPLATE));
  });
});
