import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import DispatchProposalCard from "./DispatchProposalCard";
import {
  separateDispatchProposals,
  type DispatchProposal,
} from "../utils/dispatchProposal";
import { workspacesApi } from "../../../api/modules/workspaces";

const identity = vi.hoisted(() => ({ id: 12 }));
vi.mock("../../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => identity,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string) => fallback ?? _key,
  }),
}));

vi.mock("../../../api/modules/workspaces", () => ({
  workspacesApi: {
    create: vi.fn(),
    setDelegation: vi.fn(),
  },
}));

const sampleProposal: DispatchProposal = {
  proposal_id: "prop_test_1",
  version: 1,
  action: "create",
  expires_at: 4000000000,
  original_text: "用户原话",
  materials: "[source_message_id=prior] 参考原文",
  experts: [{ agent_id: "doc", name: "文档专家", runner: "codex" }],
  title: "新增数据库凭据类型",
  summary: "保留网页登录，新增数据库账号密码。",
  collaboration: "auto",
  workspaces: [
    {
      workspace_id: "ws-a",
      name: "ai-team",
      location: "/tmp/ce/ai-team",
      display_path: "/tmp/ce/ai-team",
      alias: "ai-team",
      status: "authorized",
      exists: true,
      mode: "write",
      warning: "",
    },
    {
      workspace_id: "ws-b",
      name: "plugin-ego-lite",
      location: "/tmp/ce/plugin-ego-lite",
      display_path: "/tmp/ce/plugin-ego-lite",
      alias: "plugin-ego-lite",
      status: "needs_grant",
      exists: true,
      mode: "read",
      warning: "",
    },
    {
      workspace_id: "",
      name: "new-repo",
      location: "/tmp/ce/new-repo",
      display_path: "/tmp/ce/new-repo",
      alias: "new-repo",
      status: "unregistered",
      exists: true,
      mode: "write",
      warning: "",
    },
    {
      workspace_id: "",
      name: "ce",
      location: "/tmp/ce",
      display_path: "/tmp/ce",
      alias: "ce",
      status: "unregistered",
      exists: true,
      mode: "write",
      warning: "parent_directory",
    },
  ],
  questions: [
    {
      id: "cred",
      label: "凭据形态",
      options: ["按类型二选一", "允许同时配置"],
      default: "按类型二选一",
    },
  ],
};

describe("separateDispatchProposals", () => {
  it("extracts valid tool messages and skips invalid ones", () => {
    const valid = {
      id: "m1",
      role: "assistant" as const,
      content: "",
      timestamp: 1,
      status: "done" as const,
      toolData: {
        name: "octop_bot_propose_dispatch",
        output: JSON.stringify({
          type: "dispatch_proposal",
          ...sampleProposal,
          image_count: 2,
          public_sources: ["TencentCloud/Octop"],
        }),
      },
    };
    const other = {
      id: "m2",
      role: "assistant" as const,
      content: "hello",
      timestamp: 2,
      status: "done" as const,
    };
    const { remaining, proposals } = separateDispatchProposals([valid, other]);
    expect(proposals).toHaveLength(1);
    expect(proposals[0].proposal_id).toBe("prop_test_1");
    expect(remaining).toEqual([other]);
    render(
      <DispatchProposalCard proposal={proposals[0]} onConfirm={vi.fn()} />,
    );
    expect(screen.getByText(/本轮图片.*2/)).toBeVisible();
    expect(
      screen.getByText(/公开资料只读查询.*TencentCloud\/Octop/),
    ).toBeVisible();
  });

  it.each([
    "MCP Tool octop_bot_propose_dispatch",
    "mcp__octop-agents__octop_bot_delegate",
    "octop-agents/octop_bot_tell_task",
    "MCP Tool octop-agents:octop_bot_reply_task",
  ])("extracts a server draft from %s", (name) => {
    const acpPrefixed = {
      id: "m-acp",
      role: "assistant" as const,
      content: "",
      timestamp: 3,
      status: "done" as const,
      toolData: {
        name,
        output: JSON.stringify({
          type: "dispatch_proposal",
          ...sampleProposal,
        }),
      },
    };
    const { remaining, proposals } = separateDispatchProposals([acpPrefixed]);
    expect(proposals).toHaveLength(1);
    expect(proposals[0].proposal_id).toBe("prop_test_1");
    expect(remaining).toEqual([]);
  });
});

