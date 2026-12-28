import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import {
  organizationMessagesApi,
  type LinkedTaskMessage,
} from "../../../api/modules/organizationMessages";
import { handoffMessageId } from "../utils/taskConversations";
import { ChiefFrame } from "./ChiefFrame";
import { HandoffReceipt } from "./HandoffReceipt";
import { MiraBubbleHoverActions } from "./MiraChromeControls";

const account = vi.hoisted(() => ({ id: 11 }));
vi.mock("../../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => account,
}));
vi.mock("../../../hooks/useVoiceConfig", () => ({
  useVoiceConfig: () => ({ active: { stt: false }, loading: false }),
  cachedActiveVoice: () => null,
}));
vi.mock("../../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "Asia/Shanghai",
}));
afterEach(() => {
  vi.restoreAllMocks();
  account.id = 11;
  sessionStorage.clear();
  localStorage.clear();
});

function task(n: number): LinkedTaskMessage {
  return {
    link_id: n,
    group_id: "work" + n,
    run_id: "run" + n,
    title: "文档" + n,
    source_id: "thread",
    agent_id: "chief",
    source_kind: "chat_thread",
    project_id: "",
    workspace_id: "",
    strategy: "single",
    personal_chat: true,
    status: "completed",
    decider_id: 11,
    generation: 2,
    requirements_version: 4,
    can_stop: false,
    pending: [],
    revoked: false,
    created_at: n,
    result_excerpt: "相同的回执",
    selected_experts: ["文档专家"],
    selected_expert_ids: ["doc"],
  };
}
const old = task(1);
const latest = task(2);
const child = { ...task(3), parent_task_id: old.group_id };
const quoted = handoffMessageId(old);
const label = "引用回复";

it.each([
  ["doc", "自行处理"],
  ["qa", "点名转交"],
])(
  "credits the real assignee %s in a direct expert receipt",
  (recipient, credit) => {
    const item = { ...old, agent_id: "doc", selected_expert_ids: [recipient] };
    render(
      <MemoryRouter>
        <ChiefFrame
          expertBoard={{
            expert: "doc",
            items: [item],
            refresh: vi.fn(),
            remember: vi.fn(),
          }}
          threadId="thread"
          messages={[
            {
              id: quoted,
              content: "已交付",
              status: "done",
              role: "assistant",
              timestamp: 1,
            },
          ]}
          className="main"
          dockOpen={false}
          onCloseDock={vi.fn()}
          openDetail={vi.fn()}
          refreshLinks={vi.fn()}
          rememberLinkedTask={vi.fn()}
        >
          <HandoffReceipt messageId={quoted}>已交付</HandoffReceipt>
        </ChiefFrame>
      </MemoryRouter>,
    );
    expect(screen.getByText(new RegExp(credit))).toBeVisible();
    expect(screen.queryByText(/小o转交/)).toBeNull();
  },
);

function frame(items = [old, latest], id = quoted, source = "thread") {
  const plain = vi.fn(),
    delegate = vi.fn(),
    refresh = vi.fn().mockResolvedValue(undefined),
    remember = vi.fn();
  const renderChat = (rows: LinkedTaskMessage[], thread: string) => (
    <MemoryRouter>
      <ChiefFrame
        chief="chief"
        threadId={thread}
        items={rows}
        messages={[
          {
            id,
            content: "相同的回执",
            status: "done",
            role: "assistant",
            timestamp: 1,
          },
        ]}
        className="main"
        dockOpen={false}
        onCloseDock={vi.fn()}
        openDetail={vi.fn()}
        refreshLinks={refresh}
        rememberLinkedTask={remember}
        onDelegateFollowUp={delegate}
      >
        <MiraBubbleHoverActions
          meta={{ id, content: "相同的回执", role: "assistant" }}
          getTasks={() => rows}
          onQuote={plain}
          onOpenDetail={vi.fn()}
        />
        <textarea aria-label="普通草稿" defaultValue="未发送" />
      </ChiefFrame>
    </MemoryRouter>
  );
  const mounted = render(renderChat(items, source));
  return {
    plain,
    delegate,
    refresh,
    remember,
    change: (rows: LinkedTaskMessage[], thread = source) =>
      mounted.rerender(renderChat(rows, thread)),
  };
}

