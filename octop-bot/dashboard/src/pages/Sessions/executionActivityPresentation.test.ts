import { describe, expect, it } from "vitest";
import { presentActivity } from "./executionActivityPresentation";
import type { LocalSessionActivity } from "../../api/modules/localSessions";

const exec = (input: string): LocalSessionActivity => ({
  id: "call1",
  kind: "tool",
  title: "exec",
  category: "command",
  status: "completed",
  input,
});

describe("readable execution activity summaries", () => {
  it("extracts actual commands from historical raw exec orchestration code", () => {
    const activity = presentActivity(
      exec(
        'text(await tools.exec_command({cmd: "cd /repo && npm install html2canvas jspdf", yield_time_ms: 1000}));',
      ),
    );
    expect(activity.label.action).toBe("install");
    expect(activity.commandCount).toBe(1);
    expect(activity.input).toContain("tools.exec_command");
  });

  it("handles parallel shell calls, escaped patterns and quoted paths", () => {
    const source = `const r = await Promise.allSettled([
      tools.exec_command({cmd:'rg -n "html2canvas|jspdf" src'}),
      tools.exec_command({"cmd": "cat AGENTS.md SKILL.md"})
    ]); r.forEach(text);`;
    const activity = presentActivity(exec(source));
    expect(activity.commandCount).toBe(2);
    expect(activity.label).toEqual({
      action: "search",
      target: "html2canvas|jspdf",
      more: true,
    });
  });

  it("summarizes reads, file listing, scripts and tests from shell input", () => {
    expect(
      presentActivity(exec("sed -n '1,120p' \"/repo/my docs/SKILL.md\"")).label,
    ).toEqual({ action: "read", target: "SKILL.md", more: false });
    expect(presentActivity(exec("rg --files -g AGENTS.md")).label.action).toBe(
      "listFiles",
    );
    expect(
      presentActivity(exec("python3 - <<'PY'\nprint('npm install')\nPY")).label
        .action,
    ).toBe("runPython");
    expect(
      presentActivity(exec("JAVA_HOME=/java PATH=/bin npm test")).label.action,
    ).toBe("test");
    expect(presentActivity(exec("npm run build")).label.action).toBe("build");
    expect(presentActivity(exec("npm run config")).label).toMatchObject({
      action: "npmScript",
      target: "config",
    });
  });

  it("extracts edits and diff counts from apply_patch nested inside exec", () => {
    const patch =
      "*** Begin Patch\n*** Update File: a.ts\n-old\n+new\n*** Add File: b.ts\n+second\n*** End Patch";
    const activity = presentActivity(
      exec(`text(await tools.apply_patch(${JSON.stringify(patch)}));`),
    );
    expect(activity.label).toEqual({ action: "edit", target: "2" });
    expect(activity.files).toEqual(["a.ts", "b.ts"]);
    expect(activity.additions).toBe(2);
    expect(activity.deletions).toBe(1);
    expect(activity.category).toBe("file");
  });

  it("does not parse apparent tools inside strings or comments", () => {
    const source = `// tools.exec_command({cmd:"npm install"})\nconst example = 'tools.exec_command({cmd:"npm install"})';\ntext(example);`;
    expect(presentActivity(exec(source)).label.action).toBe("script");
    expect(
      presentActivity(
        exec("await tools.exec_command({cmd: `npm install ${packageName}`})"),
      ).label.action,
    ).toBe("script");
  });

  it("shows nested non-shell tools by their actual names", () => {
    const activity = presentActivity(
      exec(
        "const r = await tools.request_user_input_async({questions: []}); text(r);",
      ),
    );
    expect(activity.label.target).toBe("request_user_input_async");
    expect(activity.category).toBe("tool");
    expect(activity.commandCount).toBe(0);
  });

  it("handles structured native inputs and missing old log data", () => {
    expect(
      presentActivity(exec(JSON.stringify({ cmd: "uv pip install pytest" })))
        .label.action,
    ).toBe("install");
    expect(presentActivity(exec("")).label.action).toBe("missingCommand");
    expect(presentActivity(exec("cat a.ts; rg 'something' src")).label).toEqual(
      { action: "read", target: "a.ts", more: true },
    );
  });
});

it("uses provider tool names to distinguish reads from edits with path-only titles", () => {
  const base: LocalSessionActivity = {
    id: "native",
    kind: "tool",
    category: "file",
    title: "/repo/app.ts",
    input: JSON.stringify({ file_path: "/repo/app.ts" }),
  };
  expect(presentActivity({ ...base, tool_name: "Read" }).label).toEqual({
    action: "read",
    target: "app.ts",
  });
  const edit = presentActivity({ ...base, tool_name: "Write" });
  expect(edit.label).toEqual({ action: "edit", target: "1" });
  expect(edit.files).toEqual(["/repo/app.ts"]);
});

it("does not present a string prefix as a complete dynamic command or patch", () => {
  const command = presentActivity(
    exec('await tools.exec_command({cmd: "npm install " + packageName});'),
  );
  expect(command.displayInput).toBeUndefined();
  expect(command.label.action).toBe("script");
  const patch = presentActivity(
    exec(
      'await tools.apply_patch("*** Begin Patch\\n*** Update File: a.ts\\n+new" + tail);',
    ),
  );
  expect(patch.files).toEqual([]);
  expect(patch.additions).toBe(0);
});

it("does not interpret shell heredoc examples as orchestration calls", () => {
  const item = presentActivity({
    ...exec("python3 - <<'PY'\ntools.exec_command({cmd:\"npm install\"})\nPY"),
    tool_name: "exec_command",
  });
  expect(item.label.action).toBe("runPython");
});

it("classifies the command verb rather than an argument named install or test", () => {
  expect(presentActivity(exec("npm view install")).label.action).toBe("run");
  expect(presentActivity(exec("npm view test")).label.action).toBe("run");
  expect(presentActivity(exec("npm test -- install")).label.action).toBe(
    "test",
  );
  expect(presentActivity(exec("uv run tool.py install")).label.action).toBe(
    "run",
  );
  expect(presentActivity(exec("make check")).label.action).toBe("run");
});