describe("DispatchProposalCard", () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("uses only a positive receipt for the same account, proposal and version", async () => {
    const onConfirm = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    const card = (version: number) =>
      render(
        <DispatchProposalCard
          proposal={{
            ...sampleProposal,
            questions: [],
            workspaces: [],
            version,
          }}
          onConfirm={onConfirm}
        />,
      );
    const attempt = card(77);
    const submit = screen.getByRole("button", { name: "确认派活" });
    fireEvent.click(submit);
    await waitFor(() => expect(submit).toBeEnabled());
    expect(screen.queryByText("已受理")).toBeNull();
    fireEvent.click(submit);
    expect(await screen.findByText("已受理")).toBeVisible();
    attempt.unmount();
    sessionStorage.clear();
    identity.id = 13;
    const other = card(77);
    expect(screen.getByRole("button", { name: "确认派活" })).toBeEnabled();
    other.unmount();
    identity.id = 12;
    const fresh = card(78);
    expect(screen.getByRole("button", { name: "确认派活" })).toBeEnabled();
    fresh.unmount();
    card(77);
    expect(screen.getByText("已受理")).toBeVisible();
  });

  it("confirms a registered workspace for this task only, in a mixed draft", async () => {
    const onConfirm = vi.fn().mockResolvedValue(true);
    const proposal: DispatchProposal = {
      ...sampleProposal,
      workspaces: [
        sampleProposal.workspaces[0],
        { ...sampleProposal.workspaces[1], task_access: true },
      ],
    };
    render(<DispatchProposalCard proposal={proposal} onConfirm={onConfirm} />);
    expect(screen.getByText("仅本次任务")).toBeVisible();
    const button = screen.getByRole("button", { name: "授权并派活" });
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "plugin-ego-lite" }));
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "ai-team" }));
    expect(screen.getAllByRole("radio", { name: "可写" })[1]).toBeDisabled();
    fireEvent.click(screen.getAllByRole("radio", { name: "可写" })[0]);
    fireEvent.click(button);
    expect(await screen.findByText("已受理")).toBeVisible();
    expect(onConfirm).toHaveBeenCalledWith({
      proposal_id: proposal.proposal_id,
      version: 1,
      answers: { cred: "按类型二选一" },
      workspace_modes: { "ws-a": "write", "ws-b": "read" },
      task_workspace_ids: ["ws-b"],
    });
    expect(workspacesApi.setDelegation).not.toHaveBeenCalled();
  });

  it("lets the user approve two new task copies with explicit write access", async () => {
    const onConfirm = vi.fn().mockResolvedValue(true);
    const proposal: DispatchProposal = {
      ...sampleProposal,
      experts: [{ agent_id: "engineer", name: "工程专家" }],
      runner: "codex",
      workspaces: sampleProposal.workspaces.slice(0, 2).map((ws) => ({
        ...ws,
        status: "needs_grant",
        mode: "write",
        task_access: true,
      })),
    };
    render(<DispatchProposalCard proposal={proposal} onConfirm={onConfirm} />);
    const submit = screen.getByRole("button", { name: "授权并派活" });
    expect(screen.getAllByText("仅本次任务")).toHaveLength(2);
    const boxes = screen.getAllByRole("checkbox");
    fireEvent.click(boxes[0]);
    expect(submit).toBeDisabled();
    fireEvent.click(boxes[1]);
    screen
      .getAllByRole("radio", { name: "只读" })
      .forEach((input) =>
        expect(input).toHaveAttribute("aria-checked", "true"),
      );
    const writable = screen.getAllByRole("radio", { name: "可写" });
    fireEvent.click(writable[0]);
    fireEvent.click(boxes[0]);
    expect(submit).toBeDisabled();
    fireEvent.click(boxes[0]);
    expect(writable[0]).toHaveAttribute("aria-checked", "false");
    fireEvent.click(writable[0]);
    fireEvent.click(writable[1]);
    fireEvent.click(submit);
    expect(await screen.findByText("已受理")).toBeVisible();
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        workspace_modes: { "ws-a": "write", "ws-b": "write" },
        task_workspace_ids: ["ws-a", "ws-b"],
      }),
    );
    expect(workspacesApi.setDelegation).not.toHaveBeenCalled();
  });

  it("asks for a fresh draft for older registered mounts without a task snapshot", () => {
    const proposal = {
      ...sampleProposal,
      workspaces: [sampleProposal.workspaces[1]],
    };
    render(<DispatchProposalCard proposal={proposal} onConfirm={vi.fn()} />);
    expect(screen.getByText(/旧卡不支持单次授权/)).toBeVisible();
    expect(screen.getByRole("button", { name: "确认派活" })).toBeDisabled();
  });

  it("blocks legacy and unregistered mounts", () => {
    const onConfirm = vi.fn();
    render(
      <DispatchProposalCard proposal={sampleProposal} onConfirm={onConfirm} />,
    );
    expect(screen.getByText(/登记缺失的项目/)).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "确认派活" });
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(workspacesApi.create).not.toHaveBeenCalled();
    expect(workspacesApi.setDelegation).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("labels references to completed results and original TXT without a broken message link", () => {
    const proposal = {
      ...sampleProposal,
      workspaces: [],
      materials:
        '[source_message_id="result:gid-a"]\n订单保留 37 天\n\n[source_message_id="file:gid-b"]\npolicy.txt\n审批门槛 300 行',
    };
    render(<DispatchProposalCard proposal={proposal} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByText("查看引用来源和原文"));
    expect(screen.getByText(/任务交付结果/)).toBeVisible();
    expect(screen.getByText(/原始 TXT 附件/)).toBeVisible();
    expect(screen.queryByText("定位原消息")).toBeNull();
  });

  it("defaults to no mounts, enforces read caps, and sends only signed choices", async () => {
    const onConfirm = vi.fn().mockResolvedValue(true);
    const proposal: DispatchProposal = {
      ...sampleProposal,
      workspaces: sampleProposal.workspaces
        .slice(0, 2)
        .map((ws) => ({ ...ws, status: "authorized" })),
    };
    render(<DispatchProposalCard proposal={proposal} onConfirm={onConfirm} />);
    expect(screen.getByText(/文档专家.*doc.*codex/)).toBeVisible();
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByText("查看原话"));
    fireEvent.click(screen.getByText("查看引用来源和原文"));
    expect(screen.getByText("用户原话")).toBeVisible();
    expect(screen.getByText("参考原文")).toBeVisible();
    expect(screen.queryByText(/source_message_id=/)).toBeNull();
    const submit = screen.getByRole("button", { name: "确认派活" });
    expect(submit).toBeDisabled();
    for (const box of screen.getAllByRole("checkbox")) {
      expect(box).not.toBeChecked();
      fireEvent.click(box);
    }
    expect(
      screen.getAllByRole("radio", { name: "只读", checked: true }),
    ).toHaveLength(2);
    const writable = screen.getAllByRole("radio", { name: "可写" });
    expect(writable[1]).toBeDisabled();
    fireEvent.click(writable[0]);
    fireEvent.click(screen.getByRole("radio", { name: /允许同时配置/ }));
    fireEvent.click(submit);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm).toHaveBeenCalledWith({
      proposal_id: sampleProposal.proposal_id,
      version: 1,
      workspace_modes: { "ws-a": "write", "ws-b": "read" },
      answers: { cred: "允许同时配置" },
    });
    expect(await screen.findByText("已受理")).toBeVisible();
  });

  it.each([{ version: undefined }, { expires_at: 1 }])(
    "fails closed for older or expired drafts",
    (invalid) => {
      const onConfirm = vi.fn();
      render(
        <DispatchProposalCard
          proposal={{ ...sampleProposal, workspaces: [], ...invalid }}
          onConfirm={onConfirm}
        />,
      );
      expect(screen.getByText(/草案已失效/)).toBeVisible();
      expect(screen.getByRole("button", { name: "确认派活" })).toBeDisabled();
    },
  );

  it("shows the targeted task and question for a reply", () => {
    render(
      <DispatchProposalCard
        proposal={{
          ...sampleProposal,
          action: "reply",
          workspaces: [],
          task_id: "task-2",
          task_title: "对比方案",
          question_text: "比较哪两版？",
        }}
        onConfirm={vi.fn()}
      />,
    );
    expect(screen.getByText(/对比方案.*task-2/)).toBeVisible();
    expect(screen.getByText("比较哪两版？")).toBeVisible();
    expect(screen.getByRole("button", { name: "确认回答" })).toBeEnabled();
  });
});

