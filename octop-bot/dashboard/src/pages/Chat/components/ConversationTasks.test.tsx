import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  organizationMessagesApi,
  type LinkedTaskMessage,
} from "../../../api/modules/organizationMessages";
import {
  executionEngineApi,
  type ExecutionEnginePayload,
} from "../../../api/modules/executionEngine";
import { HandoffComposer } from "./HandoffComposer";
import { ChiefFrame } from "./ChiefFrame";
import { useConversationTasks } from "./ConversationTasks";
import { useChatPublishTask } from "../hooks/useChatPublishTask";

vi.mock("../../../hooks/useVoiceConfig", () => ({
  useVoiceConfig: () => ({ active: { stt: false }, loading: false }),
  cachedActiveVoice: () => null,
}));

vi.mock("../../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "Asia/Shanghai",
}));

vi.mock("../../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({
    id: 6,
    permissions: ["chat", "octop_bot"],
    role: "user",
  }),
}));

function item(id: number, expert: string): LinkedTaskMessage {
  return {
    link_id: id,
    group_id: "g" + id,
    title: "任务 " + id,
    source_id: "thread-o",
    source_kind: "chat_thread",
    agent_id: "o",
    status: "running",
    run_id: "r" + id,
    generation: 1,
    requirements_version: 1,
    personal_chat: true,
    pending: [],
    created_at: id,
    workspace_id: "w",
    project_id: "p",
    decider_id: 6,
    revoked: false,
    can_stop: false,
    selected_experts: ["同名"],
    selected_expert_ids: [expert],
  };
}

function mockTasks(items: LinkedTaskMessage[]) {
  return vi
    .spyOn(organizationMessagesApi, "personalTasks")
    .mockResolvedValue({ items });
}

function Pane({ peer, fixed = true }: { peer: string; fixed?: boolean }) {
  const location = useLocation();
  const thread = location.pathname.split("/")[3] ?? "thread-" + peer;
  const state = useChatPublishTask({
    enabled: true,
    sourceId: thread,
    sourceKind: "chat_thread",
    activeAgentId: peer,
    personalAssistantId: peer === "o" ? "o" : null,
    directView: fixed
      ? peer === "o"
        ? "chief"
        : { name: peer, assignment: thread.startsWith("thr_") }
      : undefined,
  });
  return (
    <>
      <output data-can-publish={!!state.openFromComposer}>
        {location.pathname}
      </output>
      {state.taskBoard}
      <div
        data-testid="chat"
        data-can-confirm={!!state.inlineResults.onConfirmDispatchProposal}
      >
        {state.cards}
        {state.inlineResults.renderLinkedTasks?.(
          state.inlineResults.linkedTasks ?? [],
          true,
        )}
      </div>
    </>
  );
}
const page = (peer: string, fixed = true) => (
  <MemoryRouter>
    <Pane peer={peer} fixed={fixed} />
  </MemoryRouter>
);

beforeEach(() => {
  vi.spyOn(organizationMessagesApi, "list").mockResolvedValue({ items: [] });
});
afterEach(() => vi.restoreAllMocks());

