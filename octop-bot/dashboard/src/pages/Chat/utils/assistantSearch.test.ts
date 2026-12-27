import { expect, it } from "vitest";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import type { ChatMessage } from "../hooks/sseHelpers";
import { anchorTasksToMessageGroups } from "../components/taskMessageAnchors";
import { handoffMessageId } from "./taskConversations";
import { projectDeliveries } from "./receiptProjection";
import { searchAssistant } from "./assistantSearch";
const task: LinkedTaskMessage = {
  source_kind: "chat_thread",
  source_id: "tid",
  agent_id: "chief",
  group_id: "g1",
  run_id: "r1",
  source_message_id: "m1",
  link_id: 1,
  generation: 1,
  requirements_version: 1,
  personal_chat: true,
  title: "分拆说明",
  strategy: "single",
  status: "completed",
  project_id: "",
  workspace_id: "",
  decider_id: 10,
  revoked: false,
  pending: [],
  can_stop: false,
  created_at: 1,
  selected_experts: ["文档专家"],
  selected_expert_ids: ["writer"],
  guidance_history: ["选白帆"],
  question_history: ["选哪一个？"],
  result_excerpt: "已登记",
  execution_steps: [
    {
      agent: "writer",
      expert_name: "文档专家",
      assignment: "比对旧版本",
      node: "draft",
      runner: "codex",
      status: "completed",
      model: "x",
    },
  ],
};
const tasks = [
  task,
  ...Array.from({ length: 10 }, (_, idx) => ({
    ...task,
    group_id: "n" + idx,
    run_id: "r" + (idx + 2),
    title: "历史事项",
    source_message_id: "o" + idx,
    selected_experts: [],
    execution_steps: [],
    guidance_history: [],
    question_history: [],
    result_excerpt: "旧成果",
  })),
];
const messages: ChatMessage[] = [
  { id: "m1", role: "user", content: "QA27-B 只整理这条", timestamp: 1 },
  { id: "m2", role: "assistant", content: "收到", timestamp: 2 },
  {
    id: handoffMessageId(task),
    role: "assistant",
    content: "已登记",
    timestamp: 3,
  },
  { id: "m4", role: "tool", content: "隐藏调用", timestamp: 4 },
];
it.each(["QA27-无匹配-64182", "隐藏调用"])(
  "removes all 11 linked cards for absent %s",
  (query) => {
    const result = searchAssistant(messages, tasks, query);
    expect(result).toMatchObject({ messages: [], tasks: [], count: 0 });
  },
);
it.each([
  "  ｑＡ27-b ",
  "分拆说明",
  "文档专家",
  "选哪一个",
  "白帆",
  "比对旧版本",
  "已登记",
])("uses one result per source for %s with exactly the matching card", (q) => {
  const result = searchAssistant(messages, tasks, q);
  expect(result.count).toBe(1);
  expect(result.tasks).toEqual([task]);
  expect(result.messages[0]?.id).toBe("m1");
  expect(result.messages.find((m) => m.id === "m2")).toBeUndefined();
});
it("links a matching result in either direction without inheriting unrelated or revoked receipts", () => {
  const revoked = {
    ...task,
    revoked: true,
    group_id: "hidden",
    run_id: "other",
  };
  const result = searchAssistant(messages, [task, revoked], "qa27-b");
  expect(result.tasks).toEqual([task]);
  expect(result.messages.map((m) => m.id)).toEqual([
    "m1",
    handoffMessageId(task),
  ]);
  const ordinary = searchAssistant(messages, tasks, "收到");
  expect(ordinary.messages).toEqual([messages[1]]);
  expect(ordinary.tasks).toEqual([]);
  expect(ordinary.count).toBe(1);
});
it("keeps only matching siblings when one source dispatched independent tasks", () => {
  const first = { ...task, request_text: "QA27R-E1 算数" };
  const second = {
    ...task,
    group_id: "g2",
    run_id: "r2",
    request_text: "QA27R-E2 写文档",
  };
  const source = {
    ...messages[0],
    content: "分别派活\nQA27R-E1 算数\nQA27R-E2 写文档",
  };
  const r1 = { ...messages[2], content: "结果 703" };
  const r2 = { ...r1, id: handoffMessageId(second), content: "验收已完成" };
  const search = (q: string) =>
    searchAssistant([source, r1, r2], [first, second], q);
  for (const q of ["qa27r-e2", "验收已完成"]) {
    expect(search(q)).toEqual({
      messages: [source, r2],
      tasks: [second],
      count: 1,
    });
  }
  for (const q of ["QA27R", "分别派活"]) {
    expect(search(q)).toEqual({
      messages: [source, r1, r2],
      tasks: [first, second],
      count: 1,
    });
  }
});
it("finds older, unloaded and panel-only turns without assigning them to a different visible message", () => {
  const noSource = {
    ...task,
    source_message_id: "hidden",
    created_at: 1700001000,
  };
  const other = { ...messages[0], id: "different", timestamp: 1700000000000 };
  const found = searchAssistant([other], [noSource], "文档专家");
  expect(found.tasks).toEqual([noSource]);
  expect(found.count).toBe(1);
  const anchors = anchorTasksToMessageGroups(
    [{ isGroup: false, messages: [other] }],
    found.tasks,
    { strictAnchors: true, historyHasMore: true },
  );
  expect(anchors.unanchored).toEqual([noSource]);
  expect(anchors.byGroupIndex.size).toBe(0);
});
it("restores original messages and cards without a query", () => {
  const result = searchAssistant(messages, tasks, "  ");
  expect(result.messages).toBe(messages);
  expect(result.tasks).toBe(tasks);
});

