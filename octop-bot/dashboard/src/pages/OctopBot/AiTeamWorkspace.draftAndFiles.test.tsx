import { EditorView } from "@codemirror/view";
import fs from "node:fs";
import path from "node:path";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { aiTeamApi, type AiTeamTaskEvent } from "../../api/modules/octopBot";
import styles from "./AiTeamWorkspace.module.less";
import {
  buildOverview,
  buildTaskSummary,
  getMockAuthUser,
  renderWorkspace,
  resetAiTeamWorkspaceTestEnv,
} from "./workspace/__tests__/aiTeamWorkspaceTestFixtures";

vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => getMockAuthUser(),
}));

vi.mock("../../context/AgentContext", () => ({
  useAgent: () => ({ agents: [], refresh: vi.fn() }),
}));

vi.mock("../../hooks/useIsMobile", () => ({
  useIsMobile: () => false,
}));

beforeEach(() => {
  resetAiTeamWorkspaceTestEnv();
});

describe("AiTeamWorkspace collaborative drafting preview & task file opening", () => {
  it("preserves streaming draft across executing -> checking, renders executor handoff card, and restores from SSE snapshot", async () => {
    const execTask = buildTaskSummary({
      group_id: "g_draft_keep",
      name: "梳理功能文档",
      pipeline_stage: "executing",
      current_version: 0,
      pipeline_roles: [
        {
          agent_id: "ai-planner",
          name: "规划 AI",
          role_slot: "planner",
          order: 1,
        },
        {
          agent_id: "ai-executor",
          name: "功能文档梳理专家",
          role_slot: "executor",
          order: 2,
        },
        {
          agent_id: "ai-checker",
          name: "检查 AI",
          role_slot: "checker",
          order: 3,
        },
      ],
    });
    const checkingTask = { ...execTask, pipeline_stage: "checking" as const };
    const executorMsg = {
      message_id: "m_exec_done",
      role: "assistant",
      agent_id: "ai-executor",
      slot: "stage-2:executor",
      sender_name: "功能文档梳理专家",
      sender_user_id: null,
      sender_role_title: "",
      text: "功能文档梳理专家已完成交付物正文。",
      time_label: "09:10",
    };

    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({
        tasks: [execTask],
        group: execTask,
        deliverable_versions: [],
        group_messages: [],
      }),
    );
    vi.spyOn(aiTeamApi, "taskDetail").mockResolvedValue({
      group: checkingTask,
      group_messages: [executorMsg],
      group_citations: [],
      stale_requirement_ids: [],
      deliverable_versions: [],
      team_experiences: [],
    });

    let capturedOnEvent: ((evt: AiTeamTaskEvent) => void) | undefined;
    vi.spyOn(aiTeamApi, "subscribeTaskEvents").mockImplementation(
      (_gid, handlers) => {
        capturedOnEvent = handlers.onEvent;
        return () => undefined;
      },
    );

    const view = renderWorkspace({
      activeNav: "tasks",
      urlGroupId: "g_draft_keep",
    });
    await screen.findByText(/AI 团队正在协同起草/);

    // 1. Stream draft during executing
    act(() => {
      capturedOnEvent?.({
        type: "draft_delta",
        group_id: "g_draft_keep",
        role_name: "功能文档梳理专家",
        delta: "# 核心功能文档\n\n## 模块边界\n清晰描述各子系统职责。",
      });
    });
    expect(
      (await screen.findAllByText("核心功能文档")).length,
    ).toBeGreaterThanOrEqual(1);

    // 2. Transition to checking MUST NOT clear streamingDraft!
    act(() => {
      capturedOnEvent?.({
        type: "stage_changed",
        group_id: "g_draft_keep",
        pipeline_stage: "checking",
      });
    });

    await waitFor(() =>
      expect(
        screen.getByText(/初稿正文已保留 · 检查 AI 正在核对中/),
      ).toBeInTheDocument(),
    );
    expect(screen.getAllByText("核心功能文档").length).toBeGreaterThanOrEqual(
      2,
    );
    expect(
      screen.getByText("功能文档梳理专家已完成交付物正文。"),
    ).toBeInTheDocument();

    // 3. Executor handoff card offers inline preview expansion
    fireEvent.click(screen.getByRole("button", { name: /在此处展开正文/ }));
    expect(
      screen.getAllByText("清晰描述各子系统职责。").length,
    ).toBeGreaterThanOrEqual(2);

    // 4. Reconnect SSE snapshot restores draft_text cleanly
    act(() => {
      capturedOnEvent?.({
        type: "snapshot",
        group_id: "g_draft_keep",
        pipeline_stage: "checking",
        draft_text: "# 快照恢复正文\n\n刷新页面后仍可查看。",
        draft_role_name: "功能文档梳理专家",
        draft_complete: true,
      });
    });
    expect(
      (await screen.findAllByText("快照恢复正文")).length,
    ).toBeGreaterThanOrEqual(1);

    view.unmount();
  });

  it("opens task files from deliverable markdown links and workspace file drawer", async () => {
    const readyTask = buildTaskSummary({
      group_id: "g_open_files",
      name: "接口文档核对",
      pipeline_stage: "awaiting_human",
      current_version: 1,
      task_workspace: {
        mode: "documents",
        last_outcome: {
          mode: "documents",
          artifacts: [{ path: "deliverables/deliverable.md", size: 128 }],
        },
      },
    });
    const version1 = {
      version: 1,
      title: "接口文档核对",
      content_md:
        "# 调研交付\n\n详见 [deliverables/spec.md](deliverables/spec.md)。",
      content_hash: "h_open",
      page_summary: "",
      input_doc_name: "输入.md",
      author_label: "功能文档梳理专家",
      checker_verdict: "passed" as const,
      check_fixed: "",
      check_attention: "",
      checker_summary: "",
      human_status: "pending" as const,
      human_comment: "",
      citations: [],
      experiences: [],
      time_label: "09:12",
    };

    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({
        tasks: [readyTask],
        group: readyTask,
        deliverable_versions: [version1],
        group_messages: [],
      }),
    );
    vi.spyOn(aiTeamApi, "subscribeTaskEvents").mockImplementation(
      () => () => undefined,
    );
    const listFilesSpy = vi
      .spyOn(aiTeamApi, "listTaskFiles")
      .mockResolvedValue({
        group_id: "g_open_files",
        path: ".",
        mode: "documents",
        has_workspace: true,
        entries: [
          {
            name: "deliverables",
            path: "deliverables",
            is_dir: true,
            size: 0,
            mtime: 0,
          },
        ],
      });
    const downloadSpy = vi
      .spyOn(aiTeamApi, "downloadTaskFile")
      .mockResolvedValue(
        new Blob(["# 详细规范\n\n这是从工作区打开的文件内容。"], {
          type: "text/markdown",
        }),
      );

    const view = renderWorkspace({
      activeNav: "tasks",
      urlGroupId: "g_open_files",
    });

    // Click inline markdown file link -> activates docked "工作区" tab in right panel
    const fileLink = await screen.findByText("deliverables/spec.md");
    fireEvent.click(fileLink);

    await waitFor(() =>
      expect(downloadSpy).toHaveBeenCalledWith(
        "g_open_files",
        "deliverables/spec.md",
        true,
        expect.anything(),
      ),
    );
    expect(
      await screen.findByText("这是从工作区打开的文件内容。"),
    ).toBeInTheDocument();

    // Navigate back to root directory listing via breadcrumb "工作区"
    const wsPanel = screen.getByTestId("ai-team-workspace-panel");
    const rootCrumb = Array.from(wsPanel.querySelectorAll("nav button")).find(
      (btn) => btn.textContent === "工作区",
    );
    expect(rootCrumb).toBeDefined();
    fireEvent.click(rootCrumb!);
    await waitFor(() => expect(listFilesSpy).toHaveBeenCalled());
    expect(await screen.findByText("deliverables")).toBeInTheDocument();

    // Closing the docked "工作区" tab returns to "成果审阅"
    fireEvent.click(screen.getByRole("button", { name: "关闭工作区" }));
    expect(screen.queryByTestId("ai-team-workspace-panel")).toBeNull();

    view.unmount();
  });

  it("renders code files with CodeMirror 6, highlights #L2-L3 anchor lines, and opens search bar", async () => {
    const codeTask = buildTaskSummary({
      group_id: "g_code_preview",
      code_source: {
        source_id: "src",
        name: "code",
        source_type: "local_dir",
        location: "repo",
        location_display: "repo",
        branch: "main",
        subdirectory: "",
        task_branch: "test",
        access_mode: "",
        sync_status: "",
        sync_message: "",
        head_commit: "",
        file_count_preview: 1,
      },
      name: "后端代码审查",
      pipeline_stage: "awaiting_human",
      current_version: 1,
    });
    const version1 = {
      version: 1,
      title: "后端代码审查",
      content_md:
        "# 代码核对\n\n关键入口见 [src/app.py#L2-L3](src/app.py#L2-L3)。",
      content_hash: "h_code",
      page_summary: "",
      input_doc_name: "输入.md",
      author_label: "执行 AI",
      checker_verdict: "passed" as const,
      check_fixed: "",
      check_attention: "",
      checker_summary: "",
      human_status: "pending" as const,
      human_comment: "",
      citations: [],
      experiences: [],
      time_label: "09:20",
    };

    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({
        tasks: [codeTask],
        group: codeTask,
        deliverable_versions: [version1],
        group_messages: [],
      }),
    );
    vi.spyOn(aiTeamApi, "subscribeTaskEvents").mockImplementation(
      () => () => undefined,
    );
    vi.spyOn(aiTeamApi, "listTaskFiles").mockResolvedValue({
      group_id: "g_code_preview",
      path: ".",
      mode: "local_dir",
      has_workspace: true,
      entries: [],
    });
    const downloadSpy = vi
      .spyOn(aiTeamApi, "downloadTaskFile")
      .mockResolvedValue(
        new Blob(
          [
            "def greet(name: str) -> str:\n",
            '    msg = f"hello {name}"\n',
            "    return msg\n",
          ],
          { type: "text/x-python" },
        ),
      );

    const view = renderWorkspace({
      activeNav: "tasks",
      urlGroupId: "g_code_preview",
    });
    const codeLink = await screen.findByText("src/app.py#L2-L3");
    fireEvent.click(codeLink);

    await waitFor(() =>
      expect(downloadSpy).toHaveBeenCalledWith(
        "g_code_preview",
        "src/app.py",
        true,
        expect.anything(),
      ),
    );
    expect(await screen.findByText("L2-L3")).toBeInTheDocument();
    const cmHost = await screen.findByTestId("cm-code-preview");
    expect(cmHost.getAttribute("data-code-theme")).toBe("one-light");
    await waitFor(() => {
      expect(cmHost.textContent).toContain('msg = f"hello {name}"');
      expect(cmHost.querySelectorAll(".cm-highlighted-line").length).toBe(2);
    });

    const submit = vi.spyOn(aiTeamApi, "rejectDeliverable").mockResolvedValue({
      group_id: "g_code_preview",
      pipeline_stage: "planning",
    });
    const editor = EditorView.findFromDOM(
      cmHost.querySelector(".cm-content")!,
    )!;
    act(() => {
      editor.dispatch({
        selection: {
          anchor: editor.state.doc.line(1).from,
          head: editor.state.doc.line(3).from,
        },
      });
    });
    fireEvent.click(await screen.findByRole("button", { name: /批注 L1-L2/ }));
    const feedback = screen.getByLabelText("代码修改意见");
    expect(feedback).toHaveValue("src/app.py#L1-L2 ");
    const comment = "src/app.py#L1-L2 处理空姓名";
    fireEvent.change(feedback, { target: { value: comment } });
    fireEvent.click(screen.getByRole("button", { name: /提交并返工/ }));
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith("g_code_preview", 1, comment),
    );
    // Switch code theme to One Dark and verify live reconfiguration
    fireEvent.change(screen.getByLabelText("选择代码主题"), {
      target: { value: "one-dark" },
    });
    await waitFor(() => {
      expect(cmHost.getAttribute("data-code-theme")).toBe("one-dark");
    });

    // Built-in search button opens CodeMirror's search panel
    fireEvent.click(screen.getByRole("button", { name: /查找/ }));
    await waitFor(() => {
      expect(cmHost.querySelector(".cm-search")).not.toBeNull();
    });

    view.unmount();
  });

  it("renders HTML files in a full-height flex container instead of 150px default iframe", async () => {
    const htmlTask = buildTaskSummary({
      group_id: "g_html_preview",
      name: "架构图预览",
      pipeline_stage: "awaiting_human",
      current_version: 1,
    });
    const version1 = {
      version: 1,
      title: "架构图预览",
      content_md:
        "# 架构文档\n\n查看交互图 [项目架构图.html](项目架构图.html)。",
      content_hash: "h_html",
      page_summary: "",
      input_doc_name: "输入.md",
      author_label: "执行 AI",
      checker_verdict: "passed" as const,
      check_fixed: "",
      check_attention: "",
      checker_summary: "",
      human_status: "pending" as const,
      human_comment: "",
      citations: [],
      experiences: [],
      time_label: "10:15",
    };

    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({
        tasks: [htmlTask],
        group: htmlTask,
        deliverable_versions: [version1],
        group_messages: [],
      }),
    );
    vi.spyOn(aiTeamApi, "subscribeTaskEvents").mockImplementation(
      () => () => undefined,
    );
    vi.spyOn(aiTeamApi, "listTaskFiles").mockResolvedValue({
      group_id: "g_html_preview",
      path: ".",
      mode: "documents",
      has_workspace: true,
      entries: [],
    });
    vi.spyOn(aiTeamApi, "downloadTaskFile").mockResolvedValue(
      new Blob(
        ["<!DOCTYPE html><html><body><h1>交互式技术架构图</h1></body></html>"],
        {
          type: "text/html",
        },
      ),
    );

    const view = renderWorkspace({
      activeNav: "tasks",
      urlGroupId: "g_html_preview",
    });
    fireEvent.click(await screen.findByText("项目架构图.html"));

    const iframe = await screen.findByTitle("HTML preview");
    expect(iframe.getAttribute("srcdoc")).toContain("交互式技术架构图");
    expect(iframe.parentElement?.style.display).toBe("flex");
    expect(iframe.parentElement?.style.flex).toContain("1");

    view.unmount();
  });

  it("opens directory links as folder listings and previews extensionless UTF-8 text files via byte probing", async () => {
    const dirAndProbeTask = buildTaskSummary({
      group_id: "g_dir_probe",
      name: "目录与无后缀文本探测",
      pipeline_stage: "awaiting_human",
      current_version: 1,
    });
    const version1 = {
      version: 1,
      title: "目录与无后缀文本探测",
      content_md:
        "# 目录核对\n\n请查看目录 [agent-service/](agent-service/) 与配置 [config/.env.example](config/.env.example)。",
      content_hash: "h_probe",
      page_summary: "",
      input_doc_name: "输入.md",
      author_label: "执行 AI",
      checker_verdict: "passed" as const,
      check_fixed: "",
      check_attention: "",
      checker_summary: "",
      human_status: "pending" as const,
      human_comment: "",
      citations: [],
      experiences: [],
      time_label: "09:40",
    };

    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({
        tasks: [dirAndProbeTask],
        group: dirAndProbeTask,
        deliverable_versions: [version1],
        group_messages: [],
      }),
    );
    vi.spyOn(aiTeamApi, "subscribeTaskEvents").mockImplementation(
      () => () => undefined,
    );
    const listFilesSpy = vi
      .spyOn(aiTeamApi, "listTaskFiles")
      .mockResolvedValue({
        group_id: "g_dir_probe",
        path: "agent-service",
        mode: "local_dir",
        has_workspace: true,
        entries: [
          {
            name: "Python接口文档.md",
            path: "agent-service/Python接口文档.md",
            is_dir: false,
            size: 512,
            mtime: 1,
          },
        ],
      });
    const downloadSpy = vi
      .spyOn(aiTeamApi, "downloadTaskFile")
      .mockResolvedValue(
        new Blob(["API_BASE_URL=http://127.0.0.1:8000\nTIMEOUT_SEC=30\n"], {
          type: "application/octet-stream",
        }),
      );

    const view = renderWorkspace({
      activeNav: "tasks",
      urlGroupId: "g_dir_probe",
    });

    // 1. Clicking trailing-slash directory link jumps straight into directory listing
    fireEvent.click(await screen.findByText("agent-service/"));
    await waitFor(() =>
      expect(listFilesSpy).toHaveBeenCalledWith(
        "g_dir_probe",
        "agent-service",
        expect.anything(),
      ),
    );
    expect(await screen.findByText("Python接口文档.md")).toBeInTheDocument();
    expect(downloadSpy).not.toHaveBeenCalled();

    // 2. Clicking .env.example (not in static TEXT_EXTENSIONS whitelist) probes UTF-8 bytes and previews in CodeMirror 6
    fireEvent.click(screen.getByText("config/.env.example"));
    await waitFor(() =>
      expect(downloadSpy).toHaveBeenCalledWith(
        "g_dir_probe",
        "config/.env.example",
        true,
        expect.anything(),
      ),
    );
    const cmHost = await screen.findByTestId("cm-code-preview");
    await waitFor(() => {
      expect(cmHost.textContent).toContain(
        "API_BASE_URL=http://127.0.0.1:8000",
      );
    });

    view.unmount();
  });

  it("auto-switches unbuilt Vite SPA index.html to source mode with notice and inlines relative CSS/JS for static HTML prototypes", async () => {
    const htmlTask = buildTaskSummary({
      group_id: "g_index_html",
      name: "index.html 预览兼容测试",
      pipeline_stage: "awaiting_human",
      current_version: 1,
    });
    const version1 = {
      version: 1,
      title: "index.html 预览兼容测试",
      content_md:
        "查看前端入口 [web/index.html](web/index.html) 与原型首页 [proto/index.html](proto/index.html)。",
      content_hash: "h_idx",
      page_summary: "",
      input_doc_name: "输入.md",
      author_label: "执行 AI",
      checker_verdict: "passed" as const,
      check_fixed: "",
      check_attention: "",
      checker_summary: "",
      human_status: "pending" as const,
      human_comment: "",
      citations: [],
      experiences: [],
      time_label: "10:15",
    };

    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({
        tasks: [htmlTask],
        group: htmlTask,
        deliverable_versions: [version1],
        group_messages: [],
      }),
    );
    vi.spyOn(aiTeamApi, "subscribeTaskEvents").mockImplementation(
      () => () => undefined,
    );
    vi.spyOn(aiTeamApi, "listTaskFiles").mockResolvedValue({
      group_id: "g_index_html",
      path: ".",
      mode: "local_dir",
      has_workspace: true,
      entries: [],
    });

    const spaEntryHtml = [
      "<!DOCTYPE html>",
      "<html><body>",
      '<div id="app"><div class="loading-box">Loading...</div></div>',
      '<script type="module" src="/src/main.ts"></script>',
      "</body></html>",
    ].join("\n");

    const protoHtml = [
      "<!DOCTYPE html>",
      "<html><head>",
      '<link rel="stylesheet" href="css/style.css">',
      "</head><body>",
      "<h1>原型统一首页</h1>",
      '<script src="js/common.js"></script>',
      "</body></html>",
    ].join("\n");

    vi.spyOn(aiTeamApi, "downloadTaskFile").mockImplementation(
      async (_gid, filePath) => {
        if (filePath === "web/index.html") {
          return new Blob([spaEntryHtml], { type: "text/html" });
        }
        if (filePath === "proto/index.html") {
          return new Blob([protoHtml], { type: "text/html" });
        }
        if (filePath === "proto/css/style.css") {
          return new Blob([".proto-header { color: #1a237e; }"], {
            type: "text/css",
          });
        }
        if (filePath === "proto/js/common.js") {
          return new Blob(["window.__PROTO_READY__ = true;"], {
            type: "application/javascript",
          });
        }
        throw new Error(`unexpected path: ${filePath}`);
      },
    );

    const view = renderWorkspace({
      activeNav: "tasks",
      urlGroupId: "g_index_html",
    });

    // 1. Opening Vite SPA entry web/index.html auto-falls back to CodeMirror source view + banner
    fireEvent.click(await screen.findByText("web/index.html"));
    expect(
      await screen.findByText(/前端工程入口模板（引用 \/src\/main\.ts）/),
    ).toBeInTheDocument();
    const cmHost = await screen.findByTestId("cm-code-preview");
    await waitFor(() => {
      expect(cmHost.textContent).toContain("/src/main.ts");
    });

    // Manual toggle to 预览 shows sandbox warning banner with "查看源码" button
    fireEvent.click(screen.getByText("预览"));
    expect(await screen.findByTitle("HTML preview")).toBeInTheDocument();
    const switchBtn = await screen.findByRole("button", { name: "查看源码" });
    fireEvent.click(switchBtn);
    expect(await screen.findByTestId("cm-code-preview")).toBeInTheDocument();

    // 2. Opening multi-file static prototype proto/index.html stays in 预览 and inlines css/style.css + js/common.js
    fireEvent.click(screen.getByText("proto/index.html"));
    const protoFrame = await screen.findByTitle("HTML preview");
    await waitFor(() => {
      const srcDoc = protoFrame.getAttribute("srcdoc") || "";
      expect(srcDoc).toContain("原型统一首页");
      expect(srcDoc).toContain(".proto-header { color: #1a237e; }");
      expect(srcDoc).toContain("window.__PROTO_READY__ = true;");
    });

    // Switching proto/index.html to 源码 preserves original untouched <link> tag
    fireEvent.click(screen.getByText("源码"));
    const protoSource = await screen.findByTestId("cm-code-preview");
    await waitFor(() => {
      expect(protoSource.textContent).toContain('href="css/style.css"');
    });

    view.unmount();
  });

  it("maximizes workspace file preview without stacking-context clipping, preserves mounted viewer, and exits cleanly", async () => {
    const fsTask = buildTaskSummary({
      group_id: "g_ws_fullscreen",
      name: "工作区全屏验证",
      pipeline_stage: "awaiting_human",
      current_version: 1,
    });
    const version1 = {
      version: 1,
      title: "工作区全屏验证",
      content_md: "查看代码 [src/main.ts](src/main.ts)。",
      content_hash: "h_fs",
      page_summary: "",
      input_doc_name: "输入.md",
      author_label: "执行 AI",
      checker_verdict: "passed" as const,
      check_fixed: "",
      check_attention: "",
      checker_summary: "",
      human_status: "pending" as const,
      human_comment: "",
      citations: [],
      experiences: [],
      time_label: "10:30",
    };

    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({
        tasks: [fsTask],
        group: fsTask,
        deliverable_versions: [version1],
        group_messages: [],
      }),
    );
    vi.spyOn(aiTeamApi, "subscribeTaskEvents").mockImplementation(
      () => () => undefined,
    );
    vi.spyOn(aiTeamApi, "listTaskFiles").mockResolvedValue({
      group_id: "g_ws_fullscreen",
      path: ".",
      mode: "local_dir",
      has_workspace: true,
      entries: [
        { name: "dist", path: "dist", is_dir: true, size: 0, mtime: 1 },
        {
          name: "CHANGELOG.md",
          path: "CHANGELOG.md",
          is_dir: false,
          size: 4300,
          mtime: 1,
        },
      ],
    });
    vi.spyOn(aiTeamApi, "downloadTaskFile").mockResolvedValue(
      new Blob(["export const ready = true;\n"], { type: "text/typescript" }),
    );

    const view = renderWorkspace({
      activeNav: "tasks",
      urlGroupId: "g_ws_fullscreen",
    });
    fireEvent.click(await screen.findByText("src/main.ts"));

    const cmBefore = await screen.findByTestId("cm-code-preview");
    const enterFsBtn = screen.getByRole("button", { name: "全屏预览" });
    expect(enterFsBtn).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(enterFsBtn);

    const exitFsBtn = screen.getByRole("button", { name: "退出全屏预览" });
    expect(exitFsBtn).toHaveAttribute("aria-pressed", "true");
    expect(exitFsBtn).toHaveTextContent("退出全屏");
    expect(screen.queryByRole("button", { name: "收起右栏" })).toBeNull();

    // Viewer stays mounted in place (no portal remount / lost editor instance)
    const cmAfter = screen.getByTestId("cm-code-preview");
    expect(cmAfter).toBe(cmBefore);
    const aside = cmAfter.closest("aside");
    expect(aside).not.toBeNull();
    expect(aside?.className).toContain(styles.rightColMaximized);
    expect(
      view.container.querySelector(`.${styles.rightMaxBackdrop}`),
    ).not.toBeNull();

    // Open a dialog over fullscreen -> Escape must not exit fullscreen underneath
    const fakeDialog = document.createElement("div");
    fakeDialog.setAttribute("role", "dialog");
    document.body.appendChild(fakeDialog);
    try {
      fireEvent.keyDown(window, { key: "Escape" });
      expect(
        screen.getByRole("button", { name: "退出全屏预览" }),
      ).toBeInTheDocument();
    } finally {
      fakeDialog.remove();
    }

    // Escape with no open dialog exits fullscreen
    fireEvent.keyDown(window, { key: "Escape" });
    expect(
      screen.getByRole("button", { name: "全屏预览" }),
    ).toBeInTheDocument();
    expect(aside?.className).not.toContain(styles.rightColMaximized);

    // Guard CSS stacking contract: .appWindow must not establish a z-index stacking
    // context that traps .rightColMaximized below .stageBar or MainLayout Sidebar,
    // and .rightColMaximized must reserve macOS window-controls top inset.
    const chromeLess = fs.readFileSync(
      path.resolve(__dirname, "styles/chrome-layout.less"),
      "utf8",
    );
    const appWindowBlock =
      chromeLess.match(/\.appWindow\s*\{[^}]*\}/s)?.[0] ?? "";
    expect(appWindowBlock).not.toMatch(/\bz-index\s*:/);

    const dockLess = fs.readFileSync(
      path.resolve(__dirname, "styles/task-workspace-dock.less"),
      "utf8",
    );
    const maxBlock =
      dockLess.match(
        /\.rightColMaximized\.rightColMaximized\s*\{[^}]*\}/s,
      )?.[0] ?? "";
    expect(maxBlock).toContain("--window-controls-inset-start");

    view.unmount();
  });

  it("places workspace viewer/preview pane on the left and directory tree on the right with right-side drag resize", async () => {
    const swapTask = buildTaskSummary({
      group_id: "g_ws_swap",
      name: "工作区左右布局验证",
      pipeline_stage: "awaiting_human",
      current_version: 1,
    });
    const version1 = {
      version: 1,
      title: "工作区左右布局验证",
      content_md: "查看文件 [README.md](README.md)。",
      content_hash: "h_swap",
      page_summary: "",
      input_doc_name: "输入.md",
      author_label: "执行 AI",
      checker_verdict: "passed" as const,
      check_fixed: "",
      check_attention: "",
      checker_summary: "",
      human_status: "pending" as const,
      human_comment: "",
      citations: [],
      experiences: [],
      time_label: "11:00",
    };

    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({
        tasks: [swapTask],
        group: swapTask,
        deliverable_versions: [version1],
        group_messages: [],
      }),
    );
    vi.spyOn(aiTeamApi, "subscribeTaskEvents").mockImplementation(
      () => () => undefined,
    );
    vi.spyOn(aiTeamApi, "listTaskFiles").mockResolvedValue({
      group_id: "g_ws_swap",
      path: ".",
      mode: "local_dir",
      has_workspace: true,
      entries: [
        { name: "src", path: "src", is_dir: true, size: 0, mtime: 1 },
        {
          name: "README.md",
          path: "README.md",
          is_dir: false,
          size: 120,
          mtime: 1,
        },
      ],
    });
    vi.spyOn(aiTeamApi, "downloadTaskFile").mockResolvedValue(
      new Blob(["# 项目说明\n\n测试正文"], { type: "text/markdown" }),
    );

    const view = renderWorkspace({
      activeNav: "tasks",
      urlGroupId: "g_ws_swap",
    });
    fireEvent.click(await screen.findByText("README.md"));
    expect(await screen.findByText("测试正文")).toBeInTheDocument();

    const wsPanel = screen.getByTestId("ai-team-workspace-panel");
    const split = wsPanel.querySelector(`.${styles.wsSplit}`) as HTMLElement;
    expect(split).not.toBeNull();

    // Collapsed by default: viewer pane sits left of the collapsed divider
    const viewerCollapsed = split.querySelector(
      `.${styles.wsViewerPane}`,
    ) as HTMLElement;
    const divider = split.querySelector("[data-split-divider]") as HTMLElement;
    expect(viewerCollapsed.className).toContain(styles.wsViewerPaneFull);
    expect(split.querySelector(`.${styles.wsTreePane}`)).toBeNull();
    expect(Array.from(split.children)).toEqual([viewerCollapsed, divider]);

    // Expand directory tree -> tree pane mounts on the RIGHT of the divider
    fireEvent.click(screen.getByRole("button", { name: "展开目录树" }));
    const treePane = split.querySelector(
      `.${styles.wsTreePane}`,
    ) as HTMLElement;
    expect(treePane).not.toBeNull();
    expect(viewerCollapsed.className).not.toContain(styles.wsViewerPaneFull);
    expect(Array.from(split.children)).toEqual([
      viewerCollapsed,
      divider,
      treePane,
    ]);
    expect(treePane.style.width).toBe("210px");
    expect(
      screen.getByRole("button", { name: "收起目录树" }),
    ).toBeInTheDocument();

    // Dragging the divider LEFT widens the right-side directory tree; viewer stays flex:1
    const resizeHandle = screen.getByRole("separator", {
      name: "调整工作区目录宽度",
    });
    fireEvent(
      resizeHandle,
      new MouseEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 600,
      }),
    );
    fireEvent(
      document,
      new MouseEvent("pointermove", {
        bubbles: true,
        cancelable: true,
        clientX: 540,
      }),
    );
    fireEvent(
      document,
      new MouseEvent("pointerup", {
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(treePane.style.width).toBe("270px");
    expect(viewerCollapsed.style.width).toBe("");

    // Guard CSS seam borders: viewer owns left rounded corners, tree owns right rounded corners
    const dockLess = fs.readFileSync(
      path.resolve(__dirname, "styles/task-workspace-dock.less"),
      "utf8",
    );
    const treeBlock = dockLess.match(/\.wsTreePane\s*\{[^}]*\}/s)?.[0] ?? "";
    const viewerBlock =
      dockLess.match(/\.wsViewerPane\s*\{[^}]*\}/s)?.[0] ?? "";
    const viewerFullBlock =
      dockLess.match(/\.wsViewerPaneFull\s*\{[^}]*\}/s)?.[0] ?? "";
    expect(treeBlock).toMatch(/border-left:\s*none/);
    expect(viewerBlock).toMatch(/border-right:\s*none/);
    expect(viewerFullBlock).toMatch(/border-right:\s*1px solid/);

    view.unmount();
  });
});
