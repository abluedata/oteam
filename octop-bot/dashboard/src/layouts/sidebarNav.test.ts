import { describe, expect, it, vi } from "vitest";
import {
  SIDEBAR_GROUPED_NAV_KEYS,
  SIDEBAR_NAV_KEYS,
  buildNavSections,
  isGroupedNavKey,
} from "./sidebarNav";
import type { OctopUser } from "../api/modules/auth";

const adminUser = {
  id: 1,
  username: "admin",
  role: "admin",
  permissions: ["*"],
} as OctopUser;

describe("sidebarNav", () => {
  it("marks catalog keys as grouped", () => {
    for (const key of SIDEBAR_GROUPED_NAV_KEYS) {
      expect(isGroupedNavKey(key)).toBe(true);
    }
    expect(isGroupedNavKey("chat")).toBe(false);
    expect(isGroupedNavKey("apps")).toBe(false);
    expect(isGroupedNavKey("experts")).toBe(false);
    expect(isGroupedNavKey("knowledge-bases")).toBe(true);
  });

  it("places grouped keys only under sections with groupKey", () => {
    const sections = buildNavSections(adminUser, { mobileEnabled: true });
    const flatKeys = new Set(
      sections
        .filter((s) => !s.groupKey)
        .flatMap((s) => s.items.map((i) => i.key)),
    );
    const groupedKeys = new Set(
      sections
        .filter((s) => s.groupKey)
        .flatMap((s) => s.items.map((i) => i.key)),
    );
    for (const key of groupedKeys) {
      expect(isGroupedNavKey(key)).toBe(true);
      expect(flatKeys.has(key)).toBe(false);
    }
    for (const key of flatKeys) {
      expect(isGroupedNavKey(key)).toBe(false);
    }
  });

  it("covers every catalog key from the desktop admin nav", ({
    onTestFinished,
  }) => {
    vi.stubGlobal("octopDesktop", { isDesktop: true });
    onTestFinished(() => vi.unstubAllGlobals());
    const keys = buildNavSections(adminUser, { mobileEnabled: true }).flatMap(
      (section) => section.items.map((item) => item.key),
    );
    expect(new Set(keys)).toEqual(new Set(SIDEBAR_NAV_KEYS));
    const grouped = buildNavSections(adminUser, { mobileEnabled: true }).filter(
      (section) => section.id,
    );
    expect(grouped.map((section) => section.id)).toEqual([
      "settings",
      "control",
      "admin",
    ]);
  });

  it("filters chat and team workspace items by user permissions", () => {
    const emptyUser = {
      id: 2,
      username: "empty",
      role: "user",
      permissions: [],
    } as OctopUser;
    expect(buildNavSections(emptyUser)).toEqual([]);

    const teamMember = {
      id: 3,
      username: "member",
      role: "user",
      permissions: ["octop_bot", "octop_bot_myai"],
    } as OctopUser;
    const keys = buildNavSections(teamMember).flatMap((section) =>
      section.items.map((item) => item.key),
    );
    // Legacy octop_bot_myai seamlessly grants the unified chat nav item
    expect(keys).toEqual([
      "chat",
      "sessions",
      "workspaces",
      "octop-bot",
      "apps",
    ]);
    expect(keys).not.toContain("octop-bot-exp");

    const tasksOnly = {
      id: 4,
      username: "tasks",
      role: "user",
      permissions: ["octop_bot"],
    } as OctopUser;
    const tasksKeys = buildNavSections(tasksOnly).flatMap((section) =>
      section.items.map((item) => item.key),
    );
    expect(tasksKeys).toEqual(["sessions", "workspaces", "octop-bot", "apps"]);
    expect(tasksKeys).not.toContain("chat");

    const adminSections = buildNavSections(adminUser, { mobileEnabled: true });
    const topKeys = adminSections[0]?.items.map((item) => item.key) ?? [];
    const settingsKeys =
      adminSections
        .find((section) => section.id === "settings")
        ?.items.map((item) => item.key) ?? [];
    expect(topKeys).toEqual([
      "chat",
      "sessions",
      "workspaces",
      "octop-bot",
      "apps",
      "experts",
    ]);
    expect(settingsKeys).toContain("knowledge-bases");
    expect(topKeys).not.toContain("knowledge-bases");
  });
});
