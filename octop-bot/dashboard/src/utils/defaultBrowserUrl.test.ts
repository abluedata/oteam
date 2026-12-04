import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveDefaultBrowserUrl } from "./defaultBrowserUrl";

describe("resolveDefaultBrowserUrl", () => {
  it("uses the current http origin for local development", () => {
    expect(
      resolveDefaultBrowserUrl(
        { protocol: "http:", origin: "http://localhost:5173" },
        undefined,
      ),
    ).toBe("http://localhost:5173");
  });

  it("includes a configured subpath base for reverse-proxy deployments", () => {
    expect(
      resolveDefaultBrowserUrl(
        { protocol: "https:", origin: "https://oteam.example.com" },
        "/octop/",
      ),
    ).toBe("https://oteam.example.com/octop");
  });

  it("ignores root slash base paths", () => {
    expect(
      resolveDefaultBrowserUrl(
        { protocol: "https:", origin: "https://oteam.example.com" },
        "/",
      ),
    ).toBe("https://oteam.example.com");
  });

  it("returns empty string for non-HTTP(S) origins like the desktop shell", () => {
    expect(
      resolveDefaultBrowserUrl(
        { protocol: "octop:", origin: "octop://app" },
        undefined,
      ),
    ).toBe("");
    expect(
      resolveDefaultBrowserUrl(
        { protocol: "file:", origin: "null" },
        undefined,
      ),
    ).toBe("");
  });

  it("returns empty string when location is unavailable or opaque", () => {
    expect(resolveDefaultBrowserUrl(null, undefined)).toBe("");
    expect(
      resolveDefaultBrowserUrl(
        { protocol: "https:", origin: "null" },
        undefined,
      ),
    ).toBe("");
  });

  it("guards browser surfaces against hardcoding external default start URLs", () => {
    const surfaces = [
      path.resolve(__dirname, "../components/BrowserWorkspace/index.tsx"),
      path.resolve(__dirname, "../pages/Control/RemoteBrowser/index.tsx"),
    ];
    for (const file of surfaces) {
      const source = readFileSync(file, "utf8");
      expect(
        source,
        `${path.basename(
          path.dirname(file),
        )}/index.tsx must use resolveDefaultBrowserUrl() instead of hardcoding cloud.tencent.com`,
      ).not.toContain("cloud.tencent.com");
      expect(
        source,
        `${path.basename(
          path.dirname(file),
        )}/index.tsx must import resolveDefaultBrowserUrl`,
      ).toContain("resolveDefaultBrowserUrl");
    }
  });
});
