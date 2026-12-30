import { afterEach, describe, expect, it, vi } from "vitest";
import {
  botClientDestination,
  isWebTeamReturnPath,
  loginDestination,
  memberAppPath,
  rememberBotLoginPath,
  sanitizeInternalRedirect,
} from "./botClientRoute";

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
describe("standalone Bot navigation", () => {
  it.each([
    ["/chat/expert/previous", "/octop-bot/bots/expert/previous"],
    ["/chat/groups/free-1", "/octop-bot/groups/free-1"],
    ["/octop-bot/my-ai", "/octop-bot/bots"],
    ["/octop-bot/groups/team", "/octop-bot/groups/team"],
    ["/octop-bot/settings", "/octop-bot/settings"],
    ["/octop-bot/guide", "/octop-bot/guide"],
    ["/admin/users", "/octop-bot"],
    ["/invite", "/octop-bot"],
    ["//external.test", "/octop-bot"],
    ["/octop-bot/settings/admin", "/octop-bot"],
  ])("maps %s into the chat client", (url, expected) => {
    expect(botClientDestination(url)).toBe(expected);
  });
  it("only defers the welcome tour for a specific linked app", () => {
    const id = "app_01m123456789abcdefghjkmnpq";
    expect(memberAppPath("/apps", "")).toBeUndefined();
    expect(memberAppPath("/sessions", "?apps=1")).toBeUndefined();
    expect(memberAppPath("/chat", `?apps=${id}`)).toBeUndefined();
    expect(memberAppPath(`/apps/${id}/`, "")).toBe(`/apps/${id}`);
    expect(memberAppPath("/sessions", `?apps=${id}`)).toBe(
      `/sessions?apps=${id}`,
    );
  });
  it("preserves normal dashboard login destinations", () => {
    rememberBotLoginPath("/octop-bot/settings");
    expect(loginDestination("/tasks")).toBe("/tasks");
  });
  it("remembers just a shared application through sign-in and consumes it once", () => {
    const app = "app_01m123456789abcdefghjkmnpq";
    rememberBotLoginPath("/sessions", `?apps=${app}&campaign=mail`);
    expect(loginDestination("/chat", false)).toBe(`/sessions?apps=${app}`);
    expect(loginDestination()).toBe(`/sessions?apps=${app}`);
    expect(loginDestination()).toBe("/chat");
    for (const path of ["/apps", `/apps/${app}`]) {
      rememberBotLoginPath(path, "?mode=draft");
      expect(loginDestination()).toBe(path);
    }
  });

  it("never treats other session parameters or arbitrary app paths as login destinations", () => {
    const app = "app_01m123456789abcdefghjkmnpq";
    for (const search of [
      "?apps=1",
      "?apps=../settings",
      "?apps=app_short",
      "?apps=//other.test",
      `?apps=${app}&apps=${app}`,
      `?apps=${app}%0A`,
      `?apps=${app}%2Fa`,
    ]) {
      rememberBotLoginPath("/sessions", search);
      expect(loginDestination()).toBe("/chat");
    }
    for (const path of [
      "/sessions",
      "/apps/other",
      `/apps/${app}/draft`,
      `/sessions?apps=${app}&other=1`,
      `/sessions?apps=${app}#details`,
    ]) {
      expect(isWebTeamReturnPath(path)).toBe(false);
    }
  });
  it("preserves web team-task paths across login and OAuth peek, then consumes once", () => {
    rememberBotLoginPath("/octop-bot/groups/group_kb_123");
    expect(loginDestination("/chat", false)).toBe(
      "/octop-bot/groups/group_kb_123",
    );
    expect(loginDestination()).toBe("/octop-bot/groups/group_kb_123");
    expect(loginDestination()).toBe("/chat");
  });
  it.each(["/workspaces", "/workspaces/default", "/workspaces/code_ai_team"])(
    "returns to %s after login exactly once",
    (path) => {
      rememberBotLoginPath(path);
      expect(loginDestination("/chat", false)).toBe(path);
      expect(loginDestination()).toBe(path);
      expect(loginDestination()).toBe("/chat");
    },
  );
  it.each([
    "//workspaces",
    "/workspaces/a/b",
    "/workspaces/..",
    "/workspaces/%2e%2e",
    "/workspaces/a?url=other",
  ])("does not store the invalid workspace path %s", (path) => {
    rememberBotLoginPath(path);
    expect(loginDestination()).toBe("/chat");
  });
  it("rejects external or disallowed web return paths", () => {
    expect(isWebTeamReturnPath("/octop-bot")).toBe(true);
    expect(isWebTeamReturnPath("/octop-bot/groups/g-1")).toBe(true);
    expect(isWebTeamReturnPath("/octop-bot/my-ai")).toBe(true);
    expect(isWebTeamReturnPath("/octop-bot/experiences")).toBe(true);
    expect(isWebTeamReturnPath("//evil.example/octop-bot")).toBe(false);
    expect(isWebTeamReturnPath("/octop-bot/groups/a/b")).toBe(false);
    expect(isWebTeamReturnPath("/octop-bot/settings")).toBe(false);
    sessionStorage.setItem("octop.bot.login-return", "//evil.example");
    expect(loginDestination()).toBe("/chat");
  });
  it("sanitizes fallback redirects against control chars and external origins", () => {
    expect(sanitizeInternalRedirect("/octop-bot/groups/g-1")).toBe(
      "/octop-bot/groups/g-1",
    );
    expect(sanitizeInternalRedirect("/\tevil.example")).toBe("/chat");
    expect(sanitizeInternalRedirect("/\n/evil.example")).toBe("/chat");
    expect(sanitizeInternalRedirect("//evil.example/path")).toBe("/chat");
    expect(sanitizeInternalRedirect("https://evil.example/path")).toBe("/chat");
    expect(sanitizeInternalRedirect("/\\evil.example")).toBe("/chat");
    expect(loginDestination("/\t/evil.example")).toBe("/chat");
    expect(loginDestination("https://evil.example")).toBe("/chat");
  });
});
