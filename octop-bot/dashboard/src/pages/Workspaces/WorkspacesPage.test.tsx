import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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
  fileAction: vi.fn(),
  fetchFileBlob: vi.fn(),
  listMemories: vi.fn(),
  gitStatus: vi.fn(),
  gitDiff: vi.fn(),
}));

vi.mock("../Agent/Workspace/components/CodeEditor", () => ({
  default: ({
    value,
    highlightRange,
    onChange,
  }: {
    value: string;
    highlightRange?: { startLine: number; endLine: number };
    onChange?: (value: string) => void;
  }) => (
    <textarea
      aria-label="file source"
      data-range={JSON.stringify(highlightRange)}
      value={value}
      onChange={(event) => onChange?.(event.target.value)}
    />
  ),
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
          can_write: true,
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
    await waitFor(() =>
      expect(screen.getByText(/允许小o操作「ai-team」/)).toBeVisible(),
    );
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

  async function writableTree() {
    render(<WorkspacesPage />);
    fireEvent.click(await screen.findByTestId("workspace-item-code_ai_team"));
    return within(await screen.findByTestId("workspaces-explorer-pane"));
  }

  async function choose(target: HTMLElement, name: string) {
    fireEvent.contextMenu(target);
    fireEvent.click(await screen.findByRole("menuitem", { name }));
  }

  it("starts immediately and cancels stale workspace searches", async () => {
    const tree = await writableTree();
    await tree.findByTitle("docs");
    const input = tree.getByRole("textbox");
    mockApi.listFiles.mockReturnValueOnce(new Promise(() => {}));
    fireEvent.change(input, { target: { value: "one" } });
    expect(mockApi.listFiles).toHaveBeenLastCalledWith(
      "code_ai_team",
      ".",
      "one",
      expect.any(AbortSignal),
    );
    const signal = mockApi.listFiles.mock.lastCall?.[3];
    fireEvent.change(input, { target: { value: "two" } });
    expect(signal.aborted).toBe(true);
    expect(await tree.findByTitle("README.md")).toBeVisible();
  });

  it("shows a content snippet and opens the matching source line", async () => {
    const tree = await writableTree();
    await tree.findByTitle("docs");
    mockApi.listFiles.mockResolvedValueOnce({
      entries: [
        {
          name: "plan.md",
          path: "docs/plan.md",
          is_dir: false,
          size: 35,
          modified_ms: 0,
          content_match: { line: 5, preview: "内容段落" },
        },
      ],
    });
    const search = tree.getByRole("textbox");
    fireEvent.change(search, { target: { value: "内容" } });
    const result = await tree.findByTitle("docs/plan.md");
    expect(result).toHaveTextContent("内容段落");
    expect(
      within(result).getByText("内容", { selector: "mark" }),
    ).toBeVisible();
    expect(result).toHaveTextContent("5");
    fireEvent.click(result);
    expect(await screen.findByLabelText("file source")).toHaveAttribute(
      "data-range",
      JSON.stringify({ startLine: 5, endLine: 5 }),
    );
    fireEvent.change(search, { target: { value: "" } });
    expect(await tree.findByTitle("docs")).toBeVisible();
    expect(tree.queryByTitle("docs/plan.md")).toBeNull();
  });

  it("reveals folders from search in the tree without writing", async () => {
    const tree = await writableTree();
    const search = tree.getByRole("textbox");
    fireEvent.change(search, { target: { value: "docs" } });
    await choose(await tree.findByTitle("docs"), "展开文件夹");
    expect(search).toHaveValue("");
    expect(await tree.findByTitle("docs/plan.md")).toBeVisible();
    expect(mockApi.fileAction).not.toHaveBeenCalled();
  });

  it("keeps a directory with unsaved edits in place", async () => {
    const tree = await writableTree();
    mockApi.listFiles.mockResolvedValueOnce({
      entries: [
        {
          name: "demo.java",
          path: "docs/demo.java",
          is_dir: false,
          size: 15,
          modified_ms: 0,
        },
      ],
    });
    fireEvent.click(await tree.findByTitle("docs"));
    fireEvent.click(await tree.findByTitle("docs/demo.java"));
    const source = await screen.findByLabelText("file source");
    fireEvent.change(source, { target: { value: "unsaved" } });
    await choose(tree.getByTitle("docs"), "移到废纸篓");
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.click(dialog.getByRole("button", { name: "移到废纸篓" }));
    expect(
      await screen.findByText("workspaceMenu.unsaved"),
    ).toBeInTheDocument();
    expect(source).toHaveValue("unsaved");
    expect(mockApi.fileAction).not.toHaveBeenCalled();
  });

  it("shows a file and folder in Windows Explorer from the tree, including the workspace root", async () => {
    const reveal = vi.fn().mockResolvedValue(true);
    vi.stubGlobal("octopDesktop", {
      localFiles: { platform: "win32", reveal, copy: vi.fn() },
    });
    try {
      const tree = await writableTree();
      const label = "在文件资源管理器中显示";
      await choose(await tree.findByTitle("docs"), label);
      expect(reveal).toHaveBeenLastCalledWith(
        "D:/workspace/agent/ai-team/docs",
      );
      fireEvent.click(tree.getByTitle("docs"));
      await choose(await tree.findByTitle("docs/plan.md"), label);
      expect(reveal).toHaveBeenLastCalledWith(
        "D:/workspace/agent/ai-team/docs/plan.md",
      );
      await choose(tree.getByTestId("workspace-tree-body"), label);
      expect(reveal).toHaveBeenLastCalledWith("D:/workspace/agent/ai-team");
      expect(mockApi.fetchFileBlob).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("creates entries inside the targeted folder and next to a nested file", async () => {
    const tree = await writableTree();
    await choose(await tree.findByTitle("docs"), "新建文件");
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.change(dialog.getByRole("textbox"), {
      target: { value: "report.txt" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "新建文件" }));
    expect(mockApi.fileAction).toHaveBeenCalledWith(
      "code_ai_team",
      "create",
      "docs/report.txt",
    );
    await choose(await tree.findByTitle("docs/plan.md"), "新建文件夹");
    const folder = within(await screen.findByRole("dialog"));
    fireEvent.change(folder.getByRole("textbox"), {
      target: { value: "reports" },
    });
    fireEvent.click(folder.getByRole("button", { name: "新建文件夹" }));
    expect(mockApi.createFolder).toHaveBeenCalledWith(
      "code_ai_team",
      "docs",
      "reports",
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockApi.fetchFileBlob).not.toHaveBeenCalled();
  });

  it("keeps the extension for duplicates and retries rename conflicts without overwriting", async () => {
    const tree = await writableTree();
    await choose(await tree.findByTitle("README.md"), "创建副本");
    let dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByRole("textbox")).toHaveValue("README 副本.md");
    fireEvent.click(dialog.getByRole("button", { name: "创建副本" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockApi.fileAction).toHaveBeenCalledWith(
      "code_ai_team",
      "copy",
      "README.md",
      "README 副本.md",
    );
    await choose(await tree.findByTitle("docs"), "重命名");
    dialog = within(await screen.findByRole("dialog"));
    const input = dialog.getByRole("textbox");
    mockApi.fileAction.mockRejectedValueOnce({ status: 409 });
    fireEvent.change(input, { target: { value: "README.md" } });
    fireEvent.click(dialog.getByRole("button", { name: "重命名" }));
    expect(
      await screen.findByText("workspaceMenu.conflict"),
    ).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "notes" } });
    fireEvent.click(dialog.getByRole("button", { name: "重命名" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockApi.fileAction).toHaveBeenLastCalledWith(
      "code_ai_team",
      "move",
      "docs",
      "notes",
    );
  });

  it("copies the right-clicked path and only moves after paste", async () => {
    const user = userEvent.setup();
    const tree = await writableTree();
    const file = await tree.findByTitle("README.md");
    const spy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    vi.stubGlobal("isSecureContext", true);
    try {
      await choose(file, "复制路径");
      expect(spy).toHaveBeenCalledWith("D:/workspace/agent/ai-team/README.md");
    } finally {
      spy.mockRestore();
      vi.unstubAllGlobals();
    }
    await user.click(tree.getByTitle("docs"));
    await choose(await tree.findByTitle("docs/plan.md"), "剪切");
    expect(mockApi.fileAction).not.toHaveBeenCalled();
    await choose(tree.getByTestId("workspace-tree-body"), "粘贴");
    await tree.findByTitle("docs/plan.md");
    expect(mockApi.fileAction).toHaveBeenCalledWith(
      "code_ai_team",
      "move",
      "docs/plan.md",
      "plan.md",
    );
  });

  it("requires confirmation before trashing search results and disallows mutations on read-only workspaces", async () => {
    const tree = await writableTree();
    fireEvent.change(tree.getByRole("textbox"), {
      target: { value: "README" },
    });
    await choose(await tree.findByTitle("README.md"), "移到废纸篓");
    const dialog = within(await screen.findByRole("dialog"));
    await waitFor(() => expect(dialog.getByText(/README.md/)).toBeVisible());
    expect(mockApi.fileAction).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "移到废纸篓" }));
    expect(mockApi.fileAction).toHaveBeenCalledWith(
      "code_ai_team",
      "trash",
      "README.md",
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByTestId("workspace-item-default"));
    const readOnly = within(
      await screen.findByTestId("workspaces-explorer-pane"),
    );
    fireEvent.contextMenu(await readOnly.findByTitle("docs"));
    await waitFor(() =>
      expect(
        screen.getByRole("menuitem", { name: "复制相对路径" }),
      ).toBeVisible(),
    );
    expect(screen.queryByRole("menuitem", { name: "重命名" })).toBeNull();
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
