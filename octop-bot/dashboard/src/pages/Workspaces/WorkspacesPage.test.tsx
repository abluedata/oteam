import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { extractMarkdownHeadings } from "./markdownOutline";
import WorkspacesPage from "./index";

const mockApi = vi.hoisted(() => ({
  list: vi.fn(),
  setDelegation: vi.fn(),
  create: vi.fn(),
  remove: vi.fn(),
  listFiles: vi.fn(),
  createFolder: vi.fn(),
  fetchFileBlob: vi.fn(),
  listMemories: vi.fn(),
  gitStatus: vi.fn(),
  gitDiff: vi.fn(),
}));

vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({
    id: 1,
    role: "user",
    permissions: ["chat", "octop_bot"],
  }),
}));

vi.mock("../../api/modules/workspaces", () => ({
  workspacesApi: mockApi,
  workspaceFileEndpoint: (id: string, path: string) =>
    `/workspaces/${id}/file?path=${encodeURIComponent(path)}&inline=true`,
}));

vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "Asia/Shanghai",
}));

describe("markdownOutline", () => {
  it("extracts headings while ignoring fenced code blocks", () => {
    const md = [
      "# 一、现状诊断",
      "```markdown",
      "# 代码块中的伪标题",
      "```",
      "## 1. 当前代码规模",
      "### 细节说明",
    ].join("\n");
    const headings = extractMarkdownHeadings(md);
    expect(headings.map((h) => [h.level, h.text])).toEqual([
      [1, "一、现状诊断"],
      [2, "1. 当前代码规模"],
      [3, "细节说明"],
    ]);
  });
});