it("previews the original task, expert and new request and preserves the signed follow-up", async () => {
  const confirm = vi.fn().mockResolvedValue(true);
  const original = "请在 group_01marqgfarnr0m74j9g3wm5dre 上补充保留期限。";
  render(
    <DispatchProposalCard
      proposal={{
        ...sampleProposal,
        proposal_id: "follow-up",
        action: "reopen",
        task_id: "group_01marqgfarnr0m74j9g3wm5dre",
        title: original,
        summary: original,
        original_text: original,
        task_title: "A/B 导出权限对照",
        runner: "agt",
        questions: [],
        workspaces: [],
      }}
      onConfirm={confirm}
    />,
  );
  expect(screen.getByText("A/B 导出权限对照")).toBeVisible();
  expect(screen.getByText(/原专家.*文档专家/)).toBeVisible();
  expect(screen.getByText("本轮补充")).toBeVisible();
  expect(screen.getByText("请在 原任务 上补充保留期限。")).toBeVisible();
  expect(screen.getByText(/原对话.*单独记录.*此前结果/)).toBeVisible();
  screen
    .getAllByText(/group_01mar/)
    .forEach((row) => expect(row).not.toBeVisible());
  expect(screen.getByText(/doc.*codex/)).not.toBeVisible();
  fireEvent.click(screen.getByText("查看原话与任务详情"));
  expect(screen.getByText(original)).toBeVisible();
  expect(screen.getByText(/原任务.*group_01mar/)).toBeVisible();
  expect(screen.getByText(/doc.*codex/)).toBeVisible();
  expect(screen.getByText(/执行引擎[\s\S]*agt/)).toBeVisible();
  fireEvent.click(screen.getByText("查看引用来源和原文"));
  expect(screen.getByText("参考原文")).toBeVisible();
  expect(screen.queryByText(/source_message_id=/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "确认续聊" }));
  expect(await screen.findByText("续聊已受理")).toBeVisible();
  expect(confirm).toHaveBeenCalledOnce();
  expect(confirm).toHaveBeenCalledWith({
    proposal_id: "follow-up",
    version: 1,
    workspace_modes: {},
    answers: {},
  });
});

