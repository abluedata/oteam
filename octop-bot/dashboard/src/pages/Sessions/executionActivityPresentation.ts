import type { LocalSessionActivity } from "../../api/modules/localSessions";

type Label = { action: string; target?: string; more?: boolean };
export type PresentedActivity = LocalSessionActivity & {
  label: Label;
  commandCount: number;
  displayInput?: string;
};

// Read literal strings only. Transcripts are data; never evaluate their JavaScript.
function literal(
  source: string,
  start: number,
): { value: string; end: number } | null {
  const quote = source[start];
  if (!['"', "'", "`"].includes(quote)) return null;
  let value = "";
  for (let i = start + 1; i < source.length; i++) {
    const ch = source[i];
    if (ch === quote) return { value, end: i + 1 };
    if (quote === "`" && ch === "$" && source[i + 1] === "{") return null;
    if (ch !== "\\") {
      value += ch;
      continue;
    }
    const next = source[++i];
    if (next === undefined) return null;
    const escaped: Record<string, string> = {
      n: "\n",
      r: "\r",
      t: "\t",
      b: "\b",
      f: "\f",
      v: "\v",
      "0": "\0",
    };
    if (
      (next === "u" || next === "x") &&
      new RegExp(`^[0-9a-f]{${next === "u" ? 4 : 2}}$`, "i").test(
        source.slice(i + 1, i + (next === "u" ? 5 : 3)),
      )
    ) {
      const size = next === "u" ? 4 : 2;
      value += String.fromCharCode(
        parseInt(source.slice(i + 1, i + 1 + size), 16),
      );
      i += size;
    } else if (next !== "\n") value += escaped[next] ?? next;
  }
  return null;
}

function completeLiteral(source: string, start: number) {
  const value = literal(source, start);
  if (!value) return null;
  let end = value.end;
  while (end < source.length) {
    if (/\s/.test(source[end])) {
      end++;
      continue;
    }
    if (source.startsWith("//", end) || source.startsWith("/*", end)) {
      end = skip(source, end);
      continue;
    }
    break;
  }
  return end === source.length || /[,}\])]/.test(source[end]) ? value : null;
}

function skip(source: string, index: number): number {
  if (['"', "'", "`"].includes(source[index])) {
    const parsed = literal(source, index);
    if (parsed) return parsed.end;
    // Dynamic or incomplete strings must not expose apparent calls inside them.
    return source.length;
  }
  if (source.startsWith("//", index)) {
    const end = source.indexOf("\n", index);
    return end < 0 ? source.length : end;
  }
  if (source.startsWith("/*", index)) {
    const end = source.indexOf("*/", index + 2);
    return end < 0 ? source.length : end + 2;
  }
  return index;
}

function property(source: string, names: string[]): string | undefined {
  for (let i = 0; i < source.length; ) {
    const quoted = ['"', "'", "`"].includes(source[i])
      ? literal(source, i)
      : null;
    const identifier = /^[a-zA-Z_$][\w$]*/.exec(source.slice(i, i + 100));
    const name = quoted?.value ?? identifier?.[0];
    const end = quoted?.end ?? (identifier ? i + identifier[0].length : i);
    if (name && names.includes(name)) {
      const colon = /^\s*:\s*/.exec(source.slice(end));
      if (colon) {
        const value = completeLiteral(source, end + colon[0].length);
        if (value) return value.value;
      }
    }
    const skipped = skip(source, i);
    i = Math.max(i + 1, end, skipped);
  }
  return undefined;
}