it("shows distinct cards for the same expert before execution, excluding namesakes and other tasks", async () => {
  mockTasks([
    item(1, "doc"),
    item(2, "doc"),
    item(3, "other"),
    { ...item(4, "doc"), personal_chat: false },
    {
      ...item(5, "other"),
      selected_expert_ids: undefined,
      execution_steps: [
        {
          node: "x",
          agent: "doc",
          expert_name: "同名",
          status: "running",
          runner: "direct",
          model: "",
        },
      ],
    },
  ]);
  const view = render(page("doc"));
  expect(view.container.querySelector("output")).toHaveAttribute(
    "data-can-publish",
    "false",
  );
  await screen.findByText("任务 2");
  expect(screen.getByText("任务 1")).toBeVisible();
  expect(screen.getByText("任务 5")).toBeVisible();
  expect(screen.queryByText("任务 3")).toBeNull();
  expect(screen.queryByText("任务 4")).toBeNull();
  view.rerender(page("other"));
  expect(screen.queryByText("任务 1")).toBeNull();
  expect(await screen.findByText("任务 3")).toBeVisible();
});
it("separates direct chat from real assignments and opens only the associated expert's thread", async () => {
  const step = (agent: string, session_id: string) => ({
    agent,
    node: agent,
    session_id,
    expert_name: "同名",
    status: "completed",
    runner: "direct" as const,
    model: "",
  });
  mockTasks([
    {
      ...item(1, "doc"),
      selected_expert_ids: ["doc", "other"],
      execution_steps: [step("other", "thr_wrong")],
    },
    {
      ...item(2, "other"),
      execution_steps: [step("other", "thr_other"), step("doc", "thr_actual")],
    },
    { ...item(3, "doc"), selected_expert_ids: ["doc", "other"] },
    { ...item(4, "doc"), execution_steps: [step("doc", "external-session")] },
  ]);
  render(page("doc"));
  expect(await screen.findByText("任务 2")).toBeVisible();
  expect(screen.queryByText("任务 1")).toBeNull();
  expect(screen.queryByText("任务 3")).toBeNull();
  expect(screen.getByText("小o 移交")).toBeVisible();
  const direct = screen.getByRole("button", { name: /单独对话.*doc/ });
  expect(direct).toHaveAttribute("aria-current", "true");
  fireEvent.click(screen.getByText("任务 2"));
  expect(await screen.findByText("/chat/doc/thr_actual")).toBeVisible();
  expect(direct).not.toHaveAttribute("aria-current", "true");
  fireEvent.click(direct);
  expect(await screen.findByText("/chat/doc")).toBeVisible();
  expect(screen.queryByText(/external-session|thr_wrong|thr_other/)).toBeNull();
});
it("filters compact handoff rows without hiding the one direct conversation and keeps progress actions", async () => {
  mockTasks([item(1, "doc"), { ...item(2, "doc"), result_excerpt: "已提交" }]);
  render(page("doc"));
  await screen.findByText("任务 2");
  const search = screen.getByRole("searchbox", { name: "搜索移交任务" });
  fireEvent.change(search, { target: { value: "任务 2" } });
  expect(screen.queryByText("任务 1")).toBeNull();
  expect(screen.getByText("单独对话")).toBeVisible();
  expect(screen.getByText("任务 2")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "任务 2 的更多操作" }));
  await waitFor(() => expect(screen.getByText("查看进度")).toBeVisible());
  expect(screen.getByText("交付结果")).toBeVisible();
  fireEvent.change(search, { target: { value: "" } });
  expect(screen.getByText("任务 1")).toBeVisible();
});
it("keeps the chief as chat only, with proposal handling and no task gallery", async () => {
  const links = vi
    .spyOn(organizationMessagesApi, "list")
    .mockResolvedValue({ items: [item(1, "a"), item(2, "b")] });
  const api = mockTasks([item(1, "a"), item(2, "b")]);
  const view = render(page("o"));
  expect(view.container.querySelector("output")).toHaveAttribute(
    "data-can-publish",
    "true",
  );
  await waitFor(() => expect(links).toHaveBeenCalled());
  expect(api).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "任务卡片" })).toBeNull();
  expect(screen.getByTestId("chat")).toHaveAttribute(
    "data-can-confirm",
    "true",
  );
  // The task is already running before its first step arrives.
  expect(await screen.findAllByText("正在处理")).toHaveLength(2);
  expect(screen.queryByText("排队中")).toBeNull();
  expect(screen.queryByTestId("published-task-messages-bar")).toBeNull();
});
it("fails closed across non-personal views, even with pending requests", async () => {
  let finish!: (data: { items: LinkedTaskMessage[] }) => void;
  const api = vi
    .spyOn(organizationMessagesApi, "personalTasks")
    .mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
  const view = render(page("shared", false));
  expect(api).not.toHaveBeenCalled();
  view.rerender(page("doc"));
  await waitFor(() => expect(api).toHaveBeenCalledOnce());
  view.rerender(page("shared", false));
  await act(async () => finish({ items: [item(1, "doc")] }));
  expect(screen.queryByText("任务 1")).toBeNull();
  expect(screen.queryByRole("region", { name: "任务卡片" })).toBeNull();
});
it("offers a retry after an unavailable board and can collapse back to chat", async () => {
  vi.spyOn(organizationMessagesApi, "personalTasks")
    .mockRejectedValueOnce(new Error("internal"))
    .mockResolvedValue({ items: [item(2, "doc")] });
  render(page("doc"));
  expect(await screen.findByText("暂时无法读取小o 任务")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "刷新状态" }));
  expect(await screen.findByText("任务 2")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "收起任务卡片" }));
  expect(screen.queryByText("任务 2")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "展开任务卡片" }));
  expect(screen.getByText("任务 2")).toBeVisible();
});

