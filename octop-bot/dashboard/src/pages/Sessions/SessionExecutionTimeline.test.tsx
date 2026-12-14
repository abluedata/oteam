import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SessionExecutionTimeline } from "./SessionExecutionTimeline";
import {
  historyBeforeLiveTurn,
  historyContainsActivities,
  appendActivityText,
  groupSessionMessages,
  upsertActivity,
} from "./sessionActivities";
import type {
  LocalSessionActivity,
  LocalSessionMessage,
} from "../../api/modules/localSessions";

vi.mock("react-i18next", async () => {
  const { createInstance } = await import("i18next");
  const { default: zh } = await import("../../locales/zh.json");
  const i18n = createInstance();
  await i18n.init({
    lng: "zh",
    resources: { zh: { translation: zh } },
    initImmediate: false,
  });
  return { useTranslation: () => ({ t: i18n.t.bind(i18n) }) };
});

vi.mock("../../components/Markdown/LazyMarkdown", () => ({
  default: ({ content }: { content: string }) => <p>{content}</p>,
}));

const command: LocalSessionActivity = {
  id: "command1",
  kind: "tool",
  title: "npm test",
  category: "command",
  status: "failed",
  input: "npm test",
  output: "FAIL: assertion",
  additions: 2,
  deletions: 1,
  files: ["app.ts"],
};

describe("session execution timeline", () => {
  it("keeps text around consecutive expandable tools and exposes results", () => {
    const { container } = render(
      <SessionExecutionTimeline
        activities={[
          { id: "before", kind: "text", text: "先检查" },
          { ...command, status: "completed" },
          {
            id: "read",
            kind: "tool",
            title: "Read app.ts",
            category: "file",
            status: "completed",
            output: "source",
          },
          { id: "after", kind: "text", text: "再修复" },
        ]}
      />,
    );
    const groups = container.querySelectorAll("details");
    expect(groups).toHaveLength(3);
    const outer = groups[0];
    expect(outer.open).toBe(false);
    fireEvent.click(outer.querySelector("summary")!);
    expect(outer.open).toBe(true);
    fireEvent.click(groups[1].querySelector("summary")!);
    expect(groups[1].open).toBe(true);
    expect(screen.getByText("FAIL: assertion")).toBeInTheDocument();
    expect(screen.getByText("app.ts")).toBeInTheDocument();
    expect(screen.getAllByText("+2")).toHaveLength(3);
    expect(container.textContent!.indexOf("先检查")).toBeLessThan(
      container.textContent!.indexOf("npm test"),
    );
    expect(container.textContent!.indexOf("npm test")).toBeLessThan(
      container.textContent!.indexOf("再修复"),
    );
  });

  it("updates a tool result in place without merging text across the tool", () => {
    let activities = appendActivityText([], "text", "hello");
    activities = appendActivityText(activities, "text", " world");
    activities = upsertActivity(activities, {
      ...command,
      status: "running",
      output: "",
    });
    activities = appendActivityText(activities, "text", "done");
    activities = upsertActivity(activities, command);
    expect(activities.map((a) => a.kind)).toEqual(["text", "tool", "text"]);
    expect(activities[0].text).toBe("hello world");
    expect(activities[1].status).toBe("failed");
  });

  it("groups assistant records within a turn and retains individual message anchors", () => {
    const base: LocalSessionMessage = {
      message_id: "a",
      role: "assistant",
      content: "check",
      model: "model",
      thinking: "",
      tool_summary: "",
      created_at: null,
      activities: [{ id: "t", kind: "text", text: "check" }],
    };
    const grouped = groupSessionMessages([
      base,
      { ...base, message_id: "b", content: "done", activities: [command] },
      { ...base, message_id: "user", role: "user" },
      { ...base, message_id: "c" },
    ]);
    expect(grouped).toHaveLength(3);
    expect(grouped[0].messageIds).toEqual(["a", "b"]);
    expect(grouped[0].activities).toHaveLength(2);
    expect(base.activities).toHaveLength(1);
  });
});

