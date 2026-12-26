import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import DispatchProposalCard from "./DispatchProposalCard";
import {
  separateDispatchProposals,
  type DispatchProposal,
} from "../utils/dispatchProposal";
import { workspacesApi } from "../../../api/modules/workspaces";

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
  });

  it("matches ACP-prefixed tool names such as MCP Tool octop_bot_propose_dispatch", () => {
    const acpPrefixed = {
      id: "m-acp",
      role: "assistant" as const,
      content: "",
      timestamp: 3,
      status: "done" as const,
      toolData: {
        name: "MCP Tool octop_bot_propose_dispatch",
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
    vi.clearAllMocks();
  });

  it("registers, authorizes, unchecks parent dirs by default, and submits multi-mount bindings", async () => {
    vi.mocked(workspacesApi.create).mockResolvedValue({
      id: "ws-new",
    } as never);
    vi.mocked(workspacesApi.setDelegation).mockResolvedValue({
      enabled: true,
    } as never);
    const onConfirm = vi.fn().mockResolvedValue(true);

    render(
      <DispatchProposalCard proposal={sampleProposal} onConfirm={onConfirm} />,
    );

    expect(screen.getByRole("checkbox", { name: "ce" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "ai-team" })).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: /授权并派活/ }));

    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(workspacesApi.create).toHaveBeenCalledWith({
      location: "/tmp/ce/new-repo",
      name: "new-repo",
    });
    expect(workspacesApi.setDelegation).toHaveBeenCalledWith("ws-b", true);
    expect(workspacesApi.setDelegation).toHaveBeenCalledWith("ws-new", true);
    expect(onConfirm).toHaveBeenCalledWith({
      instruction: expect.stringContaining("凭据形态：按类型二选一"),
      collaboration: "auto",
      bindings: [
        { workspace_id: "ws-a", alias: "ai-team", mode: "write" },
        { workspace_id: "ws-b", alias: "plugin-ego-lite", mode: "read" },
        { workspace_id: "ws-new", alias: "new-repo", mode: "write" },
      ],
    });
  });
});
