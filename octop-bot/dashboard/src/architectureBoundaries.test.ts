import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  partitionUserPendingItems,
  resolvePreferredTeamId,
  writeStoredActiveTeamId,
} from "./pages/OctopBot/aiTeamUtils";
import { FONT_STACK_MONO, FONT_STACK_SANS } from "./styles/fontStacks";

const SRC_ROOT = path.resolve(__dirname);

function walkSourceFiles(
  dir: string,
  exts: Set<string>,
  includeTests = false,
): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkSourceFiles(full, exts, includeTests));
    } else if (
      exts.has(path.extname(entry.name)) &&
      !entry.name.endsWith(".d.ts") &&
      (includeTests || !/\.(?:test|spec)\.[tj]sx?$/.test(entry.name))
    ) {
      out.push(full);
    }
  }
  return out;
}

function countLines(content: string): number {
  if (content.length === 0) return 0;
  const parts = content.split(/\r?\n/);
  return /\r?\n$/.test(content) ? parts.length - 1 : parts.length;
}

describe("Frontend Architecture & Governance Boundaries", () => {
  it("forbids raw or indirect getApiUrl + fetch() calls outside src/api/", () => {
    const files = walkSourceFiles(SRC_ROOT, new Set([".ts", ".tsx"]));
    const violations: string[] = [];
    for (const file of files) {
      const rel = path.relative(SRC_ROOT, file).replace(/\\/g, "/");
      if (rel.startsWith("api/")) continue;
      const content = fs.readFileSync(file, "utf8");
      const usesGetApiUrl = /\bgetApiUrl\s*\(/.test(content);
      const callsFetch = /\bfetch\s*\(/.test(content);
      if (usesGetApiUrl && callsFetch) {
        violations.push(rel);
      }
    }
    expect(violations).toEqual([]);
  });

  it("keeps src/utils/ free of runtime API transport/module imports except shareDownloadLink UI helper", () => {
    const utilsDir = path.join(SRC_ROOT, "utils");
    const files = walkSourceFiles(utilsDir, new Set([".ts", ".tsx"]));
    const allowed = new Set(["utils/downloadLink.tsx"]);
    const violations: string[] = [];
    for (const file of files) {
      const rel = path.relative(SRC_ROOT, file).replace(/\\/g, "/");
      if (allowed.has(rel)) continue;
      const content = fs.readFileSync(file, "utf8");
      const lines = content.split(/\r?\n/);
      for (const line of lines) {
        if (/^\s*import\s+type\b/.test(line)) continue;
        if (
          /from\s+["'](?:\.\.\/)+api\/(?:request|setupProbe|modules\/)/.test(
            line,
          ) ||
          /from\s+["']@\/api\/(?:request|setupProbe|modules\/)/.test(line)
        ) {
          violations.push(rel);
          break;
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("enforces server timezone formatting instead of browser-local Date.toLocale*()", () => {
    const files = walkSourceFiles(SRC_ROOT, new Set([".ts", ".tsx"]));
    const allowed = new Set([
      "utils/formatMessageTime.ts",
      "pages/Chat/Weather/index.tsx",
    ]);
    const violations: string[] = [];
    for (const file of files) {
      const rel = path.relative(SRC_ROOT, file).replace(/\\/g, "/");
      if (allowed.has(rel)) continue;
      const content = fs.readFileSync(file, "utf8");
      if (
        /\.toLocale(?:Time|Date)String\s*\(/.test(content) ||
        /new\s+Date\([^)]*\)\.toLocaleString\s*\(/.test(content)
      ) {
        violations.push(rel);
      }
    }
    expect(violations).toEqual([]);
  });

  it("scopes AI-Team CSS tokens globally so portaled Modals and Drawers inherit theme tokens", () => {
    const orphanPath = path.join(
      SRC_ROOT,
      "pages",
      "OctopBot",
      "theme-tokens.css",
    );
    expect(fs.existsSync(orphanPath)).toBe(false);

    const lessPath = path.join(
      SRC_ROOT,
      "pages",
      "OctopBot",
      "AiTeamWorkspace.module.less",
    );
    const less = fs.readFileSync(lessPath, "utf8");
    expect(less).toContain(":global(:root)");
    expect(less).toContain(':global(html[data-theme="dark"]) {');
    expect(less).not.toMatch(/\.root\s*\{[^}]*--bg-surface:/s);
  });

  it("canonicalizes pending badge partitioning and cross-page active team persistence", () => {
    const partition = partitionUserPendingItems({
      userId: 1,
      tasks: [
        {
          group_id: "g_archived",
          group_kind: "task",
          name: "已归档任务",
          pipeline_stage: "awaiting_human",
          pipeline_roles: [],
          revision_count: 0,
          current_version: 1,
          archived_at: "2026-01-01T00:00:00Z",
        },
        {
          group_id: "g_collab",
          group_kind: "task",
          name: "协作者待确认任务",
          pipeline_stage: "awaiting_human",
          pipeline_roles: [],
          revision_count: 0,
          current_version: 1,
          collaborators: [
            {
              user_id: 1,
              user_name: "小李",
              role_title: "产品",
              initial: "李",
              focus: "核对规则",
              status: "pending",
              last_comment: "",
            },
          ],
        },
      ],
      humanRequests: [
        {
          request_id: "r_arch",
          group_id: "g_archived",
          from_user_id: 2,
          from_user_name: "小张",
          target_user_id: 1,
          target_user_name: "小李",
          target_role_title: "产品",
          question: "归档任务旧提问",
          context: "",
          options: [],
          status: "pending",
          answer: "",
          time_label: "刚刚",
        },
      ],
    });
    expect(partition.myPendingReqs).toHaveLength(0);
    expect(partition.myCollabTasks).toHaveLength(1);
    expect(partition.totalPendingCount).toBe(1);

    localStorage.clear();
    writeStoredActiveTeamId(1, "team_b");
    expect(
      resolvePreferredTeamId(
        1,
        [{ team_id: "team_a" }, { team_id: "team_b" }],
        "team_a",
      ),
    ).toBe("team_b");
    expect(resolvePreferredTeamId(1, [{ team_id: "team_a" }], "team_a")).toBe(
      "team_a",
    );
  });

  it("enforces module complexity line guardrails and watermark ledger across dashboard/src", () => {
    const ledgerPath = path.resolve(
      SRC_ROOT,
      "../../tests/architecture_size_ledger.json",
    );
    const ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as {
      guardrails: { code: number; style: number; test: number };
      adr_exemptions: Record<
        string,
        { adr: string; reason: string; max_lines: number }
      >;
      watermarks: Record<string, number>;
    };

    const allFiles = walkSourceFiles(
      SRC_ROOT,
      new Set([".ts", ".tsx", ".less"]),
      true,
    );
    const byRel = new Map<
      string,
      { cat: "code" | "style" | "test"; lines: number }
    >();
    const violations: string[] = [];

    for (const file of allFiles) {
      const subRel = path.relative(SRC_ROOT, file).replace(/\\/g, "/");
      const repoRel = `dashboard/src/${subRel}`;
      const baseName = path.basename(file);
      const cat: "code" | "style" | "test" = file.endsWith(".less")
        ? "style"
        : subRel.includes("/__tests__/") ||
          subRel.includes("/tests/") ||
          /\.(?:test|spec)\.[tj]sx?$/.test(baseName)
        ? "test"
        : "code";
      const lines = countLines(fs.readFileSync(file, "utf8"));
      byRel.set(repoRel, { cat, lines });

      const defaultLimit = ledger.guardrails[cat];
      const exemption = ledger.adr_exemptions[repoRel];
      const watermark = ledger.watermarks[repoRel];
      if (exemption) {
        if (lines > exemption.max_lines) {
          violations.push(
            `${repoRel}: ${lines} lines exceeds ADR exemption cap ${exemption.max_lines} (${exemption.adr})`,
          );
        }
      } else if (watermark !== undefined) {
        if (lines > watermark) {
          violations.push(
            `${repoRel}: grew from watermark ${watermark} to ${lines} lines`,
          );
        }
      } else if (lines > defaultLimit) {
        violations.push(
          `${repoRel}: ${lines} lines exceeds ${cat} guardrail (${defaultLimit})`,
        );
      }
    }

    for (const [repoRel, watermark] of Object.entries(ledger.watermarks)) {
      if (!repoRel.startsWith("dashboard/src/")) continue;
      const entry = byRel.get(repoRel);
      if (!entry) {
        violations.push(
          `${repoRel}: listed in watermarks (${watermark}) but file no longer exists; run scripts/update_size_ledger.py --ratchet`,
        );
      } else if (entry.lines <= ledger.guardrails[entry.cat]) {
        violations.push(
          `${repoRel}: shrank to ${entry.lines} lines (<= ${
            ledger.guardrails[entry.cat]
          }); run scripts/update_size_ledger.py --ratchet`,
        );
      }
    }

    expect(violations).toEqual([]);
  });

  it("enforces unified font tokens (--fn-font-sans / --fn-font-mono) across dashboard and desktop shell", () => {
    const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

    const themeVars = fs.readFileSync(
      path.join(SRC_ROOT, "styles", "theme-vars.css"),
      "utf8",
    );
    const sansMatches = [
      ...themeVars.matchAll(/--fn-font-sans\s*:\s*([^;]+);/g),
    ].map((m) => collapse(m[1]));
    const monoMatches = [
      ...themeVars.matchAll(/--fn-font-mono\s*:\s*([^;]+);/g),
    ].map((m) => collapse(m[1]));
    expect(sansMatches.length).toBeGreaterThanOrEqual(2);
    expect(monoMatches.length).toBeGreaterThanOrEqual(2);
    for (const v of sansMatches) expect(v).toBe(FONT_STACK_SANS);
    for (const v of monoMatches) expect(v).toBe(FONT_STACK_MONO);

    const indexHtml = fs.readFileSync(
      path.resolve(SRC_ROOT, "..", "index.html"),
      "utf8",
    );
    const bootFont = indexHtml.match(
      /#octop-boot[\s\S]*?font-family\s*:\s*([^;]+);/,
    );
    expect(bootFont ? collapse(bootFont[1]) : null).toBe(FONT_STACK_SANS);

    const desktopBasePath = path.resolve(
      SRC_ROOT,
      "..",
      "..",
      "desktop",
      "src",
      "renderer",
      "src",
      "base.less",
    );
    if (fs.existsSync(desktopBasePath)) {
      const desktopBase = fs.readFileSync(desktopBasePath, "utf8");
      const dSans = desktopBase.match(/--font-sans\s*:\s*([^;]+);/);
      const dMono = desktopBase.match(/--font-mono\s*:\s*([^;]+);/);
      expect(dSans ? collapse(dSans[1]) : null).toBe(FONT_STACK_SANS);
      expect(dMono ? collapse(dMono[1]) : null).toBe(FONT_STACK_MONO);
    }

    const allowedCssValues = new Set([
      "var(--fn-font-sans)",
      "var(--fn-font-mono)",
      "var(--fn-font-mono) !important",
      "inherit",
    ]);
    const allowedTsValues = new Set([
      '"var(--fn-font-sans)"',
      '"var(--fn-font-mono)"',
      '"inherit"',
      "FONT_STACK_SANS",
      "FONT_STACK_MONO",
    ]);

    const violations: string[] = [];
    for (const file of walkSourceFiles(
      SRC_ROOT,
      new Set([".css", ".less", ".ts", ".tsx"]),
    )) {
      const rel = path.relative(SRC_ROOT, file).replace(/\\/g, "/");
      if (rel === "styles/fontStacks.ts") continue;
      const content = fs.readFileSync(file, "utf8");
      if (file.endsWith(".css") || file.endsWith(".less")) {
        for (const m of content.matchAll(/font-family\s*:\s*([^;{}]+);/g)) {
          const val = collapse(m[1]);
          if (!allowedCssValues.has(val)) {
            violations.push(
              `${rel}: hardcoded font-family "${val}" — use var(--fn-font-sans), var(--fn-font-mono), or inherit`,
            );
          }
        }
      } else {
        for (const m of content.matchAll(/fontFamily\s*:\s*([^,\n}]+)/g)) {
          const val = collapse(m[1]);
          if (!allowedTsValues.has(val)) {
            violations.push(
              `${rel}: hardcoded fontFamily ${val} — use "var(--fn-font-sans)", "var(--fn-font-mono)", or FONT_STACK_SANS/FONT_STACK_MONO from src/styles/fontStacks.ts`,
            );
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
