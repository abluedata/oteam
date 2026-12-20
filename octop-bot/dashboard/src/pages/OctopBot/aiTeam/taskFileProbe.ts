export const MAX_PROBED_TEXT_BYTES = 5 * 1024 * 1024;

const KNOWN_BINARY_EXT = new Set([
  "7z",
  "apk",
  "bin",
  "bz2",
  "class",
  "db",
  "dll",
  "dmg",
  "dylib",
  "ear",
  "eot",
  "exe",
  "feather",
  "gz",
  "ipa",
  "iso",
  "jar",
  "npy",
  "npz",
  "onnx",
  "otf",
  "parquet",
  "pkg",
  "pt",
  "pth",
  "pyc",
  "pyd",
  "pyo",
  "rar",
  "so",
  "sqlite",
  "sqlite3",
  "tar",
  "tgz",
  "ttf",
  "war",
  "wasm",
  "woff",
  "woff2",
  "xz",
  "zip",
]);

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function fileBasename(filePath: string): string {
  const parts = filePath.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] || filePath;
}

export function hasKnownBinaryExt(filePath: string): boolean {
  const base = fileBasename(filePath).toLowerCase();
  const dot = base.lastIndexOf(".");
  if (dot < 0 || dot === base.length - 1) return false;
  return KNOWN_BINARY_EXT.has(base.slice(dot + 1));
}

export function isDirectoryPathHint(raw: string): boolean {
  const trimmed = raw.trim();
  return trimmed === "." || trimmed === "/" || /[\\/]$/.test(trimmed);
}

export function buildDirStack(dirPath: string): string[] {
  const clean = dirPath.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!clean || clean === ".") return ["."];
  if (
    clean.startsWith("/") ||
    /^file:/i.test(clean) ||
    /^[A-Za-z]:/.test(clean)
  ) {
    return [".", clean];
  }
  const parts = clean.split("/").filter(Boolean);
  const stack = ["."];
  let acc = "";
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part;
    stack.push(acc);
  }
  return stack;
}

export interface WorkspaceCrumb {
  label: string;
  dirPath: string | null;
}

export function buildWorkspaceBreadcrumbs(
  targetPath: string | null,
  isDir: boolean,
): WorkspaceCrumb[] {
  const rootCrumb: WorkspaceCrumb = { label: "工作区", dirPath: "." };
  const clean = (targetPath ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+$/, "");
  if (!clean || clean === ".") {
    return [{ label: "工作区", dirPath: null }];
  }
  if (
    clean.startsWith("/") ||
    /^file:/i.test(clean) ||
    /^[A-Za-z]:/.test(clean)
  ) {
    return [rootCrumb, { label: fileBasename(clean), dirPath: null }];
  }
  const parts = clean.split("/").filter(Boolean);
  const crumbs: WorkspaceCrumb[] = [rootCrumb];
  let acc = "";
  parts.forEach((part, idx) => {
    acc = acc ? `${acc}/${part}` : part;
    const isLast = idx === parts.length - 1;
    crumbs.push({
      label: part,
      dirPath: isLast ? null : acc,
    });
  });
  if (isDir && crumbs.length > 0) {
    crumbs[crumbs.length - 1] = {
      ...crumbs[crumbs.length - 1],
      dirPath: null,
    };
  }
  return crumbs;
}

export function wsTreeKey(path: string, isDir: boolean): string {
  return `${isDir ? "d" : "f"}:${path}`;
}

export function parseWsTreeKey(key: string): { path: string; isDir: boolean } {
  return {
    isDir: key.startsWith("d:"),
    path: key.slice(2) || ".",
  };
}

export async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === "function") {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        resolve(new TextEncoder().encode(String(reader.result ?? "")));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsArrayBuffer(blob);
  });
}

export function decodeUtf8IfText(
  bytes: Uint8Array,
  preserveBom = false,
): string | null {
  if (bytes.length === 0) return "";
  const sampleLen = Math.min(bytes.length, 8192);
  let controlCount = 0;
  for (let i = 0; i < sampleLen; i += 1) {
    const b = bytes[i];
    if (b === 0) return null;
    if (b < 7 || (b > 14 && b < 32 && b !== 27)) {
      controlCount += 1;
    }
  }
  if (sampleLen > 0 && controlCount / sampleLen > 0.1) {
    return null;
  }
  try {
    return new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: preserveBom,
    }).decode(bytes);
  } catch {
    return null;
  }
}
