import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { PHONE_PREVIEW_NAME } from "../../shared/product";

export function phonePreview(packaged: boolean, name: string, platform: NodeJS.Platform): boolean {
  return packaged && platform === "darwin" && name === PHONE_PREVIEW_NAME;
}

const exec = promisify(execFile);

async function databaseBusy(path: string): Promise<boolean> {
  try {
    const { stdout } = await exec("/usr/sbin/lsof", ["-nP", "-t", "--", path], { timeout: 5000 });
    return stdout.trim().length > 0;
  } catch (err) {
    const failure = err as { code?: number; stdout?: string; stderr?: string };
    // lsof returns 1 with no output for an existing file that is not open.
    if (failure.code === 1 && !failure.stdout?.trim() && !failure.stderr?.trim()) return false;
    throw err;
  }
}

/** The preview keeps its own Electron profile, but uses this Mac's daily SQLite store. */
export async function profileIssue(
  home: string,
  busy = databaseBusy,
): Promise<"in-use" | "unknown" | null> {
  const database = join(home, "octop.db");
  if (!existsSync(database)) return null;
  try {
    return (await busy(database)) ? "in-use" : null;
  } catch {
    return "unknown";
  }
}
