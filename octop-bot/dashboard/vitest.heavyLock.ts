import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const HEAVY_TEST_FILE_THRESHOLD = 100;
const WHOLE_SUITE_TARGETS = new Set([".", "./", "src", "./src", "src/"]);
const FLAGS_WITH_VALUE = new Set([
  "-c",
  "--config",
  "-r",
  "--root",
  "--dir",
  "--project",
  "--pool",
  "--maxWorkers",
  "--max-workers",
  "--minWorkers",
  "--min-workers",
  "--testTimeout",
  "--hookTimeout",
  "--reporter",
  "-t",
  "--testNamePattern",
  "--environment",
  "--shard",
  "--bail",
]);

function parseVitestCli(argv: string[]): {
  hasRun: boolean;
  isSerial: boolean;
  isNarrowedFlag: boolean;
  isRelated: boolean;
  filters: string[];
} {
  const args = argv.slice(2);
  let isRelated = false;
  let hasRun = false;
  let isSerial = process.env.VITEST_MAX_THREADS?.trim() === "1";
  let isNarrowedFlag = false;
  const filters: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (!arg) continue;
    if (arg === "run" || arg === "--run") {
      hasRun = true;
      continue;
    }
    if (arg === "related") {
      isRelated = true;
      continue;
    }
    if (arg === "watch" || arg === "--watch" || arg === "-w") {
      continue;
    }
    if (arg === "bench" || arg === "typecheck" || arg === "list") {
      continue;
    }
    if (
      arg === "--no-file-parallelism" ||
      arg === "--fileParallelism=false" ||
      arg === "--maxWorkers=1" ||
      arg === "--max-workers=1"
    ) {
      isSerial = true;
      continue;
    }
    if (
      arg.startsWith("--changed") ||
      arg.startsWith("--testNamePattern=") ||
      arg.startsWith("-t=")
    ) {
      isNarrowedFlag = true;
      continue;
    }
    if (FLAGS_WITH_VALUE.has(arg)) {
      const nextVal = (args[i + 1] ?? "").trim();
      if ((arg === "--maxWorkers" || arg === "--max-workers") && nextVal === "1") {
        isSerial = true;
      }
      if (arg === "-t" || arg === "--testNamePattern") {
        isNarrowedFlag = true;
      }
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      continue;
    }
    if (arg.includes("vitest")) {
      continue;
    }
    filters.push(arg);
  }
  return { hasRun, isSerial, isNarrowedFlag, isRelated, filters };
}

function shouldAcquireHeavyVitestLock(): boolean {
  if (
    process.platform === "win32" ||
    process.env.OCTOP_NO_TEST_LOCK === "1" ||
    Boolean(process.env.CI)
  ) {
    return false;
  }
  if (process.env.OCTOP_FORCE_HEAVY_LOCK === "1") {
    return true;
  }
  const { hasRun, isSerial, isNarrowedFlag, isRelated, filters } = parseVitestCli(
    process.argv,
  );
  // Interactive watch mode or serial (--maxWorkers=1) runs never acquire the heavy lock.
  if (!hasRun || isSerial || isNarrowedFlag) {
    return false;
  }
  if (isRelated && filters.length <= HEAVY_TEST_FILE_THRESHOLD) {
    return false;
  }
  const targetsWholeSuite = filters.some((item) =>
    WHOLE_SUITE_TARGETS.has(item.replace(/\\/g, "/")),
  );
  if (
    !targetsWholeSuite &&
    filters.length >= 1 &&
    filters.length <= HEAVY_TEST_FILE_THRESHOLD
  ) {
    return false;
  }
  return true;
}

export default async function setup(): Promise<() => Promise<void>> {
  if (!shouldAcquireHeavyVitestLock()) {
    return async () => {};
  }
  const scriptPath = path.resolve(__dirname, "../tests/support/machine_test_lock.py");
  if (!fs.existsSync(scriptPath)) {
    return async () => {};
  }

  const holder: ChildProcess = spawn(
    "python3",
    [scriptPath, "--hold-stdin", "vitest"],
    {
      stdio: ["pipe", "pipe", "inherit"],
      env: process.env,
    },
  );

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    holder.stdout?.on("data", (chunk: Buffer) => {
      if (chunk.toString("utf8").includes("LOCKED")) {
        finish();
      }
    });
    holder.on("error", finish);
    holder.on("exit", finish);
  });

  return async () => {
    if (holder.exitCode !== null || holder.killed) {
      return;
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        holder.kill("SIGKILL");
        resolve();
      }, 1500);
      holder.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        holder.stdin?.end();
      } catch {
        holder.kill("SIGTERM");
      }
    });
  };
}
