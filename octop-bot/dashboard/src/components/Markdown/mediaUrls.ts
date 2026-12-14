import { defaultUrlTransform } from "react-markdown";

/**
 * Convert a file:// URI or absolute path that lives inside the agent workspace
 * to a browser-accessible URL via the /api/workspace/media endpoint.
 *
 * Examples:
 *   file:///home/wally/.octop/workspace/foo.png  → /api/workspace/media?path=foo.png
 *   /home/wally/.octop/workspace/sub/bar.jpg     → /api/workspace/media?path=sub/bar.jpg
 *
 * Paths that are already HTTP(S) or data URIs are returned unchanged.
 * Paths outside the workspace are returned unchanged (will fail to load,
 * which is the correct behaviour — we don't want to expose arbitrary files).
 */
export function resolveImageSrc(src: string): string {
  if (!src) return src;
  // Already a web URL or data URI – keep as-is
  if (
    /^https?:\/\//i.test(src) ||
    src.startsWith("data:") ||
    src.startsWith("/api/")
  ) {
    return src;
  }

  let filePath = src;
  // Decode file:// URI → absolute path
  if (src.startsWith("file://")) {
    try {
      filePath = decodeURIComponent(new URL(src).pathname);
    } catch {
      filePath = src.replace(/^file:\/\//, "");
    }
  }

  // Match workspace path: ends in /.octop/workspace/<rest>
  const workspaceMatch = filePath.match(/[/\\]\.octop[/\\]workspace[/\\](.*)/);
  if (workspaceMatch) {
    const relPath = workspaceMatch[1].replace(/\\/g, "/");
    return `/api/workspace/media?path=${encodeURIComponent(relPath)}`;
  }

  return src;
}

export function markdownUrlTransform(url: string, key: string): string {
  const trimmed = url.trim();
  if (
    key === "src" &&
    /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(
      trimmed,
    )
  ) {
    return trimmed;
  }
  if (/^file:\/\//i.test(trimmed)) {
    return trimmed;
  }
  // Source references may contain a drive letter or a trailing line/column.
  if (
    key === "href" &&
    (/^[a-z]:[/\\]/i.test(trimmed) ||
      /^[^:/?#]+\.[\w]+:\d+(?::\d+)?$/.test(trimmed))
  ) {
    return trimmed;
  }
  return defaultUrlTransform(url);
}
