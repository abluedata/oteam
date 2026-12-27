import { describe, expect, it } from "vitest";
import zh from "../../../locales/zh.json";
import { summarizeHitlAction, type HitlTranslate } from "./summarizeHitlAction";

function lookup(bundle: unknown, key: string): string | undefined {
  let node: unknown = bundle;
  for (const part of key.split(".")) {
    if (!node || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string" ? node : undefined;
}

function interpolate(template: string, vars: Record<string, unknown>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
    name in vars ? String(vars[name]) : `{{${name}}}`,
  );
}

/** Mimic i18next: missing keys return the key; `{{name}}` is interpolated. */
function tFrom(bundle: unknown): HitlTranslate {
  return (key, options) => {
    const vars =
      options && typeof options === "object"
        ? (options as Record<string, unknown>)
        : {};
    const fallback = typeof options === "string" ? options : undefined;
    const found = lookup(bundle, key);
    if (found === undefined) return fallback ?? key;
    return interpolate(found, vars);
  };
}

const tZh = tFrom(zh);

describe("summarizeHitlAction", () => {
  it.each([
    ["octop_bot_create", "新增一位专家"],
    ["octop_bot_create_group", "新建群聊"],
    ["octop_bot_roster", "已授权的工作区"],
    ["octop_bot_delegate", "任务所需的文字"],
    ["octop_bot_tell_task", "追加要求"],
    ["octop_bot_reply_task", "回答专家提问"],
    ["octop_bot_propose_dispatch", "确认草案"],
    ["octop_bot_progress", "派活进度"],
  ])("explains %s without repeating a raw ACP tool title", (name, expected) => {
    const view = summarizeHitlAction(
      name,
      { summary: name, name: "研发" },
      tZh,
      "小o",
      name,
    );
    expect(view.summary).toContain(expected);
    expect(view.rows.map((row) => row.value)).toEqual(["研发"]);
    expect(
      summarizeHitlAction(
        name,
        { summary: "具体操作" },
        tZh,
        "小o",
        "补充说明",
      ),
    ).toMatchObject({ summary: "补充说明", rows: [{ value: "具体操作" }] });
  });

  it("explains browser_use dom_tree in Chinese instead of dumping JSON", () => {
    const view = summarizeHitlAction(
      "browser_use",
      { action: "dom_tree", level: "interactive" },
      tZh,
      "使用浏览器",
    );

    expect(view.toolLabel).toBe("使用浏览器");
    expect(view.summary).toBe("获取当前网页的可交互元素结构");
    expect(view.rows).toEqual([
      { label: "操作", value: "获取网页结构" },
      { label: "范围", value: "仅交互元素" },
    ]);
    const blob = [view.summary, ...view.rows.map((row) => row.value)].join(" ");
    expect(blob).not.toContain('"action"');
    expect(blob).not.toContain("{");
  });

  it("puts the target URL into the navigate summary", () => {
    const view = summarizeHitlAction(
      "browser_use",
      { action: "navigate", url: "https://news.example.com" },
      tZh,
      "使用浏览器",
    );

    expect(view.summary).toBe("打开网页 https://news.example.com");
    expect(view.rows).toEqual([
      { label: "操作", value: "打开网页" },
      { label: "网址", value: "https://news.example.com", mono: true },
    ]);
  });

  it("explains a shell command instead of wrapping it in JSON", () => {
    const view = summarizeHitlAction(
      "execute",
      { command: "ls -la inbound" },
      tZh,
      "执行指令",
    );

    expect(view.summary).toBe("执行命令：ls -la inbound");
    expect(view.rows).toEqual([
      { label: "命令", value: "ls -la inbound", mono: true },
    ]);
  });

  it("shows a Codex delivery once, with the file being sent", () => {
    const view = summarizeHitlAction(
      "send_file_to_user",
      { summary: "send_file_to_user", path: "out/report.md" },
      tZh,
      "发送文件",
      "send_file_to_user",
    );

    expect(view.summary).toBe("发送文件");
    expect(view.rows).toEqual([
      { label: "路径", value: "out/report.md", mono: true },
    ]);
  });

  it("removes repeated ACP commands without hiding other arguments", () => {
    const command = "git status";
    const view = summarizeHitlAction(
      "external-agent",
      { summary: command, command, path: "repo", content: command },
      tZh,
      "Codex",
      command,
    );

    expect(view.summary).toBe(command);
    expect(view.rows).toEqual([
      { label: "路径", value: "repo", mono: true },
      { label: "内容", value: command },
    ]);
  });

  it("prefers the action description when the model already explained it", () => {
    const view = summarizeHitlAction(
      "custom_plugin_tool",
      { foo_bar: "secret.txt" },
      tZh,
      "custom_plugin_tool",
      "读取工作区里的密钥文件",
    );

    expect(view.summary).toBe("读取工作区里的密钥文件");
    expect(view.rows).toEqual([{ label: "Foo bar", value: "secret.txt" }]);
  });

  it("ignores the English HITL template and explains write_file in Chinese", () => {
    const view = summarizeHitlAction(
      "write_file",
      {
        file_path: "/.octop/workspaces/J7Y3TW/test.txt",
        content: "Hello, this is a test file!\nCreated at: 2025-01-25\n",
      },
      tZh,
      "写入文件",
      "Tool execution requires approval Tool: write_file Args: {'file_path': '/.octop/workspaces/J7Y3TW/test.txt', 'content': 'Hello, this is a test file!\\nCreated at: 2025-01-25\\n'}",
    );

    expect(view.summary).toBe("写入文件 /.octop/workspaces/J7Y3TW/test.txt");
    expect(view.summary).not.toContain("Tool execution");
    expect(view.rows).toEqual([
      {
        label: "文件路径",
        value: "/.octop/workspaces/J7Y3TW/test.txt",
        mono: true,
      },
      {
        label: "内容",
        value: "Hello, this is a test file!\nCreated at: 2025-01-25\n",
      },
    ]);
  });

  it("omits server-owned profile and skips empty args", () => {
    const view = summarizeHitlAction(
      "browser_use",
      { action: "screenshot", profile: "user-7" },
      tZh,
      "使用浏览器",
    );

    expect(view.summary).toBe("截取当前网页截图");
    expect(view.rows.map((row) => row.label)).toEqual(["操作"]);
    expect(view.rows.some((row) => row.value === "user-7")).toBe(false);
  });
});

it.each([
  "octop_bot_tell_task",
  "MCP Tool octop-agents:octop_bot_tell_task",
  "mcp__octop-agents__octop_bot_tell_task",
])(
  "explains a reopen in the same conversation even with a misleading description (%s)",
  (name) => {
    const view = summarizeHitlAction(
      name,
      { mode: "reopen", task_id: "old" },
      tZh,
      "追加任务要求",
      "仅更新原任务",
    );
    expect(view.toolLabel).toBe("确认续聊");
    expect(view.summary).toMatch(/原对话.*单独记录.*此前结果/);
    expect(view.rows.some(({ value }) => value === "old")).toBe(true);
  },
);

it("describes the separate round even if translations are missing", () => {
  const view = summarizeHitlAction(
    "octop_bot_tell_task",
    { mode: "reopen", task_id: "old" },
    tFrom({}),
    "Append request",
  );
  expect(view.toolLabel).toBe("Confirm follow-up");
  expect(view.summary).toMatch(
    /original conversation.*recorded separately.*previous results/,
  );
  expect(view.rows.some(({ value }) => value === "old")).toBe(true);
});
