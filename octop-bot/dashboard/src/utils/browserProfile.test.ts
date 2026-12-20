import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  bindPrivateChatBrowser,
  currentBrowserBotId,
  isBotBrowserTurn,
  resolveBrowserProfile,
  scopedBrowserUrl,
  useBrowserProfile,
} from "./browserProfile";

describe("private assistant browser", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("does not infer the assistant from a chat URL, thread ID or name", () => {
    window.history.replaceState(null, "", "/chat/main/t?bot_id=main");
    expect(currentBrowserBotId()).toBeNull();
    expect(scopedBrowserUrl("/browser")).toBe("/browser");
    expect(resolveBrowserProfile(1)).toBe("user-1");
  });

  it("scopes profile, API requests and turns to the verified private chat", () => {
    window.history.replaceState(null, "", "/chat/chief/owned");
    const { result } = renderHook(() => useBrowserProfile(23));
    let unbind!: () => void;
    act(() => {
      unbind = bindPrivateChatBrowser("chief", "owned");
    });
    try {
      expect(result.current).toBe("user-23-bot-6368696566");
      expect(scopedBrowserUrl("/browser?mode=1")).toBe(
        "/browser?mode=1&bot_id=chief",
      );
      expect(isBotBrowserTurn("chief", "owned")).toBe(true);
      expect(isBotBrowserTurn("chief", "other")).toBe(false);
      expect(isBotBrowserTurn("main", "owned")).toBe(false);
      window.history.replaceState(null, "", "/chat/groups/other");
      expect(currentBrowserBotId()).toBeNull();
    } finally {
      act(() => unbind());
    }
    expect(result.current).toBe("user-23");
  });

  it("preserves the scoped browser on the separate workbench", () => {
    window.history.replaceState(null, "", "/workbench/browser?bot_id=chief");
    expect(currentBrowserBotId()).toBe("chief");
  });
});
