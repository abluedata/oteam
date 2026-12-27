import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

  it("requires separate workspace authorization before dispatch", () => {
    const onConfirm = vi.fn();
    render(
      <DispatchProposalCard proposal={sampleProposal} onConfirm={onConfirm} />,
    );
    expect(screen.getByText(/单独授权/)).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "确认派活" });
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(workspacesApi.create).not.toHaveBeenCalled();
    expect(workspacesApi.setDelegation).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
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
  expect(screen.getByText(/单独授权/)).toBeVisible();
  expect(screen.getByRole("button", { name: "确认续聊" })).toBeDisabled();
});
