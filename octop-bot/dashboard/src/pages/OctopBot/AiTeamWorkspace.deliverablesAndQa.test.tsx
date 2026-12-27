import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { aiTeamApi, type AiTeamTaskEvent } from "../../api/modules/octopBot";
import {
  buildMarkdownDiffSummary,
  distillExperienceSentence,
  extractTaskTitle,
  taskStatusMeta,
} from "./aiTeamUtils";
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

vi.mock("../../utils/desktopBridge", () => ({
  isDesktopShell: () => false,
  getDesktopBridge: () => null,
}));

describe("AiTeamWorkspace deliverables, Markdown/table diffs, live progress & post-deliverable Q&A", () => {
  beforeEach(() => {
    resetAiTeamWorkspaceTestEnv();
  });

  it("maps all pipeline stages to 3 converged labels and builds structured Markdown diff blocks", () => {
    expect(taskStatusMeta("planning")).toEqual({
      label: "进行中",
      tone: "brand",
    });
    expect(taskStatusMeta("executing")).toEqual({
      label: "进行中",
      tone: "brand",
    });
    expect(taskStatusMeta("checking")).toEqual({
      label: "进行中",
      tone: "brand",
    });
    expect(taskStatusMeta("executing_actions")).toEqual({
      label: "进行中",
      tone: "brand",
    });
    expect(taskStatusMeta("need_info")).toEqual({
      label: "待处理",
      tone: "amber",
    });
    expect(taskStatusMeta("paused")).toEqual({
      label: "待处理",
      tone: "amber",
    });
    expect(taskStatusMeta("awaiting_human", buildTaskSummary())).toEqual({
      label: "待处理",
      tone: "amber",
    });
    expect(
      taskStatusMeta("awaiting_human", buildTaskSummary({ collaborators: [] })),
    ).toEqual({ label: "待处理", tone: "amber" });
    expect(taskStatusMeta("exec_countdown")).toEqual({
      label: "待处理",
      tone: "amber",
    });
    expect(taskStatusMeta("exec_stopped")).toEqual({
      label: "待处理",
      tone: "red",
    });
    expect(taskStatusMeta("approved")).toEqual({
      label: "已完成",
      tone: "green",
    });
    expect(taskStatusMeta("error")).toEqual({ label: "待处理", tone: "red" });
    expect(
      taskStatusMeta(
        "awaiting_human",
        buildTaskSummary({
          conflict: {
            id: "c1",
            topic: "规则分歧",
            sides: [],
            ai_suggestion: "",
            options: [],
          },
        }),
      ),
    ).toEqual({ label: "待处理", tone: "red" });

    const oldMd = [
      "# 标题",
      "",
      "## 第一节",
      "保持不变",
      "",
      "## 第二节",
      "- 旧规则",
    ].join("\n");
    const newMd = [
      "# 标题",
      "",
      "## 第一节",
      "保持不变",
      "",
      "## 第二节",
      "- 新规则",
      "- 新增补充项",
    ].join("\n");

    const fullDiff = buildMarkdownDiffSummary(oldMd, newMd, false);
    expect(fullDiff.addLines).toBeGreaterThanOrEqual(2);
    expect(fullDiff.delLines).toBeGreaterThanOrEqual(1);
    expect(
      fullDiff.segments.some((s) => s.kind === "add" && s.badge === "改为"),
    ).toBe(true);

    const changesOnly = buildMarkdownDiffSummary(oldMd, newMd, true);
    expect(
      changesOnly.segments.some(
        (s) => s.kind === "same" && s.markdown.includes("## 第二节"),
      ),
    ).toBe(true);
    expect(
      changesOnly.segments.some((s) => s.markdown.includes("保持不变")),
    ).toBe(false);
    expect(changesOnly.segments.some((s) => s.kind === "collapsed")).toBe(true);

    // Table diff preserves column headers inside modified row segments even in onlyChanges mode
    const oldTable = [
      "## 配额表",
      "| 字段 | 上限 |",
      "| --- | --- |",
      "| 单日兑换 | 2 |",
    ].join("\n");
    const newTable = [
      "## 配额表",
      "| 字段 | 上限 |",
      "| --- | --- |",
      "| 单日兑换 | 3 |",
    ].join("\n");
    const tblDiff = buildMarkdownDiffSummary(oldTable, newTable, true);
    expect(tblDiff.modBlocks).toBe(1);
    expect(tblDiff.addBlocks).toBe(0);
    expect(tblDiff.delBlocks).toBe(0);
    const modSeg = tblDiff.segments.find((s) => s.badge === "改为");
    expect(modSeg?.markdown).toContain("| 字段 | 上限 |");
    expect(modSeg?.markdown).toContain("| 单日兑换 | 3 |");

    // Full diff keeps table headers for unchanged middle rows (replace attachments, keep links & perms, append sampling)
    const oldMigrationTable = [
      "| 核对项 | 验收标准 |",
      "| --- | --- |",
      "| 附件 | 校验附件可下载 |",
      "| 链接 | 站内链接无 404 |",
      "| 权限 | 继承原有空间权限 |",
    ].join("\n");
    const newMigrationTable = [
      "| 核对项 | 验收标准 |",
      "| --- | --- |",
      "| 附件 | 校验附件可下载并记录异常附件清单 |",
      "| 链接 | 站内链接无 404 |",
      "| 权限 | 继承原有空间权限 |",
      "| 文档抽检 | 抽检五篇知识文档核对排版 |",
    ].join("\n");
    const fullTableDiff = buildMarkdownDiffSummary(
      oldMigrationTable,
      newMigrationTable,
      false,
    );
    expect(fullTableDiff.modBlocks).toBe(1);
    expect(fullTableDiff.addBlocks).toBe(1);
    expect(fullTableDiff.delBlocks).toBe(0);
    const middleSameSeg = fullTableDiff.segments.find(
      (s) => s.kind === "same" && s.markdown.includes("站内链接无 404"),
    );
    expect(middleSameSeg?.markdown).toContain("| 核对项 | 验收标准 |");
    expect(middleSameSeg?.markdown).toContain("| --- | --- |");
    expect(middleSameSeg?.markdown).toContain("| 链接 | 站内链接无 404 |");
    expect(middleSameSeg?.markdown).toContain("| 权限 | 继承原有空间权限 |");
    const addedSamplingSeg = fullTableDiff.segments.find(
      (s) => s.kind === "add" && s.badge === "新增",
    );
    expect(addedSamplingSeg?.markdown).toContain("| 核对项 | 验收标准 |");
    expect(addedSamplingSeg?.markdown).toContain("抽检五篇知识文档");

    expect(extractTaskTitle("请帮我设计一套老客户积分兑换方案。")).toContain(
      "一套老客户积分兑换方案",
    );
    expect(distillExperienceSentence("增加幂等校验")).toContain("增加幂等校验");
  });

  it("renders visual Markdown diff with formatted GFM tables, citation pills, and changes-only toggle", async () => {
    const richOv = buildOverview({
      deliverable_versions: [
        {
          version: 2,
          title: "富文本交付物",
          content_md: [
            "# 交付方案",
            "",
            "必须遵循 #M-402 的防重限制。",
            "",
            "| 字段 | 类型 |",
            "| --- | --- |",
            "| user_id | BIGINT |",
            "",
            "```sql",
            "-- code block #M-999 stays plain text",
            "SELECT * FROM users;",
            "```",
          ].join("\n"),
          content_hash: "abcdef1234567890",
          page_summary: "v2",
          input_doc_name: "访谈.md",
          checker_verdict: "passed",
          checker_summary: "ok",
          check_fixed: "已自动补齐：表结构索引说明",
          check_attention: "请后端确认字段类型",
          human_status: "pending",
          human_comment: "",
          citations: [],
          experiences: [],
        },
        {
          version: 1,
          title: "富文本交付物",
          content_md: "# 交付方案\n\n初版简述。",
          content_hash: "1111222233334444",
          page_summary: "v1",
          input_doc_name: "访谈.md",
          checker_verdict: "passed",
          checker_summary: "ok",
          human_status: "rejected",
          human_comment: "请补充数据库表结构",
          citations: [],
          experiences: [],
        },
      ],
    });
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(richOv);

    renderWorkspace({ urlGroupId: "g1" });

    // v2 defaults to visual Markdown diff mode ("对比改动")
    expect(await screen.findByText(/第 1 版 → 第 2 版/)).toBeInTheDocument();
    expect(screen.getByText(/检查 AI 已处理：/)).toBeInTheDocument();
    expect(document.querySelector("table")).not.toBeNull();
    expect(screen.getByText("BIGINT")).toBeInTheDocument();

    // Toggle 只看改动 -> 看完整对比
    fireEvent.click(screen.getByRole("button", { name: "只看改动" }));
    expect(
      screen.getByRole("button", { name: "看完整对比" }),
    ).toBeInTheDocument();

    // Switch to 查看全文 -> verify #M-402 is clickable button while #M-999 in SQL block is not
    fireEvent.click(screen.getByRole("button", { name: "查看全文" }));
    expect(screen.getByRole("button", { name: "#M-402" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "#M-999" })).toBeNull();
  });

  it("handles multi-table diffs, retained table rows before prose, standalone pipes, and borderless tables", () => {
    const oldMd = [
      "## 表一：附件核对",
      "| 核对项 | 标准 |",
      "| --- | --- |",
      "| 附件 | 可下载 |",
      "",
      "## 表二：发布审批",
      "| 环节 | 审批人 |",
      "| --- | --- |",
      "| 灰度 | 研发 |",
      "| 正式 | 负责人 |",
      "",
      "补充说明：保留一行正文",
      "",
      "纯文本 A | B 不属于表格",
    ].join("\n");

    const newMd = [
      "## 表一：附件核对",
      "| 核对项 | 标准 |",
      "| --- | --- |",
      "| 附件 | 可下载 |",
      "",
      "## 表二：发布审批",
      "| 环节 | 审批人 |",
      "| --- | --- |",
      "| 灰度 | 研发与测试 |",
      "| 正式 | 负责人 |",
      "",
      "补充说明：保留一行正文",
      "",
      "纯文本 A | B 已修改",
    ].join("\n");

    const fullDiff = buildMarkdownDiffSummary(oldMd, newMd, false);
    const secondTableChanged = fullDiff.segments.find(
      (s) => s.kind === "add" && s.markdown.includes("研发与测试"),
    );
    expect(secondTableChanged).toBeTruthy();
    expect(secondTableChanged?.markdown).toContain("| 环节 | 审批人 |");
    expect(secondTableChanged?.markdown).not.toContain("| 核对项 | 标准 |");

    const retainedSecondTableRow = fullDiff.segments.find(
      (s) => s.kind === "same" && s.markdown.includes("| 正式 | 负责人 |"),
    );
    expect(retainedSecondTableRow?.markdown).toContain("| 环节 | 审批人 |");
    expect(retainedSecondTableRow?.markdown).not.toContain("补充说明");

    const pipeProseChanged = fullDiff.segments.find(
      (s) => s.kind === "add" && s.markdown.includes("纯文本 A | B 已修改"),
    );
    expect(pipeProseChanged?.markdown).not.toContain("| 环节 | 审批人 |");

    // Borderless valid GFM table
    const oldBorderless = [
      "项目 | 状态",
      "--- | ---",
      "迁移 | 待办",
      "验收 | 保留",
    ].join("\n");
    const newBorderless = [
      "项目 | 状态",
      "--- | ---",
      "迁移 | 完成",
      "验收 | 保留",
    ].join("\n");
    const borderlessDiff = buildMarkdownDiffSummary(
      oldBorderless,
      newBorderless,
      false,
    );
    const retainedBorderless = borderlessDiff.segments.find(
      (s) => s.kind === "same" && s.markdown.includes("验收 | 保留"),
    );
    expect(retainedBorderless?.markdown).toContain("项目 | 状态\n--- | ---");
  });

  it("renders live external engine tool progress, thinking snippet, and planning stage_delta without redundant refreshes", async () => {
    const planningTask = buildTaskSummary({
      group_id: "g_live",
      name: "Java 接口排查",
      pipeline_stage: "planning",
      current_version: 0,
    });
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(
      buildOverview({
        tasks: [planningTask],
        group: planningTask,
        deliverable_versions: [],
      }),
    );
    const detailSpy = vi.spyOn(aiTeamApi, "taskDetail").mockResolvedValue({
      group: planningTask,
      group_messages: [],
      group_citations: [],
      stale_requirement_ids: [],
      deliverable_versions: [],
      team_experiences: [],
    });
    let capturedOnEvent: ((evt: AiTeamTaskEvent) => void) | undefined;
    vi.spyOn(aiTeamApi, "subscribeTaskEvents").mockImplementation(
      (_gid, cbs) => {
        capturedOnEvent = cbs.onEvent;
        return () => undefined;
      },
    );

    const view = renderWorkspace({ activeNav: "tasks", urlGroupId: "g_live" });
    await waitFor(() =>
      expect(screen.getByText(/AI 团队正在协同起草/)).toBeInTheDocument(),
    );
    detailSpy.mockClear();

    capturedOnEvent?.({
      type: "engine_started",
      group_id: "g_live",
      runner: "antigravity",
      stage: "planning",
      role_name: "Chief",
    });
    capturedOnEvent?.({
      type: "thinking_progress",
      group_id: "g_live",
      stage: "planning",
      role_name: "Chief",
      text: "正在定位 yuncheng-boot-plus 后端 Controller 入口",
    });
    capturedOnEvent?.({
      type: "tool_progress",
      group_id: "g_live",
      stage: "planning",
      role_name: "Chief",
      call_id: "c1",
      title: "read_file: yuncheng-boot-plus/pom.xml",
      status: "running",
    });

    const liveBox = await screen.findByRole("status", {
      name: "实时执行动态",
    });
    expect(
      within(liveBox).getByText(/Chief · antigravity/),
    ).toBeInTheDocument();
    expect(
      within(liveBox).getByText(
        /正在定位 yuncheng-boot-plus 后端 Controller 入口/,
      ),
    ).toBeInTheDocument();
    expect(
      within(liveBox).getByText("read_file: yuncheng-boot-plus/pom.xml"),
    ).toBeInTheDocument();
    expect(within(liveBox).getByText("进行中")).toBeInTheDocument();

    capturedOnEvent?.({
      type: "tool_finished",
      group_id: "g_live",
      stage: "planning",
      role_name: "Chief",
      call_id: "c1",
      title: "read_file: yuncheng-boot-plus/pom.xml",
      status: "completed",
    });
    expect(await within(liveBox).findByText("完成")).toBeInTheDocument();

    capturedOnEvent?.({
      type: "stage_delta",
      group_id: "g_live",
      stage: "planning",
      delta: "## 规划大纲\n1. 后端模块入口",
    });
    expect(await screen.findByText("规划大纲")).toBeInTheDocument();
    // High-frequency live activity events must NOT trigger redundant taskDetail fetches
    expect(detailSpy).not.toHaveBeenCalled();

    view.unmount();
  });

  it("keeps every handoff pinned while selecting and opening different deliverable versions", async () => {
    const ov = buildOverview();
    ov.group_messages = [1, 2].map((n) => ({
      ...ov.group_messages[0],
      message_id: "handoff-" + n,
      handoff_version: n,
      text: "执行 AI已完成交付物正文。",
    }));
    ov.deliverable_versions[0].content_md = "# 第二稿 PAY-409\n\n仅第二稿";
    ov.deliverable_versions[1].content_md = "# 第一稿\n\n原始规则";
    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(ov);
    const view = renderWorkspace({ urlGroupId: "g1" });
    const select = await screen.findByLabelText("选择成果版本");
    const previews = await screen.findAllByRole("button", {
      name: "在此处展开正文",
    });
    expect(previews).toHaveLength(2);
    for (const n of ["2", "1", "2"]) {
      fireEvent.change(select, { target: { value: n } });
      expect(screen.getAllByText("第 1 版已生成")).toHaveLength(1);
      expect(screen.getAllByText("第 2 版已生成")).toHaveLength(1);
    }
    fireEvent.click(previews[0]);
    const first = within(screen.getByRole("group", { name: "第 1 版已生成" }));
    expect(await first.findByText("原始规则")).toBeInTheDocument();
    expect(first.queryByText(/PAY-409/)).toBeNull();
    fireEvent.click(previews[1]);
    const second = within(screen.getByRole("group", { name: "第 2 版已生成" }));
    expect(await second.findByText("仅第二稿")).toBeInTheDocument();
    expect(second.queryByText("原始规则")).toBeNull();
    fireEvent.click(
      screen.getAllByRole("button", { name: "在右侧查看正文" })[0],
    );
    await waitFor(() => expect(select).toHaveValue("1"));
    fireEvent.click(
      screen.getAllByRole("button", { name: "在右侧查看正文" })[1],
    );
    await waitFor(() => expect(select).toHaveValue("2"));
    view.unmount();
  });

  it("defaults to read-only Q&A after report generation, removes right-panel revise button, and supports adopting answer as revision", async () => {
    const taskWithReport = buildTaskSummary({
      group_id: "g_qa_report",
      name: "当前项目是否有 computer use 类似的功能",
      pipeline_stage: "awaiting_human",
      current_version: 1,
    });
    const reportVer = {
      version: 1,
      title: "当前项目是否有 computer use 类似的功能",
      content_md: "# 调研报告\n\n已具备浏览器和远程桌面基础能力。",
      content_hash: "h1",
      page_summary: "调研结论",
      input_doc_name: "任务输入资料.md",
      author_label: "执行 AI",
      checker_verdict: "passed" as const,
      check_fixed: "已核对核心流程与团队要求一致",
      check_attention: "",
      checker_summary: "",
      human_status: "pending" as const,
      human_comment: "",
      citations: [],
      experiences: [],
      time_label: "08:40",
    };
    const baseOv = buildOverview({
      tasks: [taskWithReport],
      group: taskWithReport,
      deliverable_versions: [reportVer],
      group_messages: [
        {
          message_id: "m_done",
          handoff_version: 1,
          role: "assistant",
          agent_id: "ai-executor",
          slot: "stage-2:executor",
          sender_name: "执行 AI",
          sender_user_id: null,
          sender_role_title: "",
          text: "执行 AI已完成交付物正文。",
          time_label: "08:40",
        },
        {
          message_id: "m_qa_ans",
          role: "assistant",
          agent_id: "ai-executor",
          slot: "qa:answer",
          sender_name: "执行 AI",
          sender_user_id: null,
          sender_role_title: "",
          text: "主要还差通用桌面视觉坐标点击闭环。",
          time_label: "08:41",
        },
      ],
    });

    vi.spyOn(aiTeamApi, "overview").mockResolvedValue(baseOv);
    vi.spyOn(aiTeamApi, "taskDetail").mockResolvedValue({
      group: taskWithReport,
      group_messages: baseOv.group_messages,
      group_citations: [],
      stale_requirement_ids: [],
      deliverable_versions: [reportVer],
      team_experiences: [],
      human_requests: [],
    });

    let capturedOnEvent: ((evt: AiTeamTaskEvent) => void) | undefined;
    vi.spyOn(aiTeamApi, "subscribeTaskEvents").mockImplementation(
      (_gid, handlers) => {
        capturedOnEvent = handlers.onEvent;
        return () => {};
      },
    );
    const askSpy = vi
      .spyOn(aiTeamApi, "askTaskQuestion")
      .mockResolvedValue({ qa_running: true });
    const postSpy = vi
      .spyOn(aiTeamApi, "postTaskMessage")
      .mockResolvedValue({ async_running: true });
    const rejectSpy = vi
      .spyOn(aiTeamApi, "rejectDeliverable")
      .mockResolvedValue({
        group_id: "g_qa_report",
        async_running: true,
        pipeline_stage: "planning",
      });

    const view = renderWorkspace({
      activeNav: "tasks",
      urlGroupId: "g_qa_report",
    });

    // Right panel has NO "提修改意见" button; only left mode switch carries it
    await screen.findByText("只读答疑 · 未改报告");
    const reviseButtons = screen.getAllByRole("button", { name: /提修改意见/ });
    expect(reviseButtons).toHaveLength(1);
    expect(reviseButtons[0]).toHaveAttribute("aria-pressed", "false");

    // Left composer defaults to "向 AI 提问"
    const askModeBtn = screen.getByRole("button", { name: /向 AI 提问/ });
    expect(askModeBtn).toHaveAttribute("aria-pressed", "true");
    const input = screen.getByPlaceholderText(/围绕第 1 版报告向 AI 提问/);
    fireEvent.change(input, { target: { value: "远程桌面具体在哪个模块？" } });
    fireEvent.click(screen.getByRole("button", { name: /^提问$/ }));

    await waitFor(() =>
      expect(askSpy).toHaveBeenCalledWith("g_qa_report", {
        text: "远程桌面具体在哪个模块？",
        version: 1,
        attachment_name: null,
        attachment_content: null,
      }),
    );
    expect(postSpy).not.toHaveBeenCalled();

    // SSE qa_delta renders live answer, qa_finished clears streaming state
    act(() => {
      capturedOnEvent?.({
        type: "qa_delta",
        group_id: "g_qa_report",
        agent_id: "ai-executor",
        role_name: "执行 AI",
        delta: "在 bridge 模块实现。",
      });
    });
    expect(await screen.findByText(/在 bridge 模块实现/)).toBeInTheDocument();
    act(() => {
      capturedOnEvent?.({
        type: "qa_finished",
        group_id: "g_qa_report",
      });
    });

    // Clicking "按此修改报告" on a Q&A answer calls rejectDeliverable for v1
    fireEvent.click(
      await screen.findByRole("button", { name: /按此修改报告/ }),
    );
    await waitFor(() =>
      expect(rejectSpy).toHaveBeenCalledWith(
        "g_qa_report",
        1,
        expect.stringContaining("主要还差通用桌面视觉坐标点击闭环"),
      ),
    );

    // Switching left composer to "提修改意见" dispatches postTaskMessage
    fireEvent.click(reviseButtons[0]);
    expect(reviseButtons[0]).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(input, { target: { value: "请补充安全权限章节" } });
    fireEvent.click(screen.getByRole("button", { name: /提交意见并改稿/ }));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith("g_qa_report", {
        text: "请补充安全权限章节",
        attachment_name: null,
        attachment_content: null,
      }),
    );

    view.unmount();
  });
});