function round(id: number, parent?: number): LinkedTaskMessage {
  return {
    ...item(id, "doc"),
    ...(parent ? { parent_task_id: "g" + parent } : {}),
    title: id === 1 ? "导出权限方案" : "继续任务 " + id,
    status: "completed",
    strategy: "single",
    result_excerpt: "交付版本 " + id,
    execution_steps: [
      {
        agent: "doc",
        node: "draft-1",
        expert_name: "同名",
        session_id: "thr_" + id,
        assignment: "第" + id + "版要求",
        status: "completed",
        runner: "direct",
        model: "",
      },
    ],
  };
}

const openDetail = vi.fn();
function Thread({
  assigned = true,
  expert = "doc",
}: {
  assigned?: boolean;
  expert?: string;
}) {
  const { pathname } = useLocation();
  const board = useConversationTasks(
    expert
      ? {
          id: expert,
          name: "同名",
          assignment: assigned,
          threadId: pathname.split("/")[3] ?? "direct",
        }
      : null,
    6,
    openDetail,
  );
  return (
    <>
      <output>{pathname}</output>
      {board.lane}
      <main>{board.selected?.rounds.map((row) => row.link_id).join(",")}</main>
    </>
  );
}
function threadAt(id: string, assigned = true, expert = "doc") {
  return (
    <MemoryRouter initialEntries={["/chat/doc/" + id]}>
      <Thread assigned={assigned} expert={expert} />
    </MemoryRouter>
  );
}

it("shows one original topic with the latest status, searches all rounds, and opens the latest thread with ordered rounds", async () => {
  openDetail.mockClear();
  mockTasks([
    round(2, 1),
    round(1),
    { ...round(4), title: "无关主题" },
    round(3, 2),
  ]);
  render(threadAt("direct", true));
  await screen.findByText("导出权限方案");
  const card = screen.getByText("导出权限方案").closest("article")!;
  expect(screen.getAllByRole("article")).toHaveLength(2);
  expect(card).toHaveTextContent("#1");
  expect(card).toHaveTextContent("共 3 轮");
  expect(screen.getByRole("main")).toBeEmptyDOMElement();
  const search = screen.getByRole("searchbox");
  for (const query of [
    "第1版要求",
    "继续任务 2",
    "第3版要求",
    "交付版本 1",
    "#2",
  ]) {
    fireEvent.change(search, { target: { value: query } });
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByText("导出权限方案")).toBeVisible();
  }
  fireEvent.click(screen.getByText("导出权限方案"));
  expect(await screen.findByText("/chat/doc/thr_3")).toBeVisible();
  expect(card).toHaveAttribute("data-selected", "true");
  expect(screen.getByRole("main")).toHaveTextContent("1,2,3");
});

it("keeps the same card selected on an earlier round, and opens progress when the latest has no thread yet", async () => {
  openDetail.mockClear();
  mockTasks([round(1), { ...item(2, "doc"), parent_task_id: "g1" }]);
  render(threadAt("thr_1"));
  const button = (await screen.findByText("导出权限方案")).closest("button")!;
  expect(button).toHaveAttribute("aria-current", "true");
  expect(button).toHaveTextContent("running");
  fireEvent.click(button);
  expect(openDetail).toHaveBeenCalledWith("g2");
  expect(screen.getByText("/chat/doc/thr_1")).toBeVisible();
});

