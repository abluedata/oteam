/**
 * Shared path helpers for dashboard → workspace download / file / preview APIs.
 *
 * Rule: host-absolute paths stay absolute (``file://…``) so
 * ``BackendWorkspace`` materialize failback can find virtual ``root_dir`` nests.
 * Only canonicalize for dock tab keys / list identity — not for I/O URLs.
 */

/** Normalize ``file://`` and backslashes; keep abs vs relative shape. */
export function normalizeIoPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.toLowerCase().startsWith("file://")) {
    let abs = trimmed.slice("file://".length);
    if (abs.startsWith("//")) abs = abs.slice(1);
    return abs.startsWith("/") || /^[A-Za-z]:/.test(abs) ? abs : `/${abs}`;
  }
  return trimmed.replace(/\\/g, "/");
}

/**
 * True for host filesystem absolutes (``/…``, ``file://``, drive letter).
 * Leading ``/outbound`` / ``/inbound`` are workspace keys, not host abs.
 */
export function isHostAbsolutePath(path: string): boolean {
  const raw = path.trim().replace(/\\/g, "/");
  if (!raw) return false;
  if (raw.toLowerCase().startsWith("file://")) return true;
  if (
    raw === "/outbound" ||
    raw === "/inbound" ||
    raw.startsWith("/outbound/") ||
    raw.startsWith("/inbound/")
  ) {
    return false;
  }
  if (/^[A-Za-z]:/.test(raw) || raw.startsWith("\\\\")) return true;
  return raw.startsWith("/");
}

/**
 * Strip only the virtual root prefix ``/workspace/…``.
 * Does not touch host paths that contain a ``workspace`` directory segment.
 */
export function stripVirtualWorkspaceRoot(posix: string): string {
  const p = posix.replace(/\\/g, "/");
  if (p === "/workspace") return "";
  if (p.startsWith("/workspace/")) return p.slice("/workspace/".length);
  return p;
}

/**
 * Path form for agent workspace download / file APIs
 * (absolute → ``file://``, legacy ``/outbound`` → relative).
 */
export function toWorkspaceApiPath(resolvedPath: string): string {
  const raw = resolvedPath.trim();
  if (!raw) return raw;
  if (raw.toLowerCase().startsWith("file://")) {
    return raw;
  }
  const posix = raw.replace(/\\/g, "/");
  if (
    posix.startsWith("/outbound/") ||
    posix.startsWith("/inbound/") ||
    posix === "/outbound" ||
    posix === "/inbound"
  ) {
    return posix.replace(/^\//, "");
  }
  if (posix.startsWith("/") || /^[A-Za-z]:/.test(raw)) {
    return posix.startsWith("/") ? `file://${posix}` : `file:///${posix}`;
  }
  return posix;
}

/**
 * Dock / chat download API path.
 *
 * Host-absolute tool paths are **not** collapsed to workspace-relative keys —
 * that would break virtual ``root_dir`` nests. Relative keys pass through.
 */
export function toDockWorkspaceApiPath(raw: string): string {
  const normalized = normalizeIoPath(raw);
  if (!normalized) return "";
  return toWorkspaceApiPath(normalized);
}

/**
 * Extract ``agents/<id>/`` from a host path / download URL.
 * Team members often write under the host workspace absolute path; open I/O
 * must use that embedded id, not the speaker id (otherwise host-path guard
 * returns FORBIDDEN).
 */
export function agentIdFromWorkspacePath(path: string): string | null {
  const raw = normalizeIoPath(path);
  if (!raw) return null;
  const match = raw.replace(/\\/g, "/").match(/\/agents\/([A-Za-z0-9]+)\//i);
  return match?.[1] ?? null;
}

/**
 * Decode a Markdown ``file://`` link href into a host path for workspace preview.
 * Strips optional ``#L…`` line anchors / query strings and decodes percent-encoding
 * (e.g. ``file:///D:/a/ChatGPT%20Image.png#L1`` → ``D:/a/ChatGPT Image.png``).
 */
export function decodeFileUriHref(href: string): string | null {
  const trimmed = href.trim();
  if (!/^file:\/\//i.test(trimmed)) return null;
  const withoutFragment = trimmed.split("#", 1)[0].split("?", 1)[0];
  let body = withoutFragment.slice("file://".length);
  try {
    body = decodeURIComponent(body);
  } catch {
    // Keep raw path when percent-encoding is malformed.
  }
  body = body.replace(/\\/g, "/");
  if (body.startsWith("//")) body = body.slice(1);
  if (/^\/[A-Za-z]:\//.test(body)) {
    body = body.slice(1);
  }
  return body || null;
}

export interface ParsedFileLineAnchor {
  path: string;
  startLine: number | null;
  endLine: number | null;
}

const LINE_ANCHOR_SUFFIX_RE = /#L(\d+)(?:-L?(\d+))?$/i;

/** Split optional ``#L10`` / ``#L10-L20`` anchor from a file path. */
export function splitFileLineAnchor(raw: string): ParsedFileLineAnchor {
  const trimmed = raw.trim();
  const match = LINE_ANCHOR_SUFFIX_RE.exec(trimmed);
  if (!match) {
    return { path: trimmed, startLine: null, endLine: null };
  }
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : start;
  const cleanPath = trimmed.slice(0, match.index).trim();
  if (!Number.isFinite(start) || start < 1) {
    return { path: cleanPath, startLine: null, endLine: null };
  }
  const safeEnd = Number.isFinite(end) && end >= start ? end : start;
  return { path: cleanPath, startLine: start, endLine: safeEnd };
}
