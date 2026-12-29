import { useState } from "react";
import * as http from "../../../api/request";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  act,
  fireEvent,
  render,
  renderHook,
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
import { octopThreadsApi } from "../../../api/modules/octopThreads";
import { MiraLeftHeaderBar } from "./MiraChromeControls";
import { useTaskArchive } from "../hooks/useTaskQueue";
import { ChiefFrame } from "./ChiefFrame";
import { useHandoffSelection } from "./HandoffSelection";

vi.mock("../../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 11, permissions: ["chat", "octop_bot"] }),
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
  localStorage.clear();
  sessionStorage.clear();
});
function task(
  n: number,
  status: string,
  extra: Partial<LinkedTaskMessage> = {},
): LinkedTaskMessage {
  return {
    link_id: n,
    group_id: "group" + n,
    run_id: "run" + n,
    title: "事项" + n,
    source_id: "thread",
    agent_id: "chief",
    source_kind: "chat_thread",
    project_id: "",
    workspace_id: "",
    strategy: "single",
    personal_chat: true,
    status,
    decider_id: 11,
    generation: 1,
    requirements_version: 1,
    can_stop: false,
    pending: [],
    revoked: false,
    created_at: n,
    selected_experts: ["工程专家"],
    selected_expert_ids: ["dev"],
    ...extra,
  };
}
const done = task(1, "completed");
const waiting = task(2, "waiting", {
  question_id: "q",
  question_text: "需要审核哪月？",
  selected_experts: ["文档专家"],
  selected_expert_ids: ["doc"],
});
const running = task(3, "running");
const failed = task(4, "failed");
const paused = task(5, "paused");

function bars(tasks: LinkedTaskMessage[], showUtilityRail = true) {
  const detail = vi.fn(),
    refresh = vi.fn().mockResolvedValue(undefined);
  const request = vi
    .spyOn(http, "request")
    .mockImplementation(async (url, init) => {
      if (!url.endsWith("/archive")) throw new Error("unexpected URL");
      const body = JSON.parse(String(init?.body));
      return {
        items: tasks
          .filter((item) => item.group_id === body.task_id)
          .map((item) => ({
            ...item,
            archived_at: body.archived ? 42 : undefined,
          })),
      };
    });
  function QueueChat() {
    const [items, setItems] = useState(tasks);
    return (
      <ChiefFrame
        className="main"
        chief="chief"
        threadId="thread"
        items={items}
        showUtilityRail={showUtilityRail}
        dockOpen={false}
        onCloseDock={vi.fn()}
        openDetail={detail}
        rememberLinkedTask={(next) =>
          setItems((prev) =>
            prev.map((item) => (item.group_id === next.group_id ? next : item)),
          )
        }
        refreshLinks={refresh}
      >
        <MiraLeftHeaderBar
          tasks={items}
          showTaskQueue={!showUtilityRail}
          searchOpen={false}
          onToggleSearch={vi.fn()}
          profileLabel="个人"
          onOpenProfile={vi.fn()}
          onOpenDetail={detail}
        />
      </ChiefFrame>
    );
  }
  return {
    ...render(
      <MemoryRouter>
        <QueueChat />
      </MemoryRouter>,
    ),
    request,
    refresh,
  };
}
it("reads the server archive on a fresh device and restores the exact revision", async () => {
  const { request, refresh } = bars([{ ...done, archived_at: 42 }, failed]);
  fireEvent.click(screen.getByLabelText("任务队列"));
  fireEvent.click(await screen.findByRole("button", { name: /归档记录/ }));
  fireEvent.click(await screen.findByLabelText("恢复 事项1"));
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(request).toHaveBeenCalledWith(
    "/organization/chat-coordination/archive",
    expect.objectContaining({ method: "POST" }),
  );
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({
    task_id: "group1",
    source_id: "thread",
    link_id: 1,
    run_id: "run1",
    generation: 1,
    requirements_version: 1,
    archived: false,
  });
  fireEvent.click(screen.getByRole("button", { name: /当前队列/ }));
  await waitFor(() => expect(screen.getByText("事项1")).toBeVisible());
});

it("keeps restored tasks read-only until the server acknowledges the change", async () => {
  const { request, refresh } = bars([{ ...done, archived_at: 42 }, failed]);
  let complete!: () => void;
  request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = () => resolve({ items: [done] });
      }),
  );
  fireEvent.click(screen.getByLabelText("任务队列"));
  fireEvent.click(await screen.findByRole("button", { name: /归档记录/ }));
  fireEvent.click(await screen.findByLabelText("恢复 事项1"));
  expect(screen.getByLabelText("任务队列")).toHaveTextContent("0/1");
  expect(screen.getByLabelText("恢复 事项1")).toBeDisabled();
  await act(async () => {
    complete();
  });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText("任务队列")).toHaveTextContent("1/2");
});