it("only replaces native history after the current live user message", () => {
  const base: LocalSessionMessage = {
    message_id: "u",
    role: "user",
    content: "fix",
    model: "",
    thinking: "",
    tool_summary: "",
    created_at: 100,
  };
  const history = [
    base,
    { ...base, role: "assistant" as const, content: "partial" },
  ];
  expect(historyBeforeLiveTurn(history, 100, "fix")).toHaveLength(1);
  expect(historyBeforeLiveTurn(history, 101, "fix")).toHaveLength(2);
  expect(historyBeforeLiveTurn(history, 100, "another task")).toHaveLength(2);
});

it("renders actual operations instead of exec in history and live tool rows", () => {
  const wrap = (id: string, input: string): LocalSessionActivity => ({
    id,
    kind: "tool",
    title: "exec",
    category: "command",
    status: "completed",
    input,
  });
  const { container } = render(
    <SessionExecutionTimeline
      activities={[
        wrap(
          "install",
          'text(await tools.exec_command({cmd:"npm install jspdf"}));',
        ),
        wrap("read", 'text(await tools.exec_command({cmd:"cat SKILL.md"}));'),
        wrap(
          "edit",
          `text(await tools.apply_patch(${JSON.stringify(
            "*** Begin Patch\n*** Update File: app.ts\n-old\n+new\n*** End Patch",
          )}));`,
        ),
      ]}
    />,
  );
  const rows = [
    ...container.querySelectorAll('[data-testid="execution-step-summary"]'),
  ].map((node) => node.textContent);
  expect(rows[0]).toContain("安装依赖");
  expect(screen.getByText("npm install jspdf")).toBeInTheDocument();
  expect(
    screen.getByText(
      'text(await tools.exec_command({cmd:"npm install jspdf"}));',
    ),
  ).toBeInTheDocument();
  expect(rows[1]).toContain("读取 SKILL.md");
  expect(rows[2]).toContain("编辑 1 个文件");
  expect(rows[2]).toContain("+1");
  expect(rows.every((label) => !label?.includes("exec"))).toBe(true);
});

it("does not claim failed or running patches changed files or leave an empty header", () => {
  const { container } = render(
    <SessionExecutionTimeline
      activities={[
        {
          id: "p",
          kind: "tool",
          title: "apply_patch",
          category: "file",
          status: "failed",
          files: ["app.ts"],
          input:
            "*** Begin Patch\n*** Update File: app.ts\n+new\n*** End Patch",
        },
      ]}
    />,
  );
  const header = container.querySelector("details > summary")!;
  expect(header.textContent?.trim()).toBe("用了 1 次工具");
  expect(
    container.querySelector("[data-testid='session-execution-timeline']")
      ?.textContent,
  ).not.toContain("改了 1 个文件");
});

it("counts increment and decrement source lines in apply_patch diffs", () => {
  const { container } = render(
    <SessionExecutionTimeline
      activities={[
        {
          id: "patch-count",
          kind: "tool",
          title: "apply_patch",
          category: "file",
          status: "completed",
          input:
            "*** Begin Patch\n*** Update File: a.ts\n---counter;\n+++counter;\n*** End Patch",
        },
      ]}
    />,
  );
  expect(
    container.querySelector('[data-testid="execution-step-summary"]')
      ?.textContent,
  ).toContain("+1−1");
});

it("does not duplicate assistant suffixes for image-only live turns", () => {
  const user: LocalSessionMessage = {
    message_id: "image-user",
    role: "user",
    content: "![image](data:image/png;base64,AA==)",
    created_at: 100,
    thinking: "",
    tool_summary: "",
    model: "",
  };
  const replies = [
    user,
    {
      ...user,
      message_id: "reply",
      role: "assistant" as const,
      content: "partial",
    },
  ];
  expect(historyBeforeLiveTurn(replies, 100, "")).toHaveLength(1);
  expect(
    historyBeforeLiveTurn(
      replies.map((m) => (m === user ? { ...m, content: "previous task" } : m)),
      100,
      "",
    ),
  ).toHaveLength(2);
});

it("matches completed visible text after provider-internal tags are stripped", () => {
  const saved: LocalSessionMessage = {
    message_id: "answer",
    role: "assistant",
    content: "Answer",
    created_at: 100,
    thinking: "",
    tool_summary: "",
    model: "",
  };
  expect(
    historyContainsActivities(
      [saved],
      [{ id: "text", kind: "text", text: "<think>hidden</think>Answer" }],
    ),
  ).toBe(true);
});
