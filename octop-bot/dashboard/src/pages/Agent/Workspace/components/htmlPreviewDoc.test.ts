import { describe, expect, it } from "vitest";
import { inspectHtmlPreview, isolateHtmlPreview } from "./htmlPreviewDoc";

describe("isolateHtmlPreview", () => {
  it("injects the anchor, storage shim, and relative link guard into an existing head", () => {
    const doc = isolateHtmlPreview(
      "<html><head><title>x</title></head><body></body></html>",
    );
    expect(doc).toContain('data-octop-preview-guard="1"');
    expect(doc).toContain('<base href="about:srcdoc">');
    expect(doc).toContain("__OCTOP_PREVIEW_NAV__");
    expect(doc).toContain("localStorage");
    expect(doc.indexOf("data-octop-preview-guard")).toBeLessThan(
      doc.indexOf("<title>"),
    );
  });

  it("wraps a fragment and does not inject twice", () => {
    const once = isolateHtmlPreview('<a href="#top">top</a>');
    expect(once.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(isolateHtmlPreview(once)).toBe(once);
  });
});

describe("inspectHtmlPreview", () => {
  it("detects unbuilt Vite/SPA source entry index.html files", () => {
    const viteTs = `<!DOCTYPE html><html><head><script src="/config/bootConfig.js?_t=<%= time %>"></script></head><body><div id="app"><span class="dot dot-spin"></span></div><script type="module" src="/src/main.ts"></script></body></html>`;
    expect(inspectHtmlPreview(viteTs)).toEqual({
      kind: "bundler_entry",
      autoSourceMode: true,
      entryRef: "/src/main.ts",
    });

    const viteJs = `<!DOCTYPE html><html><body><div id="app"></div><script type="module" src="/src/main.js"></script></body></html>`;
    expect(inspectHtmlPreview(viteJs)).toEqual({
      kind: "bundler_entry",
      autoSourceMode: true,
      entryRef: "/src/main.js",
    });
  });

  it("detects multi-chunk built SPA shell entries", () => {
    const builtLegacy = `<!DOCTYPE html><html><body><div id="app"><!--app-html--></div><script id="vite-legacy-entry" src="./assets/index-legacy.js">System.import('./assets/index.js')</script></body></html>`;
    const res = inspectHtmlPreview(builtLegacy);
    expect(res.kind).toBe("bundled_spa");
    expect(res.autoSourceMode).toBe(true);
  });

  it("keeps standalone and multi-file static HTML prototypes in preview mode", () => {
    const prototype = `<!DOCTYPE html><html><head><link rel="stylesheet" href="css/style.css"></head><body><div class="sidebar">原型导航</div><script src="js/common.js"></script></body></html>`;
    expect(inspectHtmlPreview(prototype)).toEqual({
      kind: "standalone",
      autoSourceMode: false,
    });
  });
});