it.each(["changed", "revoked", "other scope"])(
  "discards stale archive responses after %s",
  async (reason) => {
    const remember = vi.fn(),
      refresh = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(organizationMessagesApi, "archiveTask").mockResolvedValue({
      items: [{ ...done, archived_at: 42 }],
    });
    const { result, rerender } = renderHook(
      ({ item, scope }) => useTaskArchive([item], scope, 11, remember, refresh),
      {
        initialProps: { item: done, scope: "original" },
      },
    );
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.archive(done, true);
    });
    rerender({
      item: {
        ...done,
        generation: reason === "changed" ? 2 : 1,
        revoked: reason === "revoked",
      },
      scope: reason === "other scope" ? "other" : "original",
    });
    await act(async () => {
      await pending;
    });
    expect(remember).not.toHaveBeenCalled();
    expect(result.current.items[0].archived_at).toBeFalsy();
  },
);

it.each([true, false])(
  "rolls both queue surfaces back when the server rejects archived=%s",
  async (archiving) => {
    const { request } = bars([
      { ...done, archived_at: archiving ? undefined : 42 },
      failed,
    ]);
    request.mockRejectedValueOnce(new Error("conflict"));
    fireEvent.click(screen.getByLabelText("任务队列"));
    if (!archiving)
      fireEvent.click(await screen.findByRole("button", { name: /归档记录/ }));
    fireEvent.click(
      await screen.findByLabelText(archiving ? "归档 事项1" : "恢复 事项1"),
    );
    await waitFor(() => expect(screen.getByRole("alert")).toBeVisible());
    expect(screen.getByText("事项1")).toBeVisible();
    expect(screen.getByLabelText("任务队列")).toHaveTextContent(
      archiving ? "1/2" : "0/1",
    );
    expect(request).toHaveBeenCalledTimes(1);
  },
);

it("does not offer private archive actions on a shared task or a different owner's record", async () => {
  bars([
    { ...done, personal_chat: false },
    { ...failed, decider_id: 12 },
  ]);
  fireEvent.click(screen.getByLabelText("任务队列"));
  await screen.findByRole("searchbox");
  expect(screen.queryByLabelText(/归档 事项/)).toBeNull();
});

it("opens archived cards as read-only history without a fallback to the coordinator", async () => {
  const { side, send } = await openSplit({ ...done, archived_at: 42 });
  expect(side.queryByRole("textbox")).toBeNull();
  expect(side.getByText(/已归档/)).toBeVisible();
  expect(send).not.toHaveBeenCalled();
});

it("renders only one task queue entry when the right utility rail is enabled", () => {
  const desktop = bars([done, running], true);
  expect(screen.getAllByRole("button", { name: "任务队列" })).toHaveLength(1);
  expect(screen.getByTestId("mira-right-utility-rail")).toBeInTheDocument();
  expect(screen.queryByTestId("mira-running-tasks-pill")).toBeNull();
  desktop.unmount();

  bars([done, running], false);
  expect(screen.queryByTestId("mira-right-utility-rail")).toBeNull();
  expect(screen.getByTestId("mira-running-tasks-pill")).toBeInTheDocument();
});