it("never crosses sources, other experts, missing or revoked ancestors, or cyclic links", async () => {
  mockTasks([
    round(1),
    { ...round(2, 1), source_id: "other-thread" },
    { ...round(3, 1), agent_id: "other-chief" },
    { ...round(4, 1), revoked: true },
    round(5, 4),
    item(6, "other"),
    round(7, 6),
    round(8, 9),
    round(9, 8),
    round(10, 9),
    round(11, 999),
    round(12, 11),
  ]);
  render(threadAt("thr_1"));
  await screen.findByText("导出权限方案");
  expect(screen.getAllByRole("article")).toHaveLength(10);
  expect(screen.getByRole("main")).toHaveTextContent(/^1$/);
  expect(screen.queryByText("继续任务 4")).toBeNull();
  expect(screen.queryByText("任务 6")).toBeNull();
});

it("drops inaccessible rounds when access changes, and keeps direct chat and unmatched sessions separate", async () => {
  const api = mockTasks([round(1), round(2, 1)]);
  const view = render(threadAt("thr_2", false));
  await screen.findByText("导出权限方案");
  expect(screen.getByRole("main")).toBeEmptyDOMElement();
  view.rerender(threadAt("thr_2"));
  expect(screen.getByRole("main")).toHaveTextContent("1,2");
  api.mockResolvedValue({
    items: [{ ...round(1), revoked: true }, round(2, 1)],
  });
  fireEvent.click(screen.getByRole("button", { name: "刷新状态" }));
  await waitFor(() =>
    expect(screen.getByRole("main")).toHaveTextContent(/^2$/),
  );
  expect(screen.queryByText("导出权限方案")).toBeNull();
  view.rerender(threadAt("thr_2", true, ""));
  expect(screen.getByRole("main")).toBeEmptyDOMElement();
});

it("does not expose results on an ambiguous thread or include a multi-expert parent", async () => {
  const original = round(1);
  const foreign = {
    ...round(4),
    source_id: "another-thread",
    execution_steps: original.execution_steps,
  };
  const api = mockTasks([original, round(2, 1), foreign]);
  render(threadAt("thr_1"));
  await screen.findByText("导出权限方案");
  expect(screen.getAllByRole("article")).toHaveLength(2);
  expect(screen.getByRole("main")).toBeEmptyDOMElement();
  api.mockResolvedValue({
    items: [
      {
        ...original,
        strategy: "partition",
        selected_expert_ids: ["doc", "other"],
      },
      round(2, 1),
    ],
  });
  fireEvent.click(screen.getByRole("button", { name: "刷新状态" }));
  await screen.findByText("继续任务 2");
  expect(screen.getByRole("main")).toHaveTextContent(/^1$/);
});

it("reports the latest run status instead of a completed step from that run", async () => {
  const current = { ...round(2, 1), status: "running", result_excerpt: null };
  mockTasks([round(1), current]);
  render(threadAt("thr_2"));
  const card = (await screen.findByText("导出权限方案")).closest("article")!;
  expect(card).toHaveTextContent("running");
  expect(screen.getByRole("main")).toHaveTextContent("1,2");
});

it("shows origin, time and the latest summary, prioritizing a pending question over the last result", async () => {
  const latest = {
    ...round(2, 1),
    request_text: "请重新检查所有导出限制",
    question_text: "需要回溯多久？",
  };
  const api = mockTasks([
    { ...round(1), request_text: "先核实导出的权限" },
    latest,
  ]);
  render(threadAt("thr_2"));
  const card = (await screen.findByText("导出权限方案")).closest("article")!;
  expect(card).toHaveTextContent("小o 替你交过来的");
  expect(card).not.toHaveTextContent("同名");
  expect(card.querySelector("time")).toBeVisible();
  expect(card).toHaveTextContent("需要回溯多久？");
  expect(card).not.toHaveTextContent("交付版本 2");
  const search = screen.getByRole("searchbox");
  for (const query of ["先核实", "重新检查", "需要回溯", "交付版本 2"]) {
    fireEvent.change(search, { target: { value: query } });
    expect(card).toBeVisible();
  }
  fireEvent.change(search, { target: { value: "" } });
  api.mockResolvedValue({
    items: [round(1), { ...latest, question_expired: true }],
  });
  fireEvent.click(screen.getByRole("button", { name: "刷新状态" }));
  await waitFor(() => expect(card).toHaveTextContent("交付版本 2"));
  expect(card).not.toHaveTextContent("需要回溯多久？");
  fireEvent.change(search, { target: { value: "需要回溯" } });
  expect(screen.queryByRole("article")).toBeNull();
});