describe("WorkspacesPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mockApi.list.mockResolvedValue({
      items: [
        {
          id: "default",
          name: "Default Workspace",
          display_path: "Default Workspace",
          root_path: "/tmp/default",
          kind: "default",
          is_git_repo: false,
          branch: null,
          changed_count: 0,
          exists: true,
          can_remove: false,
        },
        {
          id: "code_ai_team",
          name: "ai-team",
          display_path: "D:/workspace/agent/ai-team",
          root_path: "D:/workspace/agent/ai-team",
          kind: "local_dir",
          is_git_repo: true,
          branch: "1211",
          changed_count: 1,
          exists: true,
          can_remove: true,
        },
      ],
      capabilities: {
        is_admin: true,
        in_container: false,
        git_available: true,
        workspace_root_dir: null,
      },
    });
    mockApi.listFiles.mockImplementation(async (_wsId: string, path = ".") => {
      if (path === ".") {
        return {
          path: ".",
          query: "",
          truncated: false,
          entries: [
            {
              name: "docs",
              path: "docs",
              is_dir: true,
              size: 0,
              modified_ms: 1765200000000,
            },
            {
              name: "README.md",
              path: "README.md",
              is_dir: false,
              size: 1024,
              modified_ms: 1765200000000,
            },
          ],
        };
      }
      return {
        path,
        query: "",
        truncated: false,
        entries: [
          {
            name: "plan.md",
            path: "docs/plan.md",
            is_dir: false,
            size: 2048,
            modified_ms: 1765200000000,
          },
        ],
      };
    });
    mockApi.gitStatus.mockResolvedValue({
      is_repo: true,
      git_available: true,
      branch: "1211",
      upstream: "origin/1211",
      ahead: 0,
      behind: 0,
      head_short: "5cd3621",
      added: 4,
      removed: 1,
      files: [
        {
          path: "README.md",
          status: "modified",
          staged: false,
          added: 4,
          removed: 1,
          orig_path: null,
        },
      ],
    });
    mockApi.gitDiff.mockResolvedValue({
      path: "README.md",
      staged: false,
      diff: "@@ -1,1 +1,2 @@\n # Oteam\n+Workspaces page",
      truncated: false,
      binary: false,
    });
    mockApi.listMemories.mockResolvedValue({
      items: [
        {
          name: "AGENTS.md",
          path: "AGENTS.md",
          is_dir: false,
          size: 512,
          modified_ms: 1765200000000,
          category: "instruction",
        },
      ],
    });
    mockApi.fetchFileBlob.mockResolvedValue(
      new Blob(["# 总览\n\n## 第一节\n\n内容段落"], { type: "text/markdown" }),
    );
  });

  it("asks once for lasting access to an owned workspace and revokes it from the list", async () => {
    const user = userEvent.setup();
    const initial = await mockApi.list();
    const item = initial.items[1];
    item.can_delegate = true;
    mockApi.setDelegation.mockImplementation(
      async (_: string, enabled: boolean) => {
        item.delegated = enabled;
        return { enabled };
      },
    );
    mockApi.list.mockImplementation(async () => ({
      ...initial,
      items: initial.items.map((i: object) => ({ ...i })),
    }));
    render(<WorkspacesPage />);
    await user.click(await screen.findByRole("button", { name: "授权小o" }));
    expect(await screen.findByText(/允许小o操作「ai-team」/)).toBeVisible();
    expect(screen.getByText(/授权一直有效/)).toBeInTheDocument();
    expect(mockApi.setDelegation).not.toHaveBeenCalled();
    await user.click(screen.getAllByRole("button", { name: "授权小o" })[1]);
    expect(mockApi.setDelegation).toHaveBeenCalledExactlyOnceWith(
      item.id,
      true,
    );
    await user.click(
      await screen.findByRole("button", { name: "已授权小o · 撤回" }),
    );
    await waitFor(() =>
      expect(mockApi.setDelegation).toHaveBeenLastCalledWith(item.id, false),
    );
    expect(mockApi.remove).not.toHaveBeenCalled();
  });

  it("reloads directories added in Sessions when the cached page returns", async () => {
    const initial = await mockApi.list();
    mockApi.list
      .mockClear()
      .mockResolvedValueOnce({ items: initial.items.slice(0, 1) });
    const { rerender } = render(<WorkspacesPage />);
    await screen.findByTestId("workspace-item-default");
    expect(screen.queryByTestId("workspace-item-code_ai_team")).toBeNull();
    rerender(<WorkspacesPage active={false} />);
    rerender(<WorkspacesPage active />);
    expect(
      await screen.findByTestId("workspace-item-code_ai_team"),
    ).toBeVisible();
    expect(mockApi.list).toHaveBeenCalledTimes(2);
  });

  it("switches workspaces, expands folders, renders markdown outline, and views git diff", async () => {
    const user = userEvent.setup();
    render(<WorkspacesPage />);

    const wsOption = await screen.findByTestId("workspace-item-code_ai_team");
    await user.click(wsOption);

    const docsFolder = await screen.findByRole("button", { name: "docs" });
    await user.click(docsFolder);
    const planFile = await screen.findByRole("button", { name: "plan.md" });
    await user.click(planFile);

    const outline = await screen.findByTestId("workspace-markdown-outline");
    expect(outline).toHaveTextContent("总览");
    expect(outline).toHaveTextContent("第一节");

    await user.click(screen.getByRole("tab", { name: /Git/ }));
    const gitFileBtn = await screen.findByRole("button", {
      name: /README\.md/,
    });
    await user.click(gitFileBtn);
    await waitFor(() => {
      expect(mockApi.gitDiff).toHaveBeenCalledWith(
        "code_ai_team",
        "README.md",
        false,
      );
    });
  });

  it("caches workspace context when switching back and forth", async () => {
    const user = userEvent.setup();
    render(<WorkspacesPage />);

    const aiTeamBtn = await screen.findByTestId("workspace-item-code_ai_team");
    await user.click(aiTeamBtn);
    await screen.findByRole("button", { name: "docs" });

    const listCallsAfterFirst = mockApi.listFiles.mock.calls.filter(
      ([wsId]) => wsId === "code_ai_team",
    ).length;
    const gitCallsAfterFirst = mockApi.gitStatus.mock.calls.filter(
      ([wsId]) => wsId === "code_ai_team",
    ).length;

    await user.click(screen.getByTestId("workspace-item-default"));
    await user.click(screen.getByTestId("workspace-item-code_ai_team"));
    await screen.findByRole("button", { name: "docs" });

    expect(
      mockApi.listFiles.mock.calls.filter(([wsId]) => wsId === "code_ai_team")
        .length,
    ).toBe(listCallsAfterFirst);
    expect(
      mockApi.gitStatus.mock.calls.filter(([wsId]) => wsId === "code_ai_team")
        .length,
    ).toBe(gitCallsAfterFirst);
  });

  it("opens directly to the workspace id in the URL when deep-linked from Sessions", async () => {
    render(
      <MemoryRouter initialEntries={["/workspaces/code_ai_team"]}>
        <WorkspacesPage />
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(mockApi.listFiles).toHaveBeenCalledWith("code_ai_team", "."),
    );
  });
});