it("ranks pending answers first and counts running, paused and expired separately", async () => {
  bars(
    [
      done,
      failed,
      paused,
      running,
      task(7, "waiting", { question_text: "已过期", question_expired: true }),
      waiting,
    ],
    false,
  );
  const top = screen.getByTestId("mira-running-tasks-pill");
  expect(top).toHaveTextContent("待回答 1");
  expect(top).toHaveTextContent("运行中 1");
  fireEvent.click(top);
  const rows = await screen.findAllByTestId("queue-task");
  expect(rows[0]).toHaveTextContent("需要审核哪月");
  expect(rows[1]).toHaveTextContent("事项3");
  expect(rows[0]).toHaveTextContent("待回答");
});
it("groups linked rounds, searches by expert and restores archived failures without hiding future revisions", async () => {
  const next = task(6, "completed", {
    parent_task_id: "group1",
    result_excerpt: "第一次补充内容",
  });
  const view = bars([done, failed, next, waiting]);
  fireEvent.click(screen.getByLabelText("任务队列"));
  const search = await screen.findByRole("searchbox");
  expect(screen.getAllByTestId("queue-task")).toHaveLength(3);
  await waitFor(() => expect(screen.getByText(/2 轮/)).toBeVisible());
  fireEvent.change(search, { target: { value: "文档专家" } });
  expect(screen.getAllByTestId("queue-task")).toHaveLength(1);
  await waitFor(() => expect(screen.getByText("事项2")).toBeVisible());
  fireEvent.change(search, { target: { value: "" } });
  fireEvent.click(screen.getByLabelText("归档 事项4"));
  expect(screen.queryByText("事项4")).toBeNull();
  expect(screen.getByLabelText("任务队列")).toHaveTextContent("1/2");
  fireEvent.click(screen.getByRole("button", { name: /归档记录/ }));
  await waitFor(() =>
    expect(screen.getByLabelText("恢复 事项4")).toBeEnabled(),
  );
  fireEvent.click(screen.getByLabelText("恢复 事项4"));
  fireEvent.click(screen.getByRole("button", { name: /当前队列/ }));
  await waitFor(() =>
    expect(screen.getByLabelText("归档 事项4")).toBeEnabled(),
  );
  fireEvent.click(screen.getByLabelText("归档 事项4"));
  await waitFor(() => expect(view.request).toHaveBeenCalledTimes(3));
  view.unmount();
  bars([{ ...failed, generation: 2 }]);
  fireEvent.click(screen.getByLabelText("任务队列"));
  await waitFor(() => expect(screen.getByText("事项4")).toBeVisible());
});
it("keeps archive and restore usable when storage is readable but full", async () => {
  const failure = task(73, "failed");
  bars([failure, done]);
  fireEvent.click(screen.getByLabelText("任务队列"));
  const button = await screen.findByLabelText("归档 事项73");
  const write = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
  try {
    fireEvent.click(button);
    expect(screen.queryByText("事项73")).toBeNull();
    expect(screen.getByLabelText("任务队列")).toHaveTextContent("1/1");
    fireEvent.click(screen.getByRole("button", { name: /归档记录/ }));
    await waitFor(() =>
      expect(screen.getByLabelText("恢复 事项73")).toBeEnabled(),
    );
    fireEvent.click(screen.getByLabelText("恢复 事项73"));
    fireEvent.click(screen.getByRole("button", { name: /当前队列/ }));
    await waitFor(() => expect(screen.getByText("事项73")).toBeVisible());
  } finally {
    write.mockRestore();
  }
});
it("does not count an unanswered question or a paused task as running", () => {
  bars([waiting, paused], false);
  expect(screen.getByTestId("mira-running-tasks-pill")).not.toHaveTextContent(
    "运行中",
  );
});

async function openSplit(item: LinkedTaskMessage) {
  const send = vi.fn().mockResolvedValue(true);
  render(
    <MemoryRouter>
      <ChiefFrame
        className="test"
        items={[item]}
        chief="chief"
        threadId="thread"
        showUtilityRail
        dockOpen={false}
        onCloseDock={vi.fn()}
        openDetail={vi.fn()}
        rememberLinkedTask={vi.fn()}
        refreshLinks={vi.fn()}
        onDelegateFollowUp={send}
      >
        <div>左侧</div>
      </ChiefFrame>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByLabelText("任务队列"));
  if (item.archived_at)
    fireEvent.click(await screen.findByRole("button", { name: /归档记录/ }));
  fireEvent.click(await screen.findByText(item.title));
  return { send, side: within(await screen.findByTestId("handoff-pane")) };
}

it("shows each answered expert question before the corresponding user answer after completion", async () => {
  const { side } = await openSplit({
    ...done,
    request_text: "查月报",
    guidance_history: ["只看国内", "六月", "合并"],
    question_history: ["", "需要审核哪月？", "分开还是合并？"],
    result_excerpt: "复核完成",
  });
  const pane = screen.getByTestId("handoff-pane");
  const q = side.getByText("需要审核哪月？");
  expect(q.closest("article")).not.toBe(
    side.getByText("六月").closest("article"),
  );
  expect(pane).toHaveTextContent(
    /只看国内.*需要审核哪月？.*六月.*分开还是合并？.*合并.*复核完成/s,
  );
});

