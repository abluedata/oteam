import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  partitionUserPendingItems,
  resolvePreferredTeamId,
  writeStoredActiveTeamId,
} from "./pages/OctopBot/aiTeamUtils";

const SRC_ROOT = path.resolve(__dirname);

function walkSourceFiles(dir: string, exts: Set<string>): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkSourceFiles(full, exts));
    } else if (
      exts.has(path.extname(entry.name)) &&
      !/\.test\.[tj]sx?$/.test(entry.name)
    ) {
      out.push(full);
    }
  }
  return out;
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
});
