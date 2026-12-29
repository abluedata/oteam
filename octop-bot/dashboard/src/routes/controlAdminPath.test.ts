import { describe, expect, it } from "vitest";
import {
  ADVANCED_TAB_PERMISSIONS,
  canAccessPath,
  firstAccessibleBotSpacePath,
  firstAccessibleNavPath,
  NAV_PERMISSIONS,
  pathPermissionKeys,
  PERM,
  resolveLandingPath,
  routeNeedsPermission,
} from "../utils/permissions";
import { isWorkbenchPath, resolveSelectedKey, routeConfigs } from "./index";

describe("pathPermissionKeys", () => {
  it("matches workbench and legacy aliases", () => {
    expect(isWorkbenchPath("/workbench")).toBe(true);
    expect(pathPermissionKeys("/workbench")).toEqual([...PERM.workbench]);
    expect(pathPermissionKeys("/workbench/terminal")).toEqual([
      ...PERM.terminal,
    ]);
    expect(pathPermissionKeys("/workbench/browser")).toEqual([...PERM.browser]);
    expect(pathPermissionKeys("/workbench/cloud")).toEqual([...PERM.cloud]);
    expect(pathPermissionKeys("/terminal")).toEqual([...PERM.terminal]);
    expect(pathPermissionKeys("/remote-browser")).toEqual([...PERM.browser]);
  });

  it("matches remote desktop hub tabs and acp", () => {
    expect(pathPermissionKeys("/remote-desktop")).toEqual([
      "desktop",
      "mobile",
    ]);
    expect(pathPermissionKeys("/remote-desktop/desktop")).toEqual([
      ...PERM.desktop,
    ]);
    expect(pathPermissionKeys("/remote-desktop/phone")).toEqual([
      ...PERM.mobile,
    ]);
    expect(pathPermissionKeys("/remote-phone")).toEqual([...PERM.mobile]);
    expect(pathPermissionKeys("/acp")).toBe("admin");
  });

  it("keeps sso on users page, not advanced", () => {
    expect(pathPermissionKeys("/admin/users")).toEqual([...PERM.usersPage]);
    expect(pathPermissionKeys("/admin/advanced")).toEqual([
      ...PERM.advancedPage,
    ]);
    expect([...PERM.advancedPage]).not.toContain("sso");
    expect(NAV_PERMISSIONS["admin-users"]).toEqual(PERM.usersPage);
    expect(NAV_PERMISSIONS["admin-advanced"]).toEqual(PERM.advancedPage);
    expect(ADVANCED_TAB_PERMISSIONS.captcha).toBe("captcha");
    expect("bridge" in ADVANCED_TAB_PERMISSIONS).toBe(false);
    expect(pathPermissionKeys("/bridge")).toEqual([...PERM.bridge]);
    expect(NAV_PERMISSIONS.bridge).toEqual(PERM.bridge);
    expect([...PERM.advancedPage]).toContain("captcha");
  });

  it("keeps voice and search on models page, not advanced", () => {
    expect(pathPermissionKeys("/admin/models")).toEqual([...PERM.modelsPage]);
    expect(pathPermissionKeys("/admin/voice")).toEqual([...PERM.modelsPage]);
    expect([...PERM.modelsPage]).toContain("voice");
    expect([...PERM.modelsPage]).toContain("search");
    expect([...PERM.advancedPage]).not.toContain("voice");
    expect([...PERM.advancedPage]).not.toContain("search");
    expect(NAV_PERMISSIONS.models).toEqual(PERM.modelsPage);
  });

  it("keeps redirect-only aliases open so target routes enforce permissions", () => {
    expect(pathPermissionKeys("/personalization/acp")).toBeNull();
    expect(pathPermissionKeys("/octop-bot/settings")).toBeNull();
  });

  it("gates cloud collab behind the bridge permission", () => {
    expect(pathPermissionKeys("/bridge")).toEqual(["bridge"]);
    expect(pathPermissionKeys("/bridge/settings")).toEqual(["bridge"]);
  });

  it("gates chat and team workspace directory-tree pages individually", () => {
    expect(pathPermissionKeys("/chat")).toEqual([...PERM.chat]);
    expect(pathPermissionKeys("/chat/agent-1/thread-2")).toEqual([
      ...PERM.chat,
    ]);
    expect(pathPermissionKeys("/chat/groups/g-free-1")).toEqual([...PERM.chat]);
    expect(pathPermissionKeys("/sessions")).toEqual([...PERM.octopBotGroups]);
    expect(pathPermissionKeys("/sessions/agent-1")).toEqual([
      ...PERM.octopBotGroups,
    ]);
    expect(pathPermissionKeys("/apps")).toEqual([...PERM.octopBotGroups]);
    expect(pathPermissionKeys("/apps/app_123")).toEqual([
      ...PERM.octopBotGroups,
    ]);
    expect(NAV_PERMISSIONS.apps).toEqual(PERM.octopBotGroups);
    expect(routeNeedsPermission("/apps")).toBe(true);
    expect(routeNeedsPermission("/apps/:appId")).toBe(true);
    expect(resolveSelectedKey("/apps")).toBe("apps");
    expect(resolveSelectedKey("/apps/app_123")).toBe("apps");
    expect(pathPermissionKeys("/octop-bot")).toEqual([...PERM.octopBot]);
    expect(pathPermissionKeys("/octop-bot/groups/g1")).toEqual([
      ...PERM.octopBotGroups,
    ]);
    expect(pathPermissionKeys("/OCTOP-BOT/MY-AI/")).toEqual([...PERM.chat]);
    expect(pathPermissionKeys("/CHAT/")).toEqual([...PERM.chat]);
    expect(pathPermissionKeys("/octop-bot/my-ai")).toEqual([...PERM.chat]);
    expect(pathPermissionKeys("/octop-bot/bots/agent-1")).toEqual([
      ...PERM.chat,
    ]);
    expect(pathPermissionKeys("/octop-bot/experiences")).toEqual([
      ...PERM.octopBotExp,
    ]);
    expect(pathPermissionKeys("/experts")).toEqual([...PERM.experts]);
    expect(pathPermissionKeys("/team-tasks")).toEqual([...PERM.octopBot]);
    expect(pathPermissionKeys("/team-tasks/g1")).toEqual([...PERM.octopBot]);
    expect(routeNeedsPermission("/team-tasks/:groupId")).toBe(true);
    expect(pathPermissionKeys("/tasks")).toEqual([...PERM.tasks]);
    expect(pathPermissionKeys("/token-usage")).toEqual([...PERM.tokenUsage]);
    expect(routeNeedsPermission("/chat")).toBe(true);
    expect(routeNeedsPermission("/chat/:agentId/:threadId")).toBe(true);
    expect(routeNeedsPermission("/chat/groups/:groupId")).toBe(true);
    expect(routeNeedsPermission("/octop-bot")).toBe(true);
    expect(routeNeedsPermission("/octop-bot/my-ai")).toBe(true);
    expect(routeNeedsPermission("/octop-bot/experiences")).toBe(true);
    expect(routeNeedsPermission("/octop-bot/bots/:agentId/:threadId?")).toBe(
      true,
    );

    const teamOnlyUser = { role: "user", permissions: ["octop_bot"] };
    expect(canAccessPath(teamOnlyUser, "/octop-bot")).toBe(true);
    expect(canAccessPath(teamOnlyUser, "/chat")).toBe(false);
    expect(canAccessPath(teamOnlyUser, "/octop-bot/my-ai")).toBe(false);
    expect(canAccessPath(teamOnlyUser, "/octop-bot/experiences")).toBe(false);
    expect(firstAccessibleNavPath(teamOnlyUser)).toBe("/octop-bot");
    expect(resolveLandingPath(teamOnlyUser, "/chat")).toBe("/octop-bot");

    const legacyMyAiUser = { role: "user", permissions: ["octop_bot_myai"] };
    expect(canAccessPath(legacyMyAiUser, "/chat")).toBe(true);
    expect(canAccessPath(legacyMyAiUser, "/chat/groups/g1")).toBe(true);
    expect(canAccessPath(legacyMyAiUser, "/octop-bot")).toBe(false);
    expect(firstAccessibleNavPath(legacyMyAiUser)).toBe("/chat");

    const mobileAndUsersHolder = {
      role: "user",
      permissions: ["mobile", "users"],
    };
    expect(firstAccessibleNavPath(mobileAndUsersHolder)).toBe("/admin/users");
    expect(
      firstAccessibleNavPath(mobileAndUsersHolder, { mobileEnabled: true }),
    ).toBe("/remote-desktop/phone");
    expect(firstAccessibleBotSpacePath(mobileAndUsersHolder)).toBeNull();
    expect(
      firstAccessibleBotSpacePath({
        role: "user",
        permissions: ["octop_bot_exp"],
      }),
    ).toBe("/octop-bot/experiences");
    expect(
      firstAccessibleBotSpacePath({
        role: "user",
        permissions: ["octop_bot_myai", "octop_bot_exp"],
      }),
    ).toBe("/octop-bot/bots");
  });

  it("gates settings modules", () => {
    expect(pathPermissionKeys("/connectors")).toEqual([...PERM.connectors]);
    expect(pathPermissionKeys("/skill-packages")).toEqual([
      ...PERM.skillPackages,
    ]);
    expect(pathPermissionKeys("/personalization/skills")).toEqual([
      "skills",
      "skill_builtin",
      "skill_market",
    ]);
    expect(pathPermissionKeys("/personalization/channels")).toEqual([
      ...PERM.channels,
    ]);
    expect(pathPermissionKeys("/personalization/tools")).toEqual([
      ...PERM.tools,
    ]);
    expect(pathPermissionKeys("/personalization/plugins")).toEqual([
      ...PERM.agentPlugins,
    ]);
    expect(pathPermissionKeys("/personalization/memory")).toEqual([
      ...PERM.memory,
    ]);
    expect(pathPermissionKeys("/memory")).toEqual([...PERM.memory]);
    expect(NAV_PERMISSIONS.personalization).toEqual(PERM.personalization);
    expect(pathPermissionKeys("/knowledge-bases")).toEqual([
      ...PERM.knowledgeBasesPage,
    ]);
    expect([...PERM.advancedPage]).not.toContain("knowledge_settings");
  });

  it("canAccessPath respects holder permissions", () => {
    const user = { role: "user", permissions: ["desktop"] };
    expect(canAccessPath(user, "/remote-desktop")).toBe(true);
    expect(canAccessPath(user, "/remote-desktop/desktop")).toBe(true);
    expect(canAccessPath(user, "/remote-desktop/phone")).toBe(false);
    expect(
      canAccessPath(
        { role: "user", permissions: ["mobile"] },
        "/remote-desktop/phone",
      ),
    ).toBe(true);
    expect(canAccessPath(user, "/admin/users")).toBe(false);
    expect(canAccessPath({ role: "admin", permissions: [] }, "/acp")).toBe(
      true,
    );
    expect(
      canAccessPath(
        { role: "user", permissions: ["knowledge_bases"] },
        "/knowledge-bases",
      ),
    ).toBe(true);
    expect(
      canAccessPath(
        { role: "user", permissions: ["knowledge_settings"] },
        "/knowledge-bases",
      ),
    ).toBe(true);
    expect(
      canAccessPath(
        { role: "user", permissions: ["knowledge_bases"] },
        "/admin/advanced",
      ),
    ).toBe(false);
  });
});

describe("unknown dashboard paths", () => {
  it("do not highlight a sidebar item", () => {
    expect(resolveSelectedKey("/does-not-exist")).toBe("");
  });

  it("are caught by the not-found route", () => {
    expect(routeConfigs.some((rc) => rc.path === "*")).toBe(true);
  });
});