const planning = task(51, "running", {
  strategy: "partition",
  selected_expert_ids: ["dev", "doc", "idle"],
  selected_experts: ["工程专家", "文档专家", "候选专家"],
  execution_steps: [],
});
it("does not label a planning team as its first candidate", async () => {
  bars([planning]);
  fireEvent.click(screen.getByLabelText("任务队列"));
  const row = await screen.findByTestId("queue-task");
  expect(row).toHaveTextContent("团队分工中");
  expect(row).not.toHaveTextContent(/工程专家|候选专家/);
});
it("opens the coordinating conversation while the team is still planning", async () => {
  const { side } = await openSplit(planning);
  expect(side.getAllByText("团队汇总")[0]).toBeVisible();
  expect(side.queryByText(/工程专家|候选专家/)).toBeNull();
  expect(side.queryByRole("navigation", { name: "选择追问对象" })).toBeNull();
});

it("opens a team at its synthesis and allows explicit coordinator or individual follow-ups", async () => {
  const team = task(8, "completed", {
    strategy: "explicit",
    selected_expert_ids: ["dev", "doc", "idle"],
    selected_experts: ["工程专家", "文档专家", "未参加"],
    result_excerpt: "合并验收不通过",
    execution_steps: [
      {
        node: "one",
        agent: "dev",
        expert_name: "工程专家",
        status: "completed",
        model: "c",
        runner: "codex",
        assignment: "核对数字",
      },
      {
        node: "two",
        agent: "doc",
        expert_name: "文档专家",
        status: "completed",
        model: "d",
        runner: "codex",
        assignment: "复核结论",
      },
    ],
  });
  const { side, send } = await openSplit(team);
  expect(side.getByText("合并验收不通过")).toBeVisible();
  expect(side.queryByText("未参加")).toBeNull();
  expect(side.getByRole("button", { name: "工程专家" })).toBeVisible();
  const target = side.getByRole("button", { name: "文档专家" });
  const field = side.getByRole("textbox");
  expect(field.getAttribute("placeholder")).toContain("小o");
  fireEvent.change(field, { target: { value: "核对汇总" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send.mock.calls[0][0]).not.toContain("@工程专家");
  fireEvent.click(target);
  const next = within(screen.getByTestId("handoff-pane"));
  expect(next.getByText("复核结论")).toBeVisible();
  expect(next.getByRole("textbox").getAttribute("placeholder")).toContain(
    "文档专家",
  );
  fireEvent.change(next.getByRole("textbox"), {
    target: { value: "补充一条标准" },
  });
  fireEvent.keyDown(next.getByRole("textbox"), { key: "Enter" });
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send.mock.calls[1][0]).toContain("@文档专家");
});

it("only fetches an authorized image after a click, scoped to the selected round", async () => {
  const load = vi
    .spyOn(organizationMessagesApi, "material")
    .mockResolvedValue(new Blob(["preview"], { type: "image/png" }));
  const make = vi.fn().mockReturnValue("blob:round");
  const revoke = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = make;
      static revokeObjectURL = revoke;
    },
  );
  try {
    const { side } = await openSplit({
      ...done,
      image_count: 1,
      request_text: "读图",
    });
    expect(load).not.toHaveBeenCalled();
    fireEvent.click(side.getByRole("button", { name: /查看附图/ }));
    expect(load).toHaveBeenCalledWith(
      "thread",
      "group1",
      0,
      expect.any(AbortSignal),
    );
    expect(await side.findByRole("img", { name: /附图/ })).toHaveAttribute(
      "src",
      "blob:round",
    );
    fireEvent.click(side.getByRole("button", { name: /收起附图/ }));
    expect(revoke).toHaveBeenCalledWith("blob:round");
  } finally {
    vi.unstubAllGlobals();
    load.mockRestore();
  }
});
it("renders plain text literally and preserves the complete delivered excerpt", async () => {
  const load = vi.spyOn(organizationMessagesApi, "material").mockResolvedValue(
    new Blob(["青色纸杯 17 个 <strong>原文</strong>"], {
      type: "text/plain",
    }),
  );
  try {
    const { side } = await openSplit({
      ...done,
      text_filename: "cups.txt",
      request_text: "合计",
      result_excerpt: "甲".repeat(256) + "尾部内容",
    });
    fireEvent.click(side.getByRole("button", { name: /cups.txt/ }));
    const material = await side.findByText(/青色纸杯 17 个/);
    expect(material).toHaveTextContent("<strong>原文</strong>");
    expect(material.querySelector("strong")).toBeNull();
    fireEvent.click(side.getByText("产物"));
    expect(side.getAllByText(/尾部内容/)).toHaveLength(2);
  } finally {
    load.mockRestore();
  }
});

