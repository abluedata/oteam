import { afterEach, describe, expect, it, vi } from "vitest";
import {
  botClientDestination,
  isWebTeamReturnPath,
  loginDestination,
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
  it("preserves normal dashboard login destinations", () => {
    rememberBotLoginPath("/octop-bot/settings");
    expect(loginDestination("/tasks")).toBe("/tasks");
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
