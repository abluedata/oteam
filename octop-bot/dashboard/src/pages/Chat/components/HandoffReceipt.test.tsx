import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import type { ChatMessage } from "../hooks/sseHelpers";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { ChiefFrame } from "./ChiefFrame";
import { ChatHandoffs } from "./ChatHandoffs";
import { HandoffSelection } from "./HandoffSelection";
import MessageList from "./MessageList";

vi.mock("../../../context/VoiceOutputContext", () => ({
  useVoiceOutputContext: () => ({ speakingId: null, speak: vi.fn() }),
}));
vi.mock("../../../hooks/useVoiceConfig", () => ({
  useVoiceConfig: () => ({ active: { stt: false }, loading: false }),
  cachedActiveVoice: () => null,
}));
vi.mock("../../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 1, username: "Ada" }),
}));
vi.mock("../../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "Asia/Shanghai",
}));
vi.mock("../../../components/Markdown/LazyMarkdown", () => ({
  default: ({ content }: { content: string }) => <p>{content}</p>,
}));

const failed: LinkedTaskMessage = {
  group_id: "case-1",
  link_id: 1,
  title: "排查只读工作区",
  request_text: "请只读排查 ai-team 的查询问题",
  source_kind: "chat_thread",
  source_id: "chat-1",
  agent_id: "chief",
  status: "failed",
  generation: 2,
  requirements_version: 3,
  run_id: "run1",
  personal_chat: true,
  workspace_id: "",
  workspace_name: "ai-team",
  project_id: "p",
  decider_id: 1,
  revoked: false,
  can_stop: false,
  pending: [],
  created_at: 1,
  selected_experts: ["候选专家"],
  execution_steps: [
    {
      agent: "expert",
      expert_name: "项目专家",
      runner: "direct",
      model: "",
      node: "draft-1",
      status: "failed",
      error: "external_tool_blocked",
    },
  ],
};

const openDetail = vi.fn();
const messages = [
  ["handoff:run1:2:2", "上个版本的回执"],
  ["ordinary", "这次派活没能完成。"],
  ["handoff:run1:2:3", "这次派活没能完成。"],
  ["handoff:run2:1:1", "整理完成。"],
].map(([id, content], i) => ({
  id,
  role: "assistant" as const,
  content,
  timestamp: i + 1,
  status: "done" as const,
}));

function chat(
  items: LinkedTaskMessage[],
  chief = "chief",
  transcript: ChatMessage[] = messages,
  showOrigin = false,
) {
  return (
    <MemoryRouter>
      <ChiefFrame
        chief={chief}
        threadId="chat-1"
        items={items}
        messages={transcript}
        className="main"
        dockOpen={false}
        onCloseDock={vi.fn()}
        openDetail={openDetail}
        refreshLinks={vi.fn()}
        rememberLinkedTask={vi.fn()}
      >
        <MessageList
          agentId={chief}
          messages={transcript}
          linkedTasks={showOrigin ? items : undefined}
          renderLinkedTasks={(slot) => (
            <ChatHandoffs
              chief
              items={slot}
              loading={false}
              onRefresh={vi.fn()}
              onOpenDetail={openDetail}
            />
          )}
        />
      </ChiefFrame>
    </MemoryRouter>
  );
}

function receipt(id: string) {
  return within(
    document.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!,
  );
}

it("binds a delayed failure to its own reply and opens the exact failed step", () => {
  const view = render(chat([{ ...failed, status: "running" }]));
  expect(screen.queryByText(failed.request_text!)).toBeNull();
  view.rerender(chat([failed]));
  const report = receipt("handoff:run1:2:3");
  expect(report.getByText(failed.request_text!)).toBeVisible();
  expect(report.queryByText("派活未完成")).toBeNull();
  expect(report.getByText(/超出了本次授权范围/)).toBeVisible();
  expect(report.getByText(/允许的操作/)).toBeVisible();
  expect(screen.queryByText(/候选专家/)).toBeNull();
  expect(screen.getAllByText(failed.request_text!)).toHaveLength(1);
  expect(report.queryByText("这次派活没能完成。")).toBeNull();
  expect(
    report
      .getAllByRole("button")
      .filter((el) => el.closest("[data-quote-body]")),
  ).toHaveLength(1);
  fireEvent.click(report.getByRole("button", { name: "查看失败步骤" }));
  expect(openDetail).toHaveBeenLastCalledWith("case-1", "draft-1");
});

