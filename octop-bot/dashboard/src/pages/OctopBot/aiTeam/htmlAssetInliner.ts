import { decodeUtf8IfText, readBlobBytes } from "./taskFileProbe";

const MAX_INLINED_ASSETS = 16;
const MAX_INLINED_ASSET_BYTES = 2 * 1024 * 1024;

const EXTERNAL_OR_SPECIAL_RE =
  /^(?:https?:|mailto:|tel:|javascript:|data:|blob:|about:|\/\/)/i;
const TEMPLATE_TOKEN_RE = /(?:<%|\{\{|%PUBLIC_URL%|%VITE_)/;
const LINE_ANCHOR_SUFFIX_RE = /(#L\d+(?:-L?\d+)?)$/i;

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
  webp: "image/webp",
  ico: "image/x-icon",
  bmp: "image/bmp",
  avif: "image/avif",
};

function safeDecodeUri(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function escapeAttr(val: string): string {
  return val
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    let binary = "";
    for (let j = 0; j < slice.length; j += 1) {
      binary += String.fromCharCode(slice[j]);
    }
    parts.push(binary);
  }
  return btoa(parts.join(""));
}

/**
 * Resolve a relative or workspace-root-anchored URL from an HTML file inside
 * the task workspace into a normalized workspace-relative path.
 */
export function resolveRelativeWorkspacePath(
  baseFilePath: string,
  rawRef: string,
  options?: { forNavigation?: boolean },
): string | null {
  const trimmed = rawRef.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  if (EXTERNAL_OR_SPECIAL_RE.test(trimmed) || TEMPLATE_TOKEN_RE.test(trimmed)) {
    return null;
  }

  const forNavigation = Boolean(options?.forNavigation);
  const lineAnchorMatch = forNavigation
    ? trimmed.match(LINE_ANCHOR_SUFFIX_RE)
    : null;
  const lineAnchor = lineAnchorMatch ? lineAnchorMatch[1] : "";

  const withoutHashAndQuery = trimmed.split("#")[0].split("?")[0].trim();
  if (!withoutHashAndQuery) return null;

  const decoded = safeDecodeUri(withoutHashAndQuery).replace(/\\/g, "/");
  const trailingSlash = forNavigation && decoded.endsWith("/");

  const baseSegments = decoded.startsWith("/")
    ? []
    : baseFilePath
        .replace(/\\/g, "/")
        .split("/")
        .slice(0, -1)
        .filter((seg) => seg.length > 0 && seg !== ".");

  const stack = [...baseSegments];
  for (const seg of decoded.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (stack.length === 0) return null;
      stack.pop();
      continue;
    }
    if (seg.startsWith(".")) return null;
    stack.push(seg);
  }

  if (stack.length === 0) {
    return forNavigation ? "." : null;
  }
  const joined = stack.join("/");
  if (trailingSlash) return `${joined}/`;
  return `${joined}${lineAnchor}`;
}

interface ReplacementPatch {
  start: number;
  end: number;
  kind: "css" | "js" | "img";
  relPath: string;
  isModule?: boolean;
  originalTag: string;
  imgSrcAttr?: { fullMatch: string; quote: string };
}

/**
 * Inline workspace-local `<link rel="stylesheet">`, `<script src="...">`, and
 * `<img src="...">` assets into an HTML string so sandboxed `srcDoc` previews
 * render multi-file HTML prototypes without exposing auth tokens to the iframe.
 */
export async function inlineWorkspaceHtmlAssets(
  html: string,
  baseFilePath: string,
  loadAsset: (relPath: string) => Promise<Blob>,
): Promise<string> {
  if (!html || !baseFilePath) return html;

  const patches: ReplacementPatch[] = [];
  const uniquePaths = new Set<string>();

  const registerPath = (relPath: string): boolean => {
    if (uniquePaths.has(relPath)) return true;
    if (uniquePaths.size >= MAX_INLINED_ASSETS) return false;
    uniquePaths.add(relPath);
    return true;
  };

  const linkRe = /<link\b([^>]*?)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) !== null) {
    const attrs = m[1] || "";
    if (!/\brel\s*=\s*["'][^"']*\bstylesheet\b[^"']*["']/i.test(attrs)) {
      continue;
    }
    const hrefMatch = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i);
    if (!hrefMatch) continue;
    const relPath = resolveRelativeWorkspacePath(baseFilePath, hrefMatch[1]);
    if (!relPath || !/\.css$/i.test(relPath)) continue;
    if (!registerPath(relPath)) continue;
    patches.push({
      start: m.index,
      end: m.index + m[0].length,
      kind: "css",
      relPath,
      originalTag: m[0],
    });
  }

  const scriptRe = /<script\b([^>]*?)>\s*<\/script>/gi;
  while ((m = scriptRe.exec(html)) !== null) {
    const attrs = m[1] || "";
    const srcMatch = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
    if (!srcMatch) continue;
    const rawSrc = srcMatch[1];
    if (/\.(?:ts|tsx|jsx|vue)$/i.test(rawSrc.split(/[?#]/)[0])) continue;
    const typeMatch = attrs.match(/\btype\s*=\s*["']([^"']+)["']/i);
    const scriptType = typeMatch ? typeMatch[1].trim().toLowerCase() : "";
    if (
      scriptType &&
      scriptType !== "module" &&
      scriptType !== "text/javascript" &&
      scriptType !== "application/javascript"
    ) {
      continue;
    }
    const relPath = resolveRelativeWorkspacePath(baseFilePath, rawSrc);
    if (!relPath || !/\.m?js$/i.test(relPath)) continue;
    if (!registerPath(relPath)) continue;
    patches.push({
      start: m.index,
      end: m.index + m[0].length,
      kind: "js",
      relPath,
      isModule: scriptType === "module",
      originalTag: m[0],
    });
  }

  const imgRe = /<img\b([^>]*?)\/?>/gi;
  while ((m = imgRe.exec(html)) !== null) {
    const attrs = m[1] || "";
    const srcMatch = attrs.match(/\bsrc\s*=\s*(["'])([^"']+)\1/i);
    if (!srcMatch) continue;
    const relPath = resolveRelativeWorkspacePath(baseFilePath, srcMatch[2]);
    if (!relPath) continue;
    const ext = relPath.split(".").pop()?.toLowerCase() || "";
    if (!IMAGE_MIME_BY_EXT[ext]) continue;
    if (!registerPath(relPath)) continue;
    patches.push({
      start: m.index,
      end: m.index + m[0].length,
      kind: "img",
      relPath,
      originalTag: m[0],
      imgSrcAttr: { fullMatch: srcMatch[0], quote: srcMatch[1] },
    });
  }

  if (patches.length === 0) return html;

  const assetCache = new Map<string, Uint8Array | null>();
  await Promise.all(
    Array.from(uniquePaths).map(async (relPath) => {
      try {
        const blob = await loadAsset(relPath);
        if (blob.size > MAX_INLINED_ASSET_BYTES) {
          assetCache.set(relPath, null);
          return;
        }
        const bytes = await readBlobBytes(blob);
        assetCache.set(relPath, bytes);
      } catch {
        assetCache.set(relPath, null);
      }
    }),
  );

  patches.sort((a, b) => a.start - b.start);
  const out: string[] = [];
  let cursor = 0;

  for (const patch of patches) {
    if (patch.start < cursor) continue;
    out.push(html.slice(cursor, patch.start));
    cursor = patch.end;

    const bytes = assetCache.get(patch.relPath);
    if (!bytes) {
      out.push(patch.originalTag);
      continue;
    }

    if (patch.kind === "css") {
      const cssText = decodeUtf8IfText(bytes);
      if (cssText === null) {
        out.push(patch.originalTag);
        continue;
      }
      const safeCss = cssText.replace(/<\/style/gi, "<\\/style");
      out.push(
        `<style data-octop-inlined="${escapeAttr(
          patch.relPath,
        )}">\n${safeCss}\n</style>`,
      );
      continue;
    }

    if (patch.kind === "js") {
      const jsText = decodeUtf8IfText(bytes);
      if (jsText === null) {
        out.push(patch.originalTag);
        continue;
      }
      const safeJs = jsText.replace(/<\/script/gi, "<\\/script");
      const typeAttr = patch.isModule ? ' type="module"' : "";
      out.push(
        `<script${typeAttr} data-octop-inlined="${escapeAttr(
          patch.relPath,
        )}">\n${safeJs}\n</script>`,
      );
      continue;
    }

    if (patch.kind === "img" && patch.imgSrcAttr) {
      const ext = patch.relPath.split(".").pop()?.toLowerCase() || "";
      const mime = IMAGE_MIME_BY_EXT[ext] || "application/octet-stream";
      const dataUri = `data:${mime};base64,${bytesToBase64(bytes)}`;
      const idx = patch.originalTag.indexOf(patch.imgSrcAttr.fullMatch);
      if (idx === -1) {
        out.push(patch.originalTag);
      } else {
        const q = patch.imgSrcAttr.quote;
        out.push(
          patch.originalTag.slice(0, idx) +
            `src=${q}${dataUri}${q}` +
            patch.originalTag.slice(idx + patch.imgSrcAttr.fullMatch.length),
        );
      }
    }
  }

  out.push(html.slice(cursor));
  return out.join("");
}