function wrappedCalls(source: string): { name: string; body: string }[] {
  const calls: { name: string; body: string }[] = [];
  for (let i = 0; i < source.length; ) {
    const skipped = skip(source, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    const call = /^tools\.([\w$]+)\s*\(/.exec(source.slice(i, i + 160));
    if (!call) {
      i++;
      continue;
    }
    const start = i + call[0].length;
    let end = start;
    let depth = 1;
    while (end < source.length && depth > 0) {
      const next = skip(source, end);
      if (next !== end) {
        end = next;
        continue;
      }
      if (source[end] === "(") depth++;
      if (source[end] === ")") depth--;
      end++;
    }
    if (depth === 0)
      calls.push({ name: call[1], body: source.slice(start, end - 1) });
    i = Math.max(i + 1, end);
  }
  return calls;
}

function basename(path: string): string {
  return path.replace(/\\/g, "/").split("/").filter(Boolean).at(-1) || path;
}

function shellWords(source: string): string[] {
  return (source.match(/(?:[^\s"']+|"(?:\\.|[^"\\])*"|'[^']*')+/g) || []).map(
    (word) => word.replace(/^(["'])(.*)\1$/s, "$2"),
  );
}

function firstShellCommand(source: string): { text: string; more: boolean } {
  let quote = "";
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === "\\" && quote !== "'") {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === ";" || ch === "&" || ch === "|" || ch === "\n")
      return {
        text: source.slice(0, i),
        more: Boolean(source.slice(i + 1).trim()),
      };
  }
  return { text: source, more: false };
}

function commandLabel(command: string): Label {
  // Prefer the operation after a workspace change or environment setup.
  const source = command
    .trim()
    .replace(/^cd\s+(?:"[^"]*"|'[^']*'|[^;&\n]+)\s*(?:&&|;)\s*/, "");
  const words = shellWords(firstShellCommand(source).text);
  const first = words.findIndex(
    (word) => !/^[A-Za-z_][\w]*=/.test(word) && word !== "env",
  );
  const executable = basename(words[first] || "");
  const args = words.slice(first + 1);
  if (/^(?:python\d*(?:\.\d+)?|pythonw)(?:\.exe)?$/.test(executable))
    return { action: "runPython" };
  if ((executable === "node" || executable === "nodejs") && args.includes("-e"))
    return { action: "runNode" };
  const packageManager = /^(npm|pnpm|yarn|bun)$/.test(executable);
  const task = args[0] === "run" ? args[1] : args[0];
  if (packageManager && /^(install|add|ci)$/.test(args[0] || ""))
    return { action: "install" };
  if (
    /^(pip\d*|poetry|brew|apt|apt-get|conda)$/.test(executable) &&
    /^(install|sync|add)$/.test(args[0] || "")
  )
    return { action: "install" };
  if (
    executable === "uv" &&
    (/^(sync|add)$/.test(args[0] || "") ||
      (args[0] === "pip" && args[1] === "install"))
  )
    return { action: "install" };
  const goals = packageManager
    ? [task]
    : /^(make|mvn|mvnw|gradle|gradlew)$/.test(executable)
    ? args
    : args.slice(0, 1);
  const taskRunner =
    packageManager ||
    /^(make|mvn|mvnw|gradle|gradlew|cargo|go)$/.test(executable);
  if (
    (taskRunner && goals.some((goal) => /^test(?::\S*)?$/.test(goal || ""))) ||
    /^(pytest|vitest|jest)$/.test(executable) ||
    (executable === "uv" && args[0] === "run" && args[1] === "pytest")
  )
    return { action: "test" };
  if (
    taskRunner &&
    goals.some((goal) => /^(build(?::\S*)?|package|assemble)$/.test(goal || ""))
  )
    return { action: "build" };
  if (
    /^(ls|find|tree)$/.test(executable) ||
    (executable === "rg" && args.includes("--files"))
  )
    return { action: "listFiles" };
  if (/^(rg|grep|egrep|fgrep)$/.test(executable)) {
    const optionArgs = new Set([
      "-g",
      "--glob",
      "-t",
      "--type",
      "-A",
      "-B",
      "-C",
      "-m",
      "--max-count",
      "--include",
      "--exclude",
    ]);
    const queries: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (optionArgs.has(args[i])) {
        i++;
        continue;
      }
      if (args[i] === "-e" || args[i] === "--regexp") {
        if (args[i + 1]) queries.push(args[++i]);
        continue;
      }
      if (!args[i].startsWith("-") && !queries.length) queries.push(args[i]);
    }
    return { action: "search", target: queries.join(" | ").slice(0, 140) };
  }
  if (/^(cat|head|tail|sed|less)$/.test(executable)) {
    const files = args.filter(
      (arg, i) =>
        !arg.startsWith("-") &&
        !/^\d+$/.test(arg) &&
        !(executable === "sed" && i <= (args[0]?.startsWith("-") ? 1 : 0)) &&
        !/^(?:[;&|]|&&|\|\|)$/.test(arg),
    );
    return {
      action: "read",
      target: files.slice(0, 2).map(basename).join("、"),
      more: files.length > 2,
    };
  }
  if (executable === "git" && args[0] === "diff") return { action: "diff" };
  if (executable === "git" && args[0] === "status")
    return { action: "gitStatus" };
  if (/^(npm|pnpm|yarn|bun)$/.test(executable) && args[0] === "run")
    return { action: "npmScript", target: args[1] };
  return { action: "run", target: source.split("\n")[0].slice(0, 160) };
}

export function presentActivity(item: LocalSessionActivity): PresentedActivity {
  if (item.kind !== "tool")
    return { ...item, label: { action: "" }, commandCount: 0 };
  let input = item.input || "";
  let record: Record<string, unknown> = {};
  try {
    const decoded: unknown = JSON.parse(input);
    if (decoded && typeof decoded === "object" && !Array.isArray(decoded))
      record = decoded as Record<string, unknown>;
  } catch {
    /* Plain shell commands and orchestration code are expected. */
  }
  if (typeof record.code === "string") input = record.code;
  const nativeShell =
    /(?:^|[._])(?:exec_command|command_execution|shell|bash|execute)$/i.test(
      item.tool_name || "",
    );
  const calls =
    nativeShell ||
    typeof record.cmd === "string" ||
    typeof record.command === "string"
      ? []
      : wrappedCalls(input);
  const commands = calls
    .filter((call) => /^(exec_command|shell|bash)$/.test(call.name))
    .flatMap((call) => {
      const cmd = property(call.body, ["cmd", "command"]);
      return cmd ? [cmd] : [];
    });
  const patchCalls = calls.filter((call) => /apply_patch$/.test(call.name));
  const patches = patchCalls.flatMap((call) => {
    const start = call.body.search(/\S/);
    const value = completeLiteral(call.body, start);
    return value ? [value.value] : [];
  });
  if (input.trimStart().startsWith("***")) patches.push(input);
  const patchFiles = patches.flatMap((patch) =>
    [...patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)].map(
      (m) => m[1],
    ),
  );
  const files = [...new Set([...(item.files || []), ...patchFiles])];
  const patchLines = patches.join("\n").split("\n");
  const additions =
    item.additions || patchLines.filter((line) => line.startsWith("+")).length;
  const deletions =
    item.deletions || patchLines.filter((line) => line.startsWith("-")).length;
  const result: PresentedActivity = {
    ...item,
    files,
    additions,
    deletions,
    commandCount: 0,
    label: { action: "execute", target: item.title || "tool" },
  };
  if (
    patches.length ||
    (item.category === "file" &&
      files.length &&
      (additions > 0 ||
        deletions > 0 ||
        /file_change|apply_patch|edit|write/i.test(
          item.tool_name || item.title || "",
        )))
  ) {
    result.category = "file";
    result.commandCount = commands.length;
    if (patches.length)
      result.displayInput = [...commands, ...patches].join("\n\n");
    result.label = { action: "edit", target: String(files.length || 1) };
    return result;
  }
  const name = (item.tool_name || item.title || "").toLowerCase();
  const direct =
    typeof record.cmd === "string"
      ? record.cmd
      : typeof record.command === "string"
      ? record.command
      : undefined;
  const generic = /^(?:[\w.]+\.)?(?:exec|exec_command|shell|bash|write_stdin)$/;
  const shellInput = input || (!generic.test(name) ? item.title || "" : "");
  const looksLikeScript = /^(?:(?:const|let|var|await)\s|text\s*\(|\/\/)/.test(
    shellInput.trim(),
  );
  const command =
    commands[0] ||
    direct ||
    (item.category === "command" &&
    !calls.length &&
    !looksLikeScript &&
    !generic.test(shellInput.trim())
      ? shellInput
      : "");
  if (command) {
    result.category = "command";
    result.commandCount = commands.length || 1;
    result.displayInput = commands.length ? commands.join("\n\n") : command;
    result.label = commandLabel(command);
    if (
      commands.length > 1 ||
      (!["runPython", "runNode"].includes(result.label.action) &&
        firstShellCommand(command).more)
    )
      result.label.more = true;
    return result;
  }
  const file =
    typeof record.file_path === "string"
      ? record.file_path
      : typeof record.path === "string"
      ? record.path
      : undefined;
  if (/read|cat|读取/.test(name))
    result.label = {
      action: "read",
      target: file ? basename(file) : item.title?.replace(/^read\s+/i, ""),
    };
  else if (/edit|write|编辑/.test(name)) {
    if (file) result.files = [...new Set([...files, file])];
    result.label = result.files?.length
      ? { action: "edit", target: String(result.files.length) }
      : { action: "editUnknown" };
  } else if (item.category === "web")
    result.label = {
      action: "web",
      target: String(
        record.query ||
          record.url ||
          property(input, ["q", "url", "query"]) ||
          item.title ||
          "",
      ),
    };
  else if (calls.some((call) => /web.*run|search|browse/.test(call.name))) {
    const webCall = calls.find((call) =>
      /web.*run|search|browse/.test(call.name),
    )!;
    result.category = "web";
    result.label = {
      action: "web",
      target:
        property(webCall.body, ["q", "query", "url", "ref_id"]) || webCall.name,
      more: calls.length > 1,
    };
  } else if (calls.length) {
    const nonShell = calls.filter(
      (call) => !/^(exec_command|shell|bash)$/.test(call.name),
    );
    result.category = nonShell.length ? "tool" : "command";
    result.commandCount = nonShell.length ? 0 : calls.length;
    result.label = nonShell.length
      ? {
          action: "execute",
          target: nonShell.map((call) => call.name).join("、"),
        }
      : { action: "script" };
  } else if (
    /^(?:[\w.]+\.)?(?:exec|exec_command|shell|bash|write_stdin)$/.test(name)
  ) {
    result.label = { action: input.trim() ? "script" : "missingCommand" };
    result.commandCount = 1;
  }
  if (result.label.action === "execute" && item.category === "file" && file)
    result.label = { action: "file", target: basename(file) };
  return result;
}
