import {
  decodeFileUriHref,
  splitFileLineAnchor,
} from "../../utils/workspaceIoPath";

/** Parse local source references before decoding so escaped #/: remain filename characters. */
export function parseSessionFileLink(href: string, workspacePath = "") {
  const raw = href.trim();
  if (
    !raw ||
    raw.startsWith("#") ||
    raw.startsWith("//") ||
    /^file:\/\/(?!\/|[a-z]:[\\/])/i.test(raw) ||
    raw.startsWith("/api/")
  )
    return null;
  const anchored = splitFileLineAnchor(raw);
  const colon = /:(\d+)(?::\d+)?$/.exec(anchored.path);
  const startLine = anchored.startLine ?? (colon ? Number(colon[1]) : null);
  const endLine = anchored.endLine ?? startLine;
  const undecoded = colon ? anchored.path.slice(0, colon.index) : anchored.path;
  if (
    /^[a-z][a-z\d+.-]*:/i.test(undecoded) &&
    !/^file:\/\//i.test(undecoded) &&
    !/^[a-z]:[/\\]/i.test(undecoded)
  )
    return null;
  let path = decodeFileUriHref(undecoded) ?? undecoded;
  if (!/^file:\/\//i.test(undecoded)) {
    try {
      path = decodeURIComponent(path);
    } catch {
      /* Keep malformed escapes literal. */
    }
  }
  path = path.replace(/\\/g, "/");
  const root = workspacePath.replace(/\\/g, "/").replace(/\/+$/, "");
  const rootPrefix = workspacePath ? `${root}/` : "";
  const absolute = path.startsWith("/") || /^[a-z]:\//i.test(path);
  const windows = /^[a-z]:\//i.test(path);
  const underRoot =
    rootPrefix &&
    (windows
      ? path.toLowerCase().startsWith(rootPrefix.toLowerCase())
      : path.startsWith(rootPrefix));
  return {
    path,
    relativePath: absolute
      ? underRoot
        ? path.slice(rootPrefix.length)
        : null
      : path,
    highlightRange:
      startLine &&
      startLine > 0 &&
      Number.isSafeInteger(startLine) &&
      endLine &&
      Number.isSafeInteger(endLine)
        ? { startLine, endLine }
        : null,
  };
}
