import { execFile } from "node:child_process";
import { lstat } from "node:fs/promises";
import { win32 } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type { IpcMainInvokeEvent } from "electron";

type LocalFiles = {
  showItemInFolder: (path: string) => void;
  copy: (path: string) => Promise<void>;
};

/** Only direct local paths. Never resolve a URL, a network share, or a device path. */
export function localPath(value: unknown, platform: NodeJS.Platform): string | null {
  if (typeof value !== "string" || /[\x00-\x1f\x7f]/.test(value)) return null;
  if (platform === "win32") {
    if (!/^[a-z]:[/\\]/i.test(value) || value.slice(2).includes(":")) return null;
    const parts = value.slice(3).split(/[/\\]/);
    if (parts.some((part) => /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)))
      return null;
    return win32.normalize(value);
  }
  if (!value.startsWith("/") || value.startsWith("//") || value.split("/").includes("..")) return null;
  return value;
}

export function trustedFileRequest(event: IpcMainInvokeEvent, origin: string | null): boolean {
  const frame = event.senderFrame;
  if (!origin || !frame || frame !== event.sender.mainFrame) return false;
  return frame.url === origin || frame.url.startsWith(origin + "/") || frame.url.startsWith(origin + "?");
}

export async function performFileAction(
  action: unknown,
  value: unknown,
  services: LocalFiles,
): Promise<boolean> {
  if (action !== "reveal" && action !== "copy") return false;
  const path = localPath(value, process.platform);
  if (!path) return false;
  try {
    const entry = await lstat(path);
    if (!entry.isFile() && !entry.isDirectory() && !entry.isSymbolicLink()) return false;
    if (action === "reveal") services.showItemInFolder(path);
    else await services.copy(path);
    return true;
  } catch {
    return false;
  }
}

export async function copyLocalFile(path: string): Promise<void> {
  if (process.platform === "win32") {
    // Windows Explorer requires a native file-drop list. Keep the path out of
    // the program text, including when it contains quotes or metacharacters.
    const powershell = win32.join(
      process.env.SystemRoot || "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    const program = [
      "$ErrorActionPreference = 'Stop'",
      "Add-Type -AssemblyName System.Windows.Forms",
      "$files = New-Object System.Collections.Specialized.StringCollection",
      "[void]$files.Add($env:OTEAM_CLIPBOARD_FILE)",
      "[System.Windows.Forms.Clipboard]::SetFileDropList($files)",
    ].join("; ");
    await promisify(execFile)(powershell, ["-NoProfile", "-NonInteractive", "-STA", "-Command", program], {
      env: { ...process.env, OTEAM_CLIPBOARD_FILE: path },
      windowsHide: true,
      timeout: 10000,
    });
    return;
  }
  const { clipboard, ClipboardItem } = await import("electron");
  const format = process.platform === "darwin" ? "public.file-url" : "text/uri-list";
  const uri = pathToFileURL(path).href;
  await clipboard.write([
    new ClipboardItem({
      [`electron application/osclipboard;format="${format}"`]: new Blob([uri]),
    }),
  ]);
}
