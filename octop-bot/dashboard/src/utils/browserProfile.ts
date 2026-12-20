import { useSyncExternalStore } from "react";

type ChatBrowser = {
  agentId: string;
  threadId: string | null;
  pathname: string;
};
let privateChat: ChatBrowser | null = null;
const listeners = new Set<() => void>();

function subscribe(callback: () => void) {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

/** Only the mounted private conversation can bind the unified /chat route. */
export function bindPrivateChatBrowser(
  agentId: string,
  threadId: string | null,
) {
  const scope = { agentId, threadId, pathname: window.location.pathname };
  privateChat = scope;
  listeners.forEach((notify) => notify());
  return () => {
    if (privateChat !== scope) return;
    privateChat = null;
    listeners.forEach((notify) => notify());
  };
}

export function useBrowserProfile(userId?: number | null) {
  const botId = useSyncExternalStore(subscribe, currentBrowserBotId);
  return resolveBrowserProfile(userId, botId);
}

export function isBotBrowserTurn(agentId: string, threadId: string | null) {
  return (
    currentBrowserBotId() === agentId &&
    (!privateChat || privateChat.threadId === threadId)
  );
}

export function currentBrowserBotId(): string | null {
  if (typeof window === "undefined") return null;
  const { pathname, search } = window.location;
  if (privateChat?.pathname === pathname) return privateChat.agentId;
  const match = /\/octop-bot\/bots\/([^/]+)(?:\/|$)/.exec(pathname);
  if (match) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return null;
    }
  }
  return pathname.endsWith("/workbench/browser")
    ? new URLSearchParams(search).get("bot_id")
    : null;
}

export function scopedBrowserUrl(
  url: string,
  botId = currentBrowserBotId(),
): string {
  if (!botId) return url;
  const separator = url.includes("?") ? "&" : "?";
  return url + separator + new URLSearchParams({ bot_id: botId });
}

export function resolveBrowserProfile(
  userId?: number | null,
  botId = currentBrowserBotId(),
): string | null {
  if (userId == null || userId <= 0) return null;
  if (!botId) return `user-${userId}`;
  const bytes = new TextEncoder().encode(botId);
  const id = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `user-${userId}-bot-${id}`;
}