it("keeps the original failure actionable until the matching assistant reply is delivered", () => {
  const task = {
    ...failed,
    source_message_id: "ordinary",
    delivery_status: "appended",
  };
  const pending = messages.slice(0, 2);
  const origin = () =>
    within(document.querySelector<HTMLElement>('[data-task-origin="case-1"]')!);
  const view = render(chat([task], "chief", pending, true));
  expect(origin().getByText(/已拦截/)).toBeVisible();
  expect(origin().getByRole("button", { name: "查看失败步骤" })).toBeVisible();
  for (const change of [
    { status: "streaming" as const },
    { status: "error" as const },
    { role: "user" as const },
    { content: " " },
  ]) {
    view.rerender(
      chat([task], "chief", [...pending, { ...messages[2], ...change }], true),
    );
    expect(origin().getByText(/已拦截/)).toBeVisible();
  }
  view.rerender(chat([task], "chief", messages, true));
  expect(origin().getAllByRole("button")).toHaveLength(1);
  expect(origin().queryByText(/已拦截|失败/)).toBeNull();
  expect(screen.getAllByRole("button", { name: "查看失败步骤" })).toHaveLength(
    1,
  );
  expect(receipt("handoff:run1:2:3").getByText(/允许的操作/)).toBeVisible();
  fireEvent.click(origin().getByRole("button", { name: /交给.*项目专家/ }));
  expect(screen.getByTestId("handoff-pane")).toHaveTextContent("项目专家");
  fireEvent.click(screen.getByRole("button", { name: "handoffPane.close" }));
});