it("shows the source on a single handoff without duplicating the task title", async () => {
  const only = {
    ...item(1, "doc"),
    request_text: "任务 1",
    guidance: "任务 1",
  };
  mockTasks([only]);
  render(threadAt("direct", false));
  const card = await screen.findByRole("article");
  expect(card.textContent?.split("任务 1")).toHaveLength(2);
  expect(card).toHaveTextContent("小o 替你交过来的");
  expect(card).not.toHaveTextContent("同名");
  expect(card).not.toHaveTextContent("共 1 轮");
});

it("links a compact chief handoff only to the actual executor, never a namesake or an unrelated chat", async () => {
  const work = {
    ...item(5, "pool"),
    selected_experts: ["候选人"],
    execution_steps: [
      {
        agent: "real",
        node: "draft-0",
        expert_name: "工程专家",
        session_id: "thr_abc",
        runner: "antigravity" as const,
        model: "",
        status: "running",
      },
    ],
  };
  vi.spyOn(organizationMessagesApi, "list").mockResolvedValue({
    items: [
      work,
      { ...work, group_id: "revoked", revoked: true },
      { ...work, group_id: "other", agent_id: "unrelated" },
      { ...work, group_id: "private", source_id: "not-this-chat" },
    ],
  });
  render(page("o"));
  const button = await screen.findByRole("button", {
    name: /工程专家.*正在处理/,
  });
  expect(screen.queryByText("候选人")).toBeNull();
  expect(screen.queryByTestId("published-task-messages-bar")).toBeNull();
  fireEvent.click(button);
  expect(screen.getByText("/chat/real/thr_abc")).toBeVisible();
});

it("separates expert response from notification failure and does not repeat the user request", async () => {
  const task = {
    ...item(9, "doc"),
    request_text: "请对比文档",
    status: "completed",
    delivery_error: "push_failed",
    execution_steps: [
      {
        agent: "doc",
        node: "draft-0",
        expert_name: "文档专家",
        status: "completed",
        executor_ack: "responded" as const,
        runner: "direct" as const,
        model: "test",
        assignment: "请对比文档",
        session_id: "external-session",
      },
    ],
  };
  vi.spyOn(organizationMessagesApi, "list").mockResolvedValue({
    items: [task],
  });
  render(page("o"));
  expect(await screen.findByText("已回复")).toBeVisible();
  expect(screen.getByText("已写入会话，通知失败")).toBeVisible();
  expect(screen.queryByText("请对比文档")).toBeNull();
  expect(screen.queryByRole("button", { name: "查看进度" })).toBeNull();
});

function ExpertSplit({ peer }: { peer: string }) {
  const threadId = "dm-" + peer;
  const state = useChatPublishTask({
    enabled: true,
    sourceKind: "chat_thread",
    sourceId: threadId,
    activeAgentId: peer,
    directView: { name: peer, chiefId: "chief" },
  });
  return (
    <ChiefFrame
      className="direct"
      expertBoard={state.expertBoard}
      threadId={threadId}
      dockOpen={false}
      onCloseDock={vi.fn()}
      {...state.handoff}
    >
      {state.expertBoard?.inbox}
      <textarea aria-label="单独对话草稿" defaultValue="尚未发送" />
    </ChiefFrame>
  );
}

it("labels an empty private expert inbox before any task has a source", async () => {
  mockTasks([]);
  render(
    <MemoryRouter>
      <ExpertSplit peer="doc" />
    </MemoryRouter>,
  );
  expect(await screen.findByText("相关任务")).toBeVisible();
  expect(screen.queryByText(/小o 移交/)).toBeNull();
});

it("keeps confirmation in the direct expert chat without enabling the chief's manual form", async () => {
  mockTasks([]);
  const view = render(page("doc"));
  expect(screen.getByTestId("chat")).toHaveAttribute(
    "data-can-confirm",
    "true",
  );
  expect(view.container.querySelector("output")).toHaveAttribute(
    "data-can-publish",
    "false",
  );
  view.rerender(page("shared", false));
  expect(screen.getByTestId("chat")).toHaveAttribute(
    "data-can-confirm",
    "false",
  );
});

