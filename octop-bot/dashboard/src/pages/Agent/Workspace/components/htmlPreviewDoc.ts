const GUARD_MARKER = 'data-octop-preview-guard="1"';

const STORAGE_SHIM =
  'try{window.localStorage.getItem("_")}catch(_){' +
  "var __mkStore=function(){var m=Object.create(null);return{" +
  "getItem:function(k){return Object.prototype.hasOwnProperty.call(m,k)?m[k]:null}," +
  "setItem:function(k,v){m[String(k)]=String(v)}," +
  "removeItem:function(k){delete m[k]}," +
  "clear:function(){m=Object.create(null)}," +
  "key:function(i){return Object.keys(m)[i]||null}," +
  "get length(){return Object.keys(m).length}}};" +
  'try{Object.defineProperty(window,"localStorage",{value:__mkStore(),configurable:true})}catch(_){}' +
  'try{Object.defineProperty(window,"sessionStorage",{value:__mkStore(),configurable:true})}catch(_){}}';

const LINK_GUARD =
  'document.addEventListener("click",function(e){' +
  "if(e.defaultPrevented)return;" +
  'var n=e.target;while(n&&n.tagName!=="A")n=n.parentElement;if(!n)return;' +
  'var h=(n.getAttribute("href")||"").trim();' +
  "if(!h||/^javascript:/i.test(h))return;" +
  'if(h.charAt(0)==="#"){e.preventDefault();var id=h.slice(1);var el=id?(document.getElementById(id)||document.getElementsByName(id)[0]):null;if(el&&el.scrollIntoView)el.scrollIntoView();return;}' +
  'if(/^(?:https?:|mailto:|tel:)/i.test(h)){e.preventDefault();try{window.open(h,"_blank","noopener,noreferrer")}catch(_){}return;}' +
  "if(/^(?:data:|blob:|about:)/i.test(h))return;" +
  'e.preventDefault();try{window.parent.postMessage({__OCTOP_PREVIEW_NAV__:true,href:h},"*")}catch(_){}' +
  "});";

const GUARD = `<base href="about:srcdoc"><script ${GUARD_MARKER}>${STORAGE_SHIM}${LINK_GUARD}</script>`;

export interface HtmlPreviewInspection {
  kind: "standalone" | "bundler_entry" | "bundled_spa";
  autoSourceMode: boolean;
  entryRef?: string;
}

/**
 * Detect unbuilt bundler/SPA entry templates (e.g. Vite/Webpack/CRA `index.html`
 * referencing `/src/main.ts`) or multi-chunk SPA shells that require a dev/HTTP
 * server rather than static `srcDoc` rendering.
 */
export function inspectHtmlPreview(content: string): HtmlPreviewInspection {
  if (!content) {
    return { kind: "standalone", autoSourceMode: false };
  }

  const tsOrJsxMatch = content.match(
    /<script\b[^>]*\bsrc\s*=\s*["']([^"']+?\.(?:ts|tsx|jsx|vue)(?:[?#][^"']*)?)["']/i,
  );
  if (tsOrJsxMatch) {
    return {
      kind: "bundler_entry",
      autoSourceMode: true,
      entryRef: tsOrJsxMatch[1],
    };
  }

  const viteClientMatch = content.match(
    /<script\b[^>]*\bsrc\s*=\s*["']([^"']*\/@vite\/client[^"']*)["']/i,
  );
  if (viteClientMatch) {
    return {
      kind: "bundler_entry",
      autoSourceMode: true,
      entryRef: viteClientMatch[1],
    };
  }

  const hasSpaMountRoot = /\bid\s*=\s*["'](?:app|root|__nuxt|__next)["']/i.test(
    content,
  );
  if (hasSpaMountRoot) {
    const scriptTagRe = /<script\b([^>]*)>/gi;
    let m: RegExpExecArray | null;
    while ((m = scriptTagRe.exec(content)) !== null) {
      const attrs = m[1] || "";
      if (!/\btype\s*=\s*["']module["']/i.test(attrs)) continue;
      const srcMatch = attrs.match(
        /\bsrc\s*=\s*["']((?:\.?\/)?src\/[^"']+)["']/i,
      );
      if (srcMatch) {
        return {
          kind: "bundler_entry",
          autoSourceMode: true,
          entryRef: srcMatch[1],
        };
      }
    }

    const tplMatch = content.match(
      /(%PUBLIC_URL%\/|%VITE_[A-Z0-9_]+%|<%=\s*(?:BASE_URL|htmlWebpackPlugin|time\b)[^%]*%>)/,
    );
    if (tplMatch) {
      return {
        kind: "bundler_entry",
        autoSourceMode: true,
        entryRef: tplMatch[1],
      };
    }
  }

  const hasEmptySpaShell =
    /<div\b[^>]*\bid\s*=\s*["'](?:app|root|__nuxt|__next)["'][^>]*>\s*(?:<!--[\s\S]*?-->\s*)*<\/div>/i.test(
      content,
    );
  if (hasEmptySpaShell) {
    const legacyMatch = content.match(
      /<script\b[^>]*\bid\s*=\s*["']vite-legacy-entry["'][^>]*\bsrc\s*=\s*["']([^"']+)["']/i,
    );
    if (legacyMatch || /System\.import\s*\(/.test(content)) {
      return {
        kind: "bundled_spa",
        autoSourceMode: true,
        entryRef: legacyMatch?.[1],
      };
    }
    const moduleAssetMatch = content.match(
      /<script\b(?=[^>]*\btype\s*=\s*["']module["'])(?=[^>]*\bcrossorigin\b)[^>]*\bsrc\s*=\s*["']([^"']*\/?assets\/[^"']+\.js)["']/i,
    );
    if (moduleAssetMatch) {
      return {
        kind: "bundled_spa",
        autoSourceMode: true,
        entryRef: moduleAssetMatch[1],
      };
    }
  }

  return { kind: "standalone", autoSourceMode: false };
}

export function describeHtmlEntryNotice(
  inspection: HtmlPreviewInspection,
  inPreviewMode: boolean,
): string {
  const refHint = inspection.entryRef ? `（引用 ${inspection.entryRef}）` : "";
  if (inspection.kind === "bundled_spa") {
    return inPreviewMode
      ? `当前为单页应用构建入口骨架${refHint}，依赖动态分包与运行服务，静态沙箱可能仅展示空白容器。`
      : `该 HTML 是单页应用构建入口${refHint}，依赖运行服务加载分包，已自动为您展示源码。`;
  }
  return inPreviewMode
    ? `当前为前端工程入口模板静态骨架${refHint}，未编译源码需通过开发服务运行，页面可能停留在初始加载动画。`
    : `该 HTML 是前端工程入口模板${refHint}，静态预览无法直接编译运行，已自动为您展示源码。`;
}

/** Keep in-page anchors & sandbox shims inside the preview document. */
export function isolateHtmlPreview(content: string): string {
  if (content.includes(GUARD_MARKER)) return content;
  const head = content.match(/<head[^>]*>/i);
  if (head && head.index != null) {
    const at = head.index + head[0].length;
    return content.slice(0, at) + GUARD + content.slice(at);
  }
  const html = content.match(/<html[^>]*>/i);
  if (html && html.index != null) {
    const at = html.index + html[0].length;
    return content.slice(0, at) + `<head>${GUARD}</head>` + content.slice(at);
  }
  return `<!DOCTYPE html><html><head>${GUARD}</head><body>${content}</body></html>`;
}