it("keeps one task entry for a completed team and leaves the final answer free of controls", () => {
  const [step] = failed.execution_steps!;
  const task = {
    ...failed,
    status: "completed",
    strategy: "partition" as const,
    source_message_id: "ordinary",
    request_text: "请两位专家整理文档",
    run_id: "run2",
    generation: 1,
    requirements_version: 1,
    result_excerpt: "整理完成。",
    execution_steps: [
      step,
      { ...step, node: "draft-2", agent: "editor", expert_name: "文档专家" },
    ].map((s) => ({
      ...s,
      status: "completed",
      error: "",
      assignment: "冗余分工",
      session_id: "thr_" + s.agent,
    })),
  };
  render(chat([task], "chief", messages, true));
  const rows = document.querySelectorAll<HTMLElement>(
    '[data-task-origin="case-1"]',
  );
  expect(rows).toHaveLength(1);
  const origin = within(rows[0]);
  expect(origin.queryByText(/冗余分工|已完成/)).toBeNull();
  expect(
    receipt("handoff:run2:1:1").getByText(task.request_text),
  ).toBeVisible();
  expect(receipt("handoff:run2:1:1").getByText("整理完成。")).toBeVisible();
  expect(
    receipt("handoff:run2:1:1").getByText(/文档专家.*第 1 轮.*小o汇总/),
  ).toBeVisible();
  fireEvent.click(origin.getByRole("button"));
  const panel = within(screen.getByTestId("handoff-pane"));
  expect(panel.getByText("整理完成。")).toBeVisible();
  expect(panel.getByRole("button", { name: "团队汇总" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(panel.getByRole("button", { name: "文档专家" })).toBeVisible();
});

it("does not suggest changing workspace scope for an unverified approval", () => {
  render(
    chat([
      {
        ...failed,
        execution_steps: [
          {
            ...failed.execution_steps![0],
            error: "external_approval_unverified",
          },
        ],
      },
    ]),
  );
  expect(screen.getByText(/无需重新授权工作区/)).toBeVisible();
  expect(screen.queryByText(/允许的操作/)).toBeNull();
});

it("suggests providing material for a text-only task and preserves an unknown failure report", () => {
  const view = render(chat([{ ...failed, workspace_name: "" }]));
  expect(screen.getByText(/只根据这些材料分析/)).toBeVisible();
  expect(screen.queryByText(/只读指定文件/)).toBeNull();
  view.rerender(
    chat([
      {
        ...failed,
        execution_steps: [
          { ...failed.execution_steps![0], error: "unknown_evidence" },
        ],
      },
    ]),
  );
  const report = receipt("handoff:run1:2:3");
  expect(report.getByText("这次派活没能完成。")).toBeVisible();
  expect(report.queryByText(/unknown_evidence/)).toBeNull();
  expect(report.queryByText(/该步骤未完成/)).toBeNull();
});

it("links the failure at the origin even without an expert thread and preserves successful peers", () => {
  const [step] = failed.execution_steps!;
  const select = vi.fn();
  render(
    <MemoryRouter>
      <HandoffSelection.Provider value={select}>
        <ChatHandoffs
          chief
          loading={false}
          onRefresh={vi.fn()}
          onOpenDetail={openDetail}
          items={[
            {
              ...failed,
              execution_steps: [
                {
                  ...step,
                  agent: "peer",
                  node: "draft-0",
                  expert_name: "文档专家",
                  status: "completed",
                  error: "",
                  executor_ack: "responded",
                },
                step,
              ],
            },
          ]}
        />
      </HandoffSelection.Provider>
    </MemoryRouter>,
  );
  expect(screen.getByText("已回复")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "查看失败步骤" }));
  expect(openDetail).toHaveBeenLastCalledWith("case-1", "draft-1");
  expect(select).not.toHaveBeenCalled();
});

it("opens overall progress when no failed step is available", () => {
  render(chat([{ ...failed, execution_steps: [] }]));
  const report = receipt("handoff:run1:2:3");
  expect(report.getByText("这次派活没能完成。")).toBeVisible();
  expect(report.queryByText(/允许的操作/)).toBeNull();
  fireEvent.click(report.getByRole("button", { name: "查看进度" }));
  expect(openDetail).toHaveBeenLastCalledWith("case-1", undefined);
});

it("keeps partial results, omits raw errors, and separates a concurrent success", () => {
  const done = {
    ...failed,
    title: "整理文档",
    request_text: undefined,
    group_id: "case-2",
    run_id: "run2",
    generation: 1,
    requirements_version: 1,
    status: "completed",
    result_excerpt: "整理完成。",
    execution_steps: [],
  };
  const [step] = failed.execution_steps!;
  render(
    chat([
      done,
      {
        ...failed,
        execution_steps: [
          {
            ...step,
            status: "completed",
            node: "draft-0",
            expert_name: "其他专家",
          },
          { ...step, error: "opaque_private_evidence" },
        ],
      },
    ]),
  );
  const report = receipt("handoff:run1:2:3");
  expect(report.getByText("这次派活没能完成。")).toBeVisible();
  expect(report.queryByText(/其他专家/)).toBeNull();
  expect(screen.queryByText(/opaque_private_evidence/)).toBeNull();
  const success = receipt("handoff:run2:1:1");
  expect(success.getByText(done.title)).toBeVisible();
  expect(success.getByText("整理完成。")).toBeVisible();
  expect(success.queryByText(/失败/)).toBeNull();
  expect(success.queryByText("已完成")).toBeNull();
  expect(
    success.queryByRole("button", { name: /查看进度|交付结果/ }),
  ).toBeNull();
});

it("shows only the original reply when the association is missing or no longer valid", () => {
  const view = render(chat([failed]));
  expect(screen.getByText(failed.request_text!)).toBeVisible();
  for (const change of [
    { revoked: true },
    { personal_chat: false },
    { agent_id: "someone-else" },
    { source_id: "other-thread" },
    { source_kind: "bot_group" as const },
    { generation: 4 },
    { requirements_version: 4 },
  ]) {
    view.rerender(chat([{ ...failed, ...change }]));
    expect(screen.queryByText(failed.request_text!)).toBeNull();
    expect(
      receipt("handoff:run1:2:3").getByText("这次派活没能完成。"),
    ).toBeVisible();
  }
  view.rerender(chat([failed], ""));
  expect(screen.queryByText(failed.request_text!)).toBeNull();
});

it("refreshes live workspace activity and replaces it with the final result", () => {
  const step = { ...failed.execution_steps![0], status: "running", error: "" };
  const task = {
    ...failed,
    source_message_id: "ordinary",
    status: "running",
    execution_steps: [step],
  };
  const show = (item: LinkedTaskMessage) =>
    chat([item], "chief", messages.slice(0, 2), true);
  const view = render(show(task));
  fireEvent.click(
    within(
      document.querySelector<HTMLElement>('[data-task-origin="case-1"]')!,
    ).getByRole("button", { name: /交给.*项目专家/ }),
  );
  const pane = screen.getByTestId("handoff-pane");
  expect(pane).toHaveTextContent("running");
  const active = {
    ...step,
    workspace_activity: { count: 58, last_tool: "grep" },
  };
  view.rerender(show({ ...task, execution_steps: [active] }));
  expect(pane).toHaveTextContent("58");
  expect(pane).toHaveTextContent("grep");
  view.rerender(
    show({
      ...task,
      status: "completed",
      strategy: "single",
      result_excerpt: "已完成调整",
      execution_steps: [{ ...step, status: "completed" }],
    }),
  );
  expect(pane).toHaveTextContent("已完成调整");
  expect(pane).not.toHaveTextContent("grep");
});