it("keeps a legacy follow-up with a technical title readable and blocked until authorized", () => {
  render(
    <DispatchProposalCard
      proposal={{
        ...sampleProposal,
        action: "reopen",
        proposal_id: "legacy-follow-up",
        task_id: "old-id",
        task_title: "old-id",
        title: "继续任务 old-id",
      }}
      onConfirm={vi.fn()}
    />,
  );
  expect(screen.getByText("原任务")).toBeVisible();
  screen.getAllByText(/old-id/).forEach((row) => expect(row).not.toBeVisible());
  expect(screen.getByText(/登记缺失的项目/)).toBeVisible();
  expect(screen.getByRole("button", { name: "确认续聊" })).toBeDisabled();
});

const review = vi.hoisted(() => vi.fn());
vi.mock("../../../api/modules/organizationMessages", () => ({
  organizationMessagesApi: { reviewProposal: review },
}));

describe("private draft review", () => {
  const proposal = { ...sampleProposal, workspaces: [], proposal_id: "review" };
  const pending = {
    state: "pending",
    proposal_id: proposal.proposal_id,
    version: 1,
    instruction: proposal.original_text,
    experts: proposal.experts,
    questions: proposal.questions,
  };
  const page = (onConfirm: () => Promise<boolean>) =>
    render(
      <DispatchProposalCard
        proposal={proposal}
        sourceId="chief"
        onConfirm={onConfirm}
      />,
    );
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    review.mockReset().mockResolvedValue(pending);
  });

  it("issues a fresh draft for new instructions, expert and custom answer, then confirms only that version", async () => {
    const confirm = vi.fn().mockResolvedValue(true);
    const first = page(confirm);
    const edit = await screen.findByRole("button", { name: "修改或补充" });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    const instruction = "保留登录，先整理权限范围。";
    const change = (name: string, value: string) =>
      fireEvent.change(screen.getByRole("textbox", { name }), {
        target: { value },
      });
    change("修改或补充要求", instruction);
    change("改派给", "质量专家");
    change("凭据形态", "仅数据库");
    expect(screen.getByRole("button", { name: "确认派活" })).toBeDisabled();
    const updated = {
      ...pending,
      proposal_id: "new-version",
      version: 2,
      instruction,
      experts: [{ agent_id: "qa", name: "质量专家" }],
      questions: [
        {
          ...proposal.questions[0],
          options: ["仅数据库", ...proposal.questions[0].options],
          default: "仅数据库",
        },
      ],
    };
    review.mockResolvedValue(updated);
    const save = screen.getByRole("button", { name: "更新草案" });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(await screen.findByText("更新后的要求")).toBeVisible();
    expect(screen.getByText(instruction)).toBeVisible();
    expect(screen.getByText(/质量专家.*qa/)).toBeVisible();
    expect(review).toHaveBeenCalledTimes(2);
    expect(review).toHaveBeenLastCalledWith({
      source_id: "chief",
      proposal_id: "review",
      version: 1,
      action: "revise",
      instruction,
      assistant: "质量专家",
      answers: { cred: "仅数据库" },
    });
    expect(confirm).not.toHaveBeenCalled();
    first.unmount();
    expect(JSON.stringify(localStorage)).not.toContain(instruction);
    page(confirm);
    expect(await screen.findByText("更新后的要求")).toBeVisible();
    expect(screen.getByText(instruction)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "确认派活" }));
    await screen.findByText("已受理");
    expect(confirm).toHaveBeenCalledExactlyOnceWith({
      proposal_id: "new-version",
      version: 2,
      answers: { cred: "仅数据库" },
      workspace_modes: {},
    });
  });

  it("lets the user stop without granting a workspace, and restores the stopped state", async () => {
    const confirm = vi.fn();
    const view = render(
      <DispatchProposalCard
        proposal={{ ...proposal, workspaces: sampleProposal.workspaces }}
        sourceId="chief"
        onConfirm={confirm}
      />,
    );
    const stop = await screen.findByRole("button", { name: "先不执行" });
    await waitFor(() => expect(stop).toBeEnabled());
    review.mockResolvedValue({ ...pending, state: "stopped" });
    fireEvent.click(stop);
    expect(await screen.findByText("已取消本次草案")).toBeVisible();
    expect(review).toHaveBeenLastCalledWith({
      source_id: "chief",
      proposal_id: "review",
      version: 1,
      action: "stop",
    });
    expect(screen.queryByRole("button", { name: "确认派活" })).toBeNull();
    expect(screen.queryByText("已受理")).toBeNull();
    view.unmount();
    page(confirm);
    expect(await screen.findByText("已取消本次草案")).toBeVisible();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("keeps the change after a failed request and never confirms a typed refusal", async () => {
    const confirm = vi.fn();
    page(confirm);
    const edit = await screen.findByRole("button", { name: "修改或补充" });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    const input = screen.getByRole("textbox", { name: "修改或补充要求" });
    fireEvent.change(input, { target: { value: "先别执行" } });
    review
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ ...pending, state: "stopped" });
    const save = screen.getByRole("button", { name: "更新草案" });
    fireEvent.click(save);
    await screen.findByRole("alert");
    expect(input).toHaveValue("先别执行");
    expect(screen.getByRole("button", { name: "确认派活" })).toBeDisabled();
    fireEvent.click(save);
    expect(await screen.findByText("已取消本次草案")).toBeVisible();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("reloads the real decision after a stale or uncertain confirmation", async () => {
    const confirm = vi.fn().mockResolvedValue(false);
    review
      .mockResolvedValueOnce(pending)
      .mockResolvedValue({ ...pending, state: "stopped" });
    page(confirm);
    const submit = screen.getByRole("button", { name: "确认派活" });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(
      () => expect(screen.getByText("已取消本次草案")).toBeVisible(),
      { timeout: 500 },
    );
    expect(confirm).toHaveBeenCalledOnce();
    expect(review).toHaveBeenCalledTimes(2);
  });

  it("requests a new explicit workspace decision after every edit", async () => {
    const confirm = vi.fn().mockResolvedValue(true);
    render(
      <DispatchProposalCard
        sourceId="chief"
        proposal={{
          ...proposal,
          workspaces: sampleProposal.workspaces.slice(0, 1),
        }}
        onConfirm={confirm}
      />,
    );
    const box = screen.getByRole("checkbox");
    await waitFor(() => expect(box).toBeEnabled());
    fireEvent.click(box);
    fireEvent.click(screen.getByRole("radio", { name: "可写" }));
    fireEvent.click(screen.getByRole("button", { name: "修改或补充" }));
    fireEvent.change(screen.getByRole("textbox", { name: "修改或补充要求" }), {
      target: { value: "补充用例" },
    });
    review.mockResolvedValue({
      ...pending,
      proposal_id: "other",
      version: 2,
      instruction: "补充用例",
    });
    fireEvent.click(screen.getByRole("button", { name: "更新草案" }));
    await screen.findByText("更新后的要求");
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    expect(screen.getByRole("button", { name: "确认派活" })).toBeDisabled();
    expect(
      screen.getByRole("radio", { name: "只读", checked: true }),
    ).toBeDisabled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("does not leak a revised draft when the account changes before reloading", async () => {
    const confirm = vi.fn();
    review
      .mockResolvedValueOnce({
        ...pending,
        proposal_id: "other",
        version: 2,
        instruction: "敏感修订内容",
      })
      .mockRejectedValueOnce(new Error("forbidden"));
    const view = page(confirm);
    await screen.findByText("敏感修订内容");
    identity.id = 13;
    try {
      view.rerender(
        <DispatchProposalCard
          proposal={proposal}
          sourceId="chief"
          onConfirm={confirm}
        />,
      );
      expect(screen.queryByText("敏感修订内容")).toBeNull();
      await screen.findByRole("alert");
      expect(screen.getByRole("button", { name: "确认派活" })).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: "重新读取草案" }));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "确认派活" })).toBeEnabled(),
      );
    } finally {
      identity.id = 12;
    }
  });

  it("expires while the user is reading the draft", () => {
    vi.useFakeTimers();
    try {
      const confirm = vi.fn();
      render(
        <DispatchProposalCard
          proposal={{ ...proposal, expires_at: Date.now() / 1000 + 2 }}
          onConfirm={confirm}
        />,
      );
      expect(screen.getByRole("button", { name: "确认派活" })).toBeEnabled();
      act(() => {
        vi.advanceTimersByTime(2100);
      });
      expect(screen.getByRole("button", { name: "确认派活" })).toBeDisabled();
      expect(screen.getByText(/草案已失效/)).toBeVisible();
      expect(confirm).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