it("includes named outbound work only in its source and opens the actual assignee", async () => {
  mockTasks([
    { ...item(31, "doc"), agent_id: "doc", source_id: "dm-doc" },
    {
      ...item(32, "qa"),
      agent_id: "doc",
      source_id: "dm-doc",
      strategy: "single",
      status: "completed",
      request_text: "请让测试专家复核保留期",
    },
    { ...item(33, "qa"), agent_id: "doc", source_id: "other-thread" },
    { ...item(34, "qa"), agent_id: "other", source_id: "dm-doc" },
  ]);
  render(
    <MemoryRouter>
      <ExpertSplit peer="doc" />
    </MemoryRouter>,
  );
  await screen.findByRole("button", { name: /任务 31/ });
  expect(screen.getByText("相关任务")).toBeVisible();
  expect(screen.queryByText(/小o 移交/)).toBeNull();
  expect(screen.getAllByText("任务 31")).toHaveLength(1);
  expect(screen.queryByText("任务 33")).toBeNull();
  expect(screen.queryByText("任务 34")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /任务 32/ }));
  expect(await screen.findByTestId("handoff-pane")).toHaveTextContent(
    "请让测试专家复核保留期",
  );
  expect(screen.getByTestId("handoff-pane")).not.toHaveTextContent("小o");
});