it.each([false, true])(
  "never fetches an internal question as the expert's delivery (expired %s)",
  async (expired) => {
    const history = vi
      .spyOn(octopThreadsApi, "history")
      .mockRejectedValue(new Error("unexpected history"));
    try {
      const { side } = await openSplit({
        ...waiting,
        question_expired: expired,
        execution_steps: [
          {
            agent: "doc",
            expert_name: "文档专家",
            status: "completed",
            node: "draft-0",
            session_id: "thr_question",
            executor_ack: "responded",
            runner: "codex",
            model: "m",
          },
        ],
      });
      expect(history).not.toHaveBeenCalled();
      expect(
        side.getAllByText(expired ? "提问已过期" : "需要审核哪月？"),
      ).toHaveLength(1);
      if (expired) expect(side.queryByText("需要审核哪月？")).toBeNull();
    } finally {
      history.mockRestore();
    }
  },
);

function OriginalLink() {
  const select = useHandoffSelection();
  return <button onClick={() => select?.("group1", "dev")}>第一个回执</button>;
}

it("follows a new round in the pane and rail, while an explicitly reopened old receipt keeps its own delivery", async () => {
  const detail = vi.fn();
  const first = {
    ...done,
    request_text: "初始要求",
    result_excerpt: "第一轮结果",
  };
  const second = task(2, "completed", {
    parent_task_id: "group1",
    request_text: "续问",
    result_excerpt: "第二轮结果",
  });
  const third = task(3, "completed", {
    parent_task_id: "group2",
    request_text: "第三问",
    result_excerpt: "第三轮结果",
  });
  const view = (items: LinkedTaskMessage[]) => (
    <MemoryRouter>
      <ChiefFrame
        className="test"
        items={items}
        chief="chief"
        threadId="thread"
        showUtilityRail
        dockOpen={false}
        onCloseDock={vi.fn()}
        openDetail={detail}
        rememberLinkedTask={vi.fn()}
        refreshLinks={vi.fn()}
      >
        <OriginalLink />
      </ChiefFrame>
    </MemoryRouter>
  );
  const mounted = render(view([first]));
  const side = () => within(screen.getByTestId("handoff-pane"));
  const expectResult = (id: string) => {
    fireEvent.click(screen.getByLabelText("产物"));
    expect(detail).toHaveBeenLastCalledWith(id, undefined, true);
  };
  fireEvent.click(screen.getByText("第一个回执"));
  expectResult("group1");
  mounted.rerender(view([first, second]));
  expect(side().getByText("第二轮结果")).toBeVisible();
  expectResult("group2");
  mounted.rerender(view([first, second, third]));
  expectResult("group3");
  fireEvent.change(side().getByRole("textbox"), {
    target: { value: "未发的草稿" },
  });
  fireEvent.click(screen.getByText("第一个回执"));
  expect(side().getByText("第一轮结果")).toBeVisible();
  expect(side().queryByText("第三轮结果")).toBeNull();
  expect(side().queryByRole("textbox")).toBeNull();
  expectResult("group1");
  fireEvent.click(side().getByRole("button", { name: /回到最新一轮/ }));
  expect(await side().findByDisplayValue("未发的草稿")).toBeVisible();
  expectResult("group3");
});

it("aligns follow-up avatars with the request and keeps a resizable column even on avatar fallback", async () => {
  const answer =
    "【QA27R-J】回复刚才功能文档梳理专家的提问：我选白帆。" +
    "https://example.org/" +
    "a".repeat(140);
  const question = "产品名选青松还是白帆？".repeat(5);
  const { side } = await openSplit({
    ...done,
    request_text: "提问",
    question_history: [question],
    guidance_history: [answer],
  });
  for (const text of [question, answer]) {
    const bubble = side.getByText(text);
    const row = bubble.closest("article")!;
    expect(row).toHaveTextContent(text);
    // Match the request/result columns for both speakers, including history.
    expect(row.children).toHaveLength(2);
    expect(row.lastElementChild).toContainElement(bubble);
  }
  const css = readFileSync(
    resolve(__dirname, "HandoffConversation.module.less"),
    "utf8",
  );
  expect(css).not.toMatch(/\.message\s*>\s*:first-child\s*\{[^}]*flex:\s*none/);
  expect(css).toMatch(
    /\.content\s*\{[^}]*min-width:\s*0;[^}]*flex:\s*1[^}]*overflow-wrap:\s*anywhere/,
  );
  expect(css).toMatch(/\.panel\s*\{[^}]*flex:\s*0 1 auto/);
});
