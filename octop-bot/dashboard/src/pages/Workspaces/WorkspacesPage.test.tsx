import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { extractMarkdownHeadings } from "./markdownOutline";
import WorkspacesPage from "./index";

const mockApi = vi.hoisted(() => ({
  list: vi.fn(),
  setDelegation: vi.fn(),
  create: vi.fn(),
  remove: vi.fn(),
  saveText: vi.fn(),
  listFiles: vi.fn(),
  createFolder: vi.fn(),
  fileAction: vi.fn(),
  fetchFileBlob: vi.fn(),
  listMemories: vi.fn(),
  gitStatus: vi.fn(),
  gitDiff: vi.fn(),
}));

const saveBlobAsFile = vi.hoisted(() => vi.fn());
vi.mock("../../utils/saveBlobAsFile", () => ({ saveBlobAsFile }));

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
    await user.click(await screen.findByRole("button", { name: "长期授权" }));
    await waitFor(() =>
      expect(screen.getByText(/允许后续任务使用「ai-team」/)).toBeVisible(),
    );
    expect(screen.getByText(/授权一直有效/)).toBeInTheDocument();
    expect(mockApi.setDelegation).not.toHaveBeenCalled();
    await user.click(screen.getAllByRole("button", { name: "长期授权" })[1]);
    expect(mockApi.setDelegation).toHaveBeenCalledExactlyOnceWith(
      item.id,
      true,
    );
    await user.click(
      await screen.findByRole("button", { name: "已长期授权 · 撤回" }),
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

  function pending<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  function gitResult(path: string) {
    return {
      path,
      diff: "+" + path,
      staged: false,
      truncated: false,
      binary: false,
    };
  }

  async function twoProjects() {
    const initial = await mockApi.list();
    const project = initial.items[1];
    mockApi.list.mockResolvedValue({
      items: [
        { ...project, id: "first", name: "First", root_path: "/first" },
        { ...project, id: "second", name: "Second", root_path: "/second" },
      ],
    });
    const entries = ["shared.txt", "other.txt"].map((path) => ({
      name: path,
      path,
      is_dir: false,
      size: 5,
      modified_ms: 0,
    }));
    mockApi.listFiles.mockResolvedValue({ entries });
    mockApi.gitStatus.mockResolvedValue({
      is_repo: true,
      files: ["shared.txt", "other.txt", "deleted.txt"].map((path) => ({
        path,
        staged: false,
        status: path === "deleted.txt" ? "deleted" : "modified",
      })),
    });
    mockApi.gitDiff.mockImplementation(async (_id, path) => gitResult(path));
    mockApi.fetchFileBlob.mockImplementation(async (id) => new Blob([id]));
    mockApi.saveText.mockResolvedValue({ saved: true });
    localStorage.setItem("octop:standalone-workspace-id", "first");
    render(<WorkspacesPage />);
    const tree = () => within(screen.getByTestId("workspaces-explorer-pane"));
    const select = (id: string) =>
      fireEvent.click(screen.getByTestId("workspace-item-" + id));
    const open = async (path: string) => {
      const button = await tree().findByTitle(path);
      await act(async () => {
        fireEvent.click(button);
      });
    };
    const git = () => fireEvent.click(tree().getByRole("tab", { name: /Git/ }));
    await screen.findByTestId("workspace-item-first");
    await tree().findByTitle("shared.txt");
    return { select, open, git, tree };
  }

  it("ignores a delayed diff and its file actions after selecting another workspace", async () => {
    const { select, open, git, tree } = await twoProjects();
    const deferred = pending<ReturnType<typeof gitResult>>();
    mockApi.gitDiff.mockReturnValueOnce(deferred.promise);
    git();
    await open("shared.txt");
    select("second");
    await tree().findByTitle("shared.txt");
    await act(async () => deferred.resolve(gitResult("shared.txt")));
    expect(screen.queryByText("全文")).toBeNull();
    expect(screen.queryByLabelText("下载文件")).toBeNull();
    expect(screen.queryByLabelText("file source")).toBeNull();
    expect(mockApi.fetchFileBlob).not.toHaveBeenCalled();

    await open("shared.txt");
    const editor = await screen.findByLabelText("file source");
    expect(editor).toHaveValue("second");
    fireEvent.change(editor, { target: { value: "editing second" } });
    await act(async () => {
      fireEvent.keyDown(editor, { key: "s", ctrlKey: true });
    });
    expect(mockApi.saveText).toHaveBeenCalledExactlyOnceWith(
      "second",
      "shared.txt",
      "editing second",
      "second",
    );
  });

  it("shows only the newest Git selection, including when opening full text", async () => {
    const { open, git } = await twoProjects();
    const deferred = pending<ReturnType<typeof gitResult>>();
    mockApi.gitDiff.mockReturnValueOnce(deferred.promise);
    git();
    await open("shared.txt");
    await open("other.txt");
    await screen.findByText("+other.txt");
    await act(async () => deferred.resolve(gitResult("shared.txt")));
    expect(screen.queryByText("+shared.txt")).toBeNull();
    fireEvent.click(screen.getByText("全文"));
    await screen.findByLabelText("file source");
    expect(mockApi.fetchFileBlob).toHaveBeenLastCalledWith(
      "first",
      "other.txt",
      true,
    );
  });

  it("keeps a closed file closed when a diff completes", async () => {
    const { open, git } = await twoProjects();
    await open("other.txt");
    await screen.findByLabelText("file source");
    const deferred = pending<ReturnType<typeof gitResult>>();
    mockApi.gitDiff.mockReturnValueOnce(deferred.promise);
    git();
    await open("shared.txt");
    fireEvent.click(screen.getByLabelText("关闭文件"));
    await act(async () => deferred.resolve(gitResult("shared.txt")));
    expect(screen.queryByLabelText("关闭文件")).toBeNull();
    expect(mockApi.fetchFileBlob).toHaveBeenCalledTimes(1);
  });

  it("keeps deleted changes in diff mode without file actions", async () => {
    const { open, git } = await twoProjects();
    git();
    await open("deleted.txt");
    await screen.findByText("+deleted.txt");
    expect(screen.queryByText("全文")).toBeNull();
    expect(screen.queryByLabelText("下载文件")).toBeNull();
    expect(mockApi.fetchFileBlob).not.toHaveBeenCalled();
  });

  it("never displays a pending file from another workspace in a cached editor", async () => {
    const { open, select } = await twoProjects();
    await open("shared.txt");
    await screen.findByDisplayValue("first");
    select("second");
    const deferred = pending<Blob>();
    mockApi.fetchFileBlob.mockReturnValueOnce(deferred.promise);
    await open("other.txt");
    select("first");
    await act(async () => deferred.resolve(new Blob(["late from second"])));
    await screen.findByLabelText("file source");
    expect(screen.getByLabelText("file source")).toHaveValue("first");
    select("second");
    expect(await screen.findByLabelText("file source")).toHaveValue("second");
  });

  it("supersedes an in-flight preview on refresh and keeps pending downloads scoped", async () => {
    const { open, select } = await twoProjects();
    const old = pending<Blob>();
    mockApi.fetchFileBlob.mockReturnValueOnce(old.promise);
    await open("other.txt");
    fireEvent.click(screen.getByLabelText("刷新文件树"));
    await act(async () => old.resolve(new Blob(["obsolete"])));
    expect(await screen.findByLabelText("file source")).toHaveValue("first");

    const download = pending<Blob>();
    mockApi.fetchFileBlob.mockReturnValueOnce(download.promise);
    const button = screen.getByLabelText("下载文件");
    fireEvent.click(button);
    fireEvent.click(button);
    expect(
      mockApi.fetchFileBlob.mock.calls.filter(([, , inline]) => !inline),
    ).toEqual([["first", "other.txt", false]]);
    select("second");
    await act(async () => download.resolve(new Blob(["previous"])));
    expect(saveBlobAsFile).not.toHaveBeenCalled();
  });

  it("keeps drafts separate and restores the saved version on returning to the same path", async () => {
    const { open, select } = await twoProjects();
    const save = pending<void>();
    let saved = "same";
    mockApi.fetchFileBlob.mockImplementation(
      async (id) => new Blob([id === "first" ? saved : "same"]),
    );
    mockApi.saveText.mockImplementationOnce(async (_id, _path, value) => {
      await save.promise;
      saved = value;
    });
    await open("shared.txt");
    const first = await screen.findByDisplayValue("same");
    fireEvent.change(first, { target: { value: "saved draft" } });
    fireEvent.keyDown(first, { key: "s", ctrlKey: true });
    expect(mockApi.saveText).toHaveBeenCalledExactlyOnceWith(
      "first",
      "shared.txt",
      "saved draft",
      "same",
    );

    select("second");
    await open("shared.txt");
    const second = await screen.findByDisplayValue("same");
    fireEvent.change(second, { target: { value: "another draft" } });
    await act(async () => save.resolve());
    expect(second).toHaveValue("another draft");
    select("first");
    expect(await screen.findByLabelText("file source")).toHaveValue(
      "saved draft",
    );
    select("second");
    expect(await screen.findByLabelText("file source")).toHaveValue(
      "another draft",
    );
    expect(mockApi.saveText).toHaveBeenCalledTimes(1);
  });

  function LocationProbe() {
    const location = useLocation();
    const navigate = useNavigate();
    return (
      <>
        <output data-testid="current-path">
          {location.pathname}
          {location.search}
          {location.hash}
        </output>
        <button onClick={() => navigate(-1)}>Go back</button>
        <button onClick={() => navigate(1)}>Go forward</button>
      </>
    );
  }

  function routedPage(path: string) {
    return render(
      <MemoryRouter initialEntries={[path]}>
        <LocationProbe />
        <WorkspacesPage />
      </MemoryRouter>,
    );
  }

  it("reflects selection in the URL and honors back, forward and reload over stale storage", async () => {
    const page = routedPage("/workspaces/default?view=list#pane");
    fireEvent.click(await screen.findByTestId("workspace-item-code_ai_team"));
    const path = screen.getByTestId("current-path");
    expect(path).toHaveTextContent("/workspaces/code_ai_team?view=list#pane");
    fireEvent.click(screen.getByText("Go back"));
    expect(screen.getByTestId("workspace-item-default")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.click(screen.getByText("Go forward"));
    expect(screen.getByTestId("workspace-item-code_ai_team")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const selected = path.textContent!;
    page.unmount();
    localStorage.setItem("octop:standalone-workspace-id", "default");
    mockApi.listFiles.mockClear();
    routedPage(selected);
    expect(
      await screen.findByTestId("workspace-item-code_ai_team"),
    ).toHaveAttribute("aria-selected", "true");
    expect(mockApi.listFiles).toHaveBeenCalledExactlyOnceWith(
      "code_ai_team",
      ".",
    );
  });

  it("escapes fullscreen without closing a file or discarding edits", async () => {
    const { open } = await twoProjects();
    await open("other.txt");
    const editor = await screen.findByLabelText("file source");
    fireEvent.change(editor, { target: { value: "draft" } });
    fireEvent.click(screen.getByLabelText("全屏查看"));
    expect(screen.getByLabelText("退出全屏")).toBeVisible();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByLabelText("全屏查看")).toBeVisible();
    expect(editor).toHaveValue("draft");
  });

  it("asks for confirmation and submits removal once, then repairs the selected URL", async () => {
    const initial = await mockApi.list();
    const remove = pending<{ deleted: boolean }>();
    mockApi.remove.mockReturnValue(remove.promise);
    routedPage("/workspaces/code_ai_team");
    const trigger = await screen.findByLabelText("移除工作区 ai-team");
    fireEvent.click(trigger);
    expect(mockApi.remove).not.toHaveBeenCalled();
    const dialog = within(await screen.findByRole("dialog"));
    await waitFor(() =>
      expect(dialog.getByText(/不会删除磁盘文件/)).toBeVisible(),
    );
    fireEvent.click(dialog.getByRole("button", { name: /取\s*消/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockApi.remove).not.toHaveBeenCalled();

    fireEvent.click(trigger);
    const confirm = within(await screen.findByRole("dialog")).getByRole(
      "button",
      { name: "确认移除" },
    );
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(mockApi.remove).toHaveBeenCalledExactlyOnceWith("code_ai_team");
    mockApi.list.mockResolvedValue({ items: initial.items.slice(0, 1) });
    await act(async () => remove.resolve({ deleted: true }));
    await waitFor(() =>
      expect(screen.queryByTestId("workspace-item-code_ai_team")).toBeNull(),
    );
    expect(screen.getByTestId("current-path")).toHaveTextContent(
      "/workspaces/default",
    );
  });

  it("keeps a picked directory on failed add and permits retry without duplicate requests", async () => {
    const pick = pending<string>();
    const openDirectoryPicker = vi.fn().mockReturnValue(pick.promise);
    vi.stubGlobal("octopDesktop", { openDirectoryPicker });
    try {
      const { items } = await mockApi.list();
      const item = items[1];
      mockApi.list.mockResolvedValueOnce({ items: items.slice(0, 1) });
      mockApi.create
        .mockRejectedValueOnce(new Error("unavailable"))
        .mockRejectedValueOnce(new Error("retry"))
        .mockResolvedValueOnce(item);
      routedPage("/workspaces/default");
      await screen.findByTestId("workspace-item-default");
      const buttons = screen.getAllByRole("button", { name: "添加工作区" });
      buttons.forEach((button) => fireEvent.click(button));
      expect(openDirectoryPicker).toHaveBeenCalledTimes(1);
      await act(async () => pick.resolve(item.root_path));
      const dialog = within(await screen.findByRole("dialog"));
      const [path, name] = dialog.getAllByRole("textbox");
      expect(path).toHaveValue(item.root_path);
      fireEvent.change(name, { target: { value: "retry name" } });
      fireEvent.keyDown(name, { key: "Enter", keyCode: 13 });
      await waitFor(() => {
        expect(mockApi.create).toHaveBeenCalledTimes(2);
        expect(name).toBeEnabled();
      });
      expect(path).toHaveValue(item.root_path);
      expect(name).toHaveValue("retry name");
      fireEvent.click(dialog.getByRole("button", { name: /添\s*加/ }));
      // The modal can close before the router commits its transition.
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(screen.getByTestId("current-path")).toHaveTextContent(
          "/workspaces/code_ai_team",
        );
        expect(
          screen.getByTestId("workspace-item-code_ai_team"),
        ).toHaveAttribute("aria-selected", "true");
      });
      expect(mockApi.create).toHaveBeenCalledTimes(3);
      expect(mockApi.create).toHaveBeenLastCalledWith({
        location: item.root_path,
        name: "retry name",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("restores a cached search without aborting the new workspace request", async () => {
    const { tree, select } = await twoProjects();
    fireEvent.change(tree().getByRole("textbox"), {
      target: { value: "shared" },
    });
    await tree().findByTitle("shared.txt");
    select("second");
    await tree().findByTitle("shared.txt");
    select("first");
    expect(tree().getByRole("textbox")).toHaveValue("shared");
    expect(mockApi.listFiles.mock.lastCall?.[3].aborted).toBe(false);
    expect(await tree().findByTitle("shared.txt")).toBeVisible();
  });

  it("refetches a workspace context interrupted after the tree loaded", async () => {
    const old = pending<unknown>();
    mockApi.gitStatus.mockReturnValueOnce(old.promise);
    const { tree, select, git } = await twoProjects();
    git();
    select("second");
    await tree().findByTitle("shared.txt");
    select("first");
    await act(async () => old.resolve({ is_repo: false }));
    expect(await tree().findByTitle("other.txt")).toBeVisible();
    expect(
      mockApi.gitStatus.mock.calls.filter(([id]) => id === "first"),
    ).toHaveLength(2);
  });

  it("keeps a later user selection when a native picker completes in the background", async () => {
    const pick = pending<string>();
    vi.stubGlobal("octopDesktop", { openDirectoryPicker: () => pick.promise });
    try {
      const initial = await mockApi.list();
      const added = { ...initial.items[1], id: "new", name: "New project" };
      mockApi.create.mockResolvedValueOnce(added);
      routedPage("/workspaces/default");
      const other = await screen.findByTestId("workspace-item-code_ai_team");
      fireEvent.click(screen.getByLabelText("添加工作区"));
      fireEvent.click(other);
      mockApi.list.mockResolvedValue({ items: [...initial.items, added] });
      await act(async () => pick.resolve("/new-directory"));
      await screen.findByTestId("workspace-item-new");
      expect(screen.getByTestId("current-path")).toHaveTextContent(
        "/workspaces/code_ai_team",
      );
      expect(other).toHaveAttribute("aria-selected", "true");
    } finally {
      vi.unstubAllGlobals();
    }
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