it("keeps participant navigation inside the expert's own outgoing team task", async () => {
  mockTasks([
    {
      ...item(38, "qa"),
      agent_id: "doc",
      source_id: "dm-doc",
      status: "completed",
      strategy: "partition",
      selected_experts: ["测试专家", "开发专家"],
      selected_expert_ids: ["qa", "dev"],
      execution_steps: ["qa", "dev"].map((agent, i) => ({
        agent,
        node: "draft-" + i,
        expert_name: i ? "开发专家" : "测试专家",
        runner: "direct" as const,
        model: "test",
        status: "completed",
        assignment: "核对导出权限",
        session_id: "thr_" + i,
      })),
    },
  ]);
  render(
    <MemoryRouter>
      <ExpertSplit peer="doc" />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole("button", { name: /任务 38/ }));
  const panel = within(await screen.findByTestId("handoff-pane"));
  expect(panel.getByRole("button", { name: "团队汇总" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  fireEvent.click(panel.getByRole("button", { name: "测试专家" }));
  expect(panel.getByRole("button", { name: "测试专家" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.getByTestId("handoff-pane")).not.toHaveTextContent("小o");
});

it("opens the selected expert handoff beside the direct conversation, sends only to its source and isolates other experts", async () => {
  const first: LinkedTaskMessage = {
    ...item(1, "doc"),
    status: "completed",
    strategy: "single",
    request_text: "第一次请求",
  };
  const next: LinkedTaskMessage = {
    ...item(2, "doc"),
    parent_task_id: first.group_id,
    strategy: "single",
    request_text: "只续聊这个任务",
  };
  const items = [first];
  vi.spyOn(organizationMessagesApi, "personalTasks").mockImplementation(
    async () => ({ items: [...items] }),
  );
  const send = vi
    .spyOn(organizationMessagesApi, "continueTask")
    .mockImplementation(async () => {
      items.push(next);
      return next;
    });
  const view = render(
    <MemoryRouter>
      <ExpertSplit peer="doc" />
    </MemoryRouter>,
  );
  const button = await screen.findByRole("button", { name: /任务 1/ });
  fireEvent.click(button);
  expect(button).toHaveAttribute("aria-current", "true");
  const side = screen.getByTestId("handoff-pane");
  expect(side).toHaveTextContent("第一次请求");
  expect(side.querySelector("[data-testid=chat-publish-task-btn]")).toBeNull();
  expect(side.querySelector("[data-testid=composer-plus]")).toBeVisible();
  expect(side.querySelector('input[accept*="image/png"]')).toBeInTheDocument();
  const input = side.querySelector("textarea")!;
  fireEvent.change(input, { target: { value: next.request_text } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(side).toHaveTextContent("只续聊这个任务"));
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      task_id: "g1",
      source_id: "thread-o",
      expert_id: "doc",
      text: next.request_text,
    }),
  );
  expect(screen.getByLabelText("单独对话草稿")).toHaveValue("尚未发送");
  expect(
    screen
      .getAllByRole("article")
      .filter((node) => node.hasAttribute("data-task-origin")),
  ).toHaveLength(1);
  view.unmount();
  const restored = render(
    <MemoryRouter>
      <ExpertSplit peer="doc" />
    </MemoryRouter>,
  );
  expect(await screen.findByTestId("handoff-pane")).toHaveTextContent(
    "第一次请求",
  );
  fireEvent.click(screen.getByRole("button", { name: "handoffPane.close" }));
  expect(screen.queryByTestId("handoff-pane")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /任务 1/ }));
  expect(screen.getByTestId("handoff-pane")).toBeVisible();
  restored.rerender(
    <MemoryRouter>
      <ExpertSplit peer="other" />
    </MemoryRouter>,
  );
  expect(screen.queryByTestId("handoff-pane")).toBeNull();
  expect(screen.queryByText("第一次请求")).toBeNull();
});

function modelPanel() {
  const current: LinkedTaskMessage = {
    ...item(19, "doc"),
    strategy: "single",
    status: "completed",
    execution_steps: [
      {
        agent: "doc",
        node: "doc",
        expert_name: "文档专家",
        runner: "codex",
        model: "old-model",
        effort: "high",
        status: "completed",
      },
    ],
  };
  const next = {
    ...current,
    group_id: "next",
    parent_task_id: current.group_id,
  };
  const get = vi.spyOn(executionEngineApi, "get").mockResolvedValue({
    engine: {
      runner: "codex",
      kind: "external_agent",
      model: "old-model",
      thought_level: "high",
    },
    external_agents: [
      {
        runner: "codex",
        ready: true,
        label: "Codex",
        available_models: ["old-model", "new-model"],
        thought_level_options: [
          { id: "high", name: "high" },
          { id: "medium", name: "medium" },
        ],
      },
      { runner: "pi", ready: true, label: "Other engine" },
    ],
  } as ExecutionEnginePayload);
  const set = vi
    .spyOn(executionEngineApi, "set")
    .mockResolvedValue({} as ExecutionEnginePayload);
  const send = vi
    .spyOn(organizationMessagesApi, "continueTask")
    .mockResolvedValue(next);
  const chief = vi.fn().mockResolvedValue(true);
  const { container } = render(
    <MemoryRouter>
      <HandoffComposer
        expert="doc"
        conversation={{ root: current, latest: current, rounds: [current] }}
        refreshLinks={vi.fn()}
        rememberLinkedTask={vi.fn()}
        onDelegateFollowUp={chief}
      />
    </MemoryRouter>,
  );
  const input = container.querySelector("textarea")!;
  return { get, set, send, input, chief };
}

it("chooses a model only for this expert's next turn, without writing global settings", async () => {
  const { set, send, input } = modelPanel();
  fireEvent.click(screen.getByRole("button", { name: /Codex.*old-model/ }));
  const menuItem = await screen.findByRole("button", { name: /new-model/ });
  expect(screen.queryByText("Other engine")).toBeNull();
  fireEvent.click(menuItem);
  expect(set).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "接着写" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        expert_id: "doc",
        task_id: "g19",
        round_model: { model: "new-model", effort: "high" },
      }),
    ),
  );
});

it("keeps a rejected draft and offers explicit coordinator confirmation", async () => {
  const { send, input, chief } = modelPanel();
  send.mockRejectedValueOnce(
    new Error(
      JSON.stringify({
        error: {
          code: "PRIVATE_TASK_CONFIRMATION_REQUIRED",
          details: { reason: "confirmation_required" },
        },
      }),
    ),
  );
  fireEvent.change(input, { target: { value: "仅核对文字" } });
  fireEvent.keyDown(input, { key: "Enter" });
  const retry = await screen.findByRole("button", { name: /重新确认/ });
  expect(input).toHaveValue("仅核对文字");
  expect(chief).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "仅核对文字（已修改）" } });
  fireEvent.click(retry);
  await waitFor(() => expect(chief).toHaveBeenCalledTimes(1));
  expect(chief.mock.calls[0][0]).toContain("仅核对文字（已修改）");
  expect(chief.mock.calls[0][0]).toContain("文档专家");
});