const report = messages[2];
const echoed: ChatMessage = {
  ...messages[1],
  id: "answer",
  content: "文档专家回复：**已登记**。",
  status: "done",
};
const delivery = (sequence: ChatMessage[], links = [task]) =>
  projectDeliveries(sequence, links);
it("keeps the canonical delivery and progress regardless of completion order", () => {
  for (const order of [
    [report, echoed],
    [echoed, report],
  ]) {
    const input = [messages[0], messages[1], ...order];
    expect(delivery(input)).toEqual([messages[0], messages[1], report]);
    expect(input).toHaveLength(4);
  }
});
it("keeps the preamble when earlier history concatenates a handoff with the same final answer", () => {
  const prefix = "我选文档专家来写验收标准，等他回报后再转述。";
  const response = "草稿可修改并保存，提交后可查看但不可编辑。";
  const message = {
    ...echoed,
    content: prefix + response,
    contentBlocks: [
      { type: "text" as const, content: prefix },
      { type: "text" as const, content: response },
    ],
  };
  const receipt = { ...report, content: response };
  const input = [messages[0], message, receipt];
  const shown = delivery(input);
  expect(shown[1].content).toBe(prefix);
  expect(shown[1].contentBlocks).toEqual([{ type: "text", content: prefix }]);
  expect(shown[2]).toBe(receipt);
  expect(message.content).toBe(prefix + response);
  const mixed = {
    ...message,
    contentBlocks: [{ type: "text" as const, content: message.content }],
  };
  const projected = delivery([messages[0], mixed, receipt]);
  expect(projected[1].content).toBe(prefix);
  expect(projected[1].contentBlocks?.[0].content).toBe(prefix);
});
it("keeps a correction or unbound quoted result even when its end matches the receipt", () => {
  const receipt = { ...report, content: "已登记。" };
  for (const content of [
    "这不是确认已登记。",
    "原话示例：已登记。",
    "尚待核实。未登记。",
    "请勿采用以下旧结果。已登记。",
  ]) {
    const seq = [messages[0], { ...echoed, content }, receipt];
    expect(delivery(seq)).toEqual(seq);
  }
});
it("uses an accepted reply tool to associate answers when the original task preceded this question", () => {
  const tool = {
    ...messages[3],
    toolData: {
      name: "octop_bot_reply_task",
      output: JSON.stringify({
        accepted: true,
        task_id: "g1",
        requirements_version: 1,
      }),
    },
  };
  const input = [{ ...messages[0], id: "followup" }, tool, echoed, report];
  expect(delivery(input)).toEqual([input[0], tool, report]);
  expect(delivery(input, [{ ...task, requirements_version: 2 }])).toEqual(
    input,
  );
});
it("never removes a correction, distinct work, attachment, different speaker, failure or another turn", () => {
  const full = [
    messages[0],
    { ...echoed, content: "已登记，但未确认收到。" },
    report,
  ];
  expect(delivery(full)).toEqual(full);
  for (const extra of [
    { speakerAgentId: "other" },
    { status: "streaming" as const },
    { editedFiles: ["one"] },
    { errorInfo: { code: "E", message: "unable" } },
    { toolData: { name: "other", output: "done" } },
  ]) {
    const seq = [messages[0], { ...echoed, ...extra }, report] as ChatMessage[];
    expect(delivery(seq)).toEqual(seq);
  }
  const split = [messages[0], report, { ...messages[0], id: "later" }, echoed];
  expect(delivery(split)).toEqual(split);
  const seq = [messages[0], echoed, report];
  for (const patch of [
    { revoked: true },
    { status: "failed" },
    { generation: 2 },
    { source_message_id: "unrelated" },
  ]) {
    expect(delivery(seq, [{ ...task, ...patch }])).toEqual(seq);
  }
  const second = { ...task, group_id: "g2", run_id: "other" };
  const other = { ...report, id: handoffMessageId(second) };
  expect(delivery([messages[0], report, other], [task, second])).toEqual([
    messages[0],
    report,
    other,
  ]);
});