it("quotes the exact matching receipt, keeps plain drafts separate and never sends snippet text", async () => {
  const submit = vi
    .spyOn(organizationMessagesApi, "continueTask")
    .mockResolvedValue(child);
  const { plain, delegate, remember } = frame([latest, old]);
  fireEvent.click(screen.getByLabelText(label));
  expect(plain).not.toHaveBeenCalled();
  const pane = within(screen.getByTestId("handoff-pane"));
  const badge = pane.getByTestId("quoted-receipt");
  expect(badge).toHaveTextContent(/#1.*文档1.*相同的回执/);
  const field = pane.getByRole("textbox");
  expect(field).toHaveFocus();
  fireEvent.change(field, { target: { value: "按原要求续做" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() => expect(remember).toHaveBeenCalledWith(child));
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({
      source_id: "thread",
      task_id: old.group_id,
      expert_id: "doc",
      run_id: old.run_id,
      generation: 2,
      requirements_version: 4,
      quote: { link_id: 1, message_id: quoted },
      text: "按原要求续做",
    }),
  );
  expect(delegate).not.toHaveBeenCalled();
  expect(screen.getByLabelText("普通草稿")).toHaveValue("未发送");
  expect(screen.queryByTestId("quoted-receipt")).toBeNull();
});

it.each([
  ["missing", [latest]],
  ["other user", [{ ...old, decider_id: 12 }]],
  ["other thread", [{ ...old, source_id: "other" }]],
  ["other agent", [{ ...old, agent_id: "other" }]],
  ["expired", [{ ...old, requirements_version: 5 }]],
  ["revoked", [{ ...old, revoked: true }]],
  ["archived", [{ ...old, archived_at: 10 }]],
  ["duplicate receipt", [old, { ...latest, run_id: old.run_id }]],
  ["later round", [old, child]],
  ["unavailable expert", [{ ...old, selected_expert_ids: [] }]],
] as const)(
  "does not downgrade a %s receipt to an ordinary quote",
  (_case, rows) => {
    const { plain, delegate } = frame([...rows] as LinkedTaskMessage[]);
    const button = screen.getByLabelText(label);
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(plain).not.toHaveBeenCalled();
    expect(delegate).not.toHaveBeenCalled();
    expect(screen.queryByTestId("handoff-pane")).toBeNull();
  },
);

it("pins the quoted version during editing and never follows another revision automatically", async () => {
  const send = vi
    .spyOn(organizationMessagesApi, "continueTask")
    .mockRejectedValue(new Error());
  const { change, delegate } = frame();
  fireEvent.click(screen.getByLabelText(label));
  const pane = within(screen.getByTestId("handoff-pane"));
  const field = pane.getByRole("textbox");
  fireEvent.change(field, { target: { value: "保留这份草稿" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() => expect(pane.getByRole("alert")).toBeVisible());
  expect(field).toHaveValue("保留这份草稿");
  change([{ ...old, generation: 3 }, latest]);
  expect(pane.queryByRole("textbox")).toBeNull();
  expect(send).toHaveBeenCalledTimes(1);
  expect(delegate).not.toHaveBeenCalled();
  change([old, latest], "other");
  expect(screen.queryByTestId("quoted-receipt")).toBeNull();
  expect(screen.queryByDisplayValue("保留这份草稿")).toBeNull();
});

it("keeps ordinary quoted text in the main composer", () => {
  const { plain } = frame([old], "ordinary");
  fireEvent.click(screen.getByLabelText(label));
  expect(plain).toHaveBeenCalledWith("> 相同的回执\n\n");
  expect(screen.queryByTestId("handoff-pane")).toBeNull();
});

it("drops the quote when leaving the original thread, even when returning", () => {
  const { change } = frame();
  fireEvent.click(screen.getByLabelText(label));
  expect(screen.getByTestId("quoted-receipt")).toBeVisible();
  change([old, latest], "other");
  expect(screen.queryByTestId("handoff-pane")).toBeNull();
  change([old, latest]);
  expect(screen.queryByTestId("quoted-receipt")).toBeNull();
});

it("removes the explicit quote without deleting the typed follow-up", async () => {
  frame();
  fireEvent.click(screen.getByLabelText(label));
  const pane = within(screen.getByTestId("handoff-pane"));
  const field = pane.getByRole("textbox");
  fireEvent.change(field, { target: { value: "我的补充" } });
  await act(async () => {
    fireEvent.click(pane.getByText("取消引用"));
  });
  expect(pane.queryByTestId("quoted-receipt")).toBeNull();
  expect(field).toHaveValue("我的补充");
});

it.each([
  { decider_id: 12 },
  { personal_chat: false },
  { revoked: true },
  { archived_at: 24 },
  { parent_task_id: latest.group_id },
])(
  "rejects a mismatched continuation response %o and keeps the draft",
  async (override) => {
    vi.spyOn(organizationMessagesApi, "continueTask").mockResolvedValue({
      ...child,
      ...override,
    });
    const { remember, delegate } = frame();
    fireEvent.click(screen.getByLabelText(label));
    const pane = within(screen.getByTestId("handoff-pane"));
    const field = pane.getByRole("textbox");
    fireEvent.change(field, { target: { value: "保留这份草稿" } });
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(remember).not.toHaveBeenCalled();
    expect(pane.getByRole("alert")).toBeVisible();
    expect(field).toHaveValue("保留这份草稿");
    expect(pane.getByTestId("quoted-receipt")).toBeVisible();
    expect(delegate).not.toHaveBeenCalled();
  },
);

it.each(["thread", "account"])(
  "never writes a delayed receipt into another %s",
  async (mode) => {
    let finish!: () => void;
    vi.spyOn(organizationMessagesApi, "continueTask").mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(child);
        }),
    );
    const { change, remember, refresh } = frame();
    fireEvent.click(screen.getByLabelText(label));
    const input = within(screen.getByTestId("handoff-pane")).getByRole(
      "textbox",
    );
    fireEvent.change(input, { target: { value: "继续这份" } });
    fireEvent.keyDown(input, { key: "Enter" });
    if (mode === "account") account.id++;
    change([old, latest], mode === "thread" ? "elsewhere" : "thread");
    await act(async () => {
      finish();
    });
    expect(remember).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.queryByTestId("handoff-pane")).toBeNull();
    expect(screen.getByLabelText(label)).toBeDisabled();
  },
);

it("does not reopen the previous account's personal task through a stale detail button", () => {
  const { change } = frame();
  account.id++;
  change([old, latest]);
  const detail = screen.queryByLabelText("在右侧打开完整对话");
  if (detail) fireEvent.click(detail);
  expect(screen.queryByTestId("handoff-pane")).toBeNull();
});
