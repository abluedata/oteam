export const BOT_HOME = "/octop-bot";
export const BOT_SETTINGS = BOT_HOME + "/settings";
export const BOT_GUIDE = BOT_HOME + "/guide";

export function botGuideSeenKey(userId: number) {
  return `octop.bot.guide.seen.${userId}`;
}

export function botClientDestination(path: string): string {
  if (
    /^\/octop-bot(?:\/my-ai|\/experiences|\/settings|\/guide|\/bots(?:\/[^/?#\\]+(?:\/[^/?#\\]+)?)?|\/groups\/[^/?#\\]+)?\/?$/i.test(
      path,
    )
  ) {
    const cleaned = path.replace(/\/+$/, "") || BOT_HOME;
    return cleaned === "/octop-bot/my-ai" ? "/octop-bot/bots" : cleaned;
  }
  const chatGroup = /^\/chat\/groups\/([^/?#\\]+)\/?$/i.exec(path);
  if (chatGroup) return BOT_HOME + "/groups/" + chatGroup[1];
  const chat = /^\/chat\/([^/?#\\]+)(?:\/([^/?#\\]+))?\/?$/i.exec(path);
  if (chat)
    return BOT_HOME + "/bots/" + chat[1] + (chat[2] ? "/" + chat[2] : "");
  return BOT_HOME;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

const appLink = /^\/(?:apps\/|sessions\?apps=)app_[0-9a-z]{26}$/;

/** Only the member's app id should survive login, never other session parameters. */
export function memberAppPath(pathname: string, search: string) {
  let path = pathname.replace(/\/$/, "");
  if (path === "/sessions") {
    const apps = new URLSearchParams(search).getAll("apps");
    if (apps.length !== 1) return;
    path = `/sessions?apps=${apps[0]}`;
  }
  if (appLink.test(path)) return path;
}

/** Allowed team, workspace and application routes across web login / session expiry. */
export function isWebTeamReturnPath(path: string): boolean {
  if (hasControlChars(path)) return false;
  return (
    /^\/octop-bot(?:\/(?:groups\/[^/?#\\]+|my-ai|experiences|bots(?:\/[^/?#\\]+(?:\/[^/?#\\]+)?)?))?\/?$/.test(
      path,
    ) ||
    /^\/chat\/groups\/[^/?#\\]+\/?$/.test(path) ||
    /^\/workspaces(?:\/[A-Za-z0-9_-]+)?\/?$/.test(path) ||
    /^\/apps\/?$/.test(path) ||
    appLink.test(path)
  );
}

/** Validate an in-app relative redirect path (same-origin, no control chars or protocol tricks). */
export function sanitizeInternalRedirect(
  path: string | null | undefined,
  fallback = "/chat",
): string {
  if (!path || typeof path !== "string") return fallback;
  if (hasControlChars(path)) return fallback;
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("\\") ||
    path.includes("://") ||
    /^\/?[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path)
  ) {
    return fallback;
  }
  try {
    const parsed = new URL(path, "https://octop.local");
    if (parsed.origin !== "https://octop.local") return fallback;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

const RETURN_KEY = "octop.bot.login-return";
export function rememberBotLoginPath(path: string, search = "") {
  const destination = memberAppPath(path, search) ?? path;
  if (isWebTeamReturnPath(destination))
    sessionStorage.setItem(RETURN_KEY, destination);
}

export function loginDestination(fallback = "/chat", consume = true): string {
  const saved = sessionStorage.getItem(RETURN_KEY);
  if (consume) sessionStorage.removeItem(RETURN_KEY);
  const safeFallback = sanitizeInternalRedirect(fallback, "/chat");
  if (saved && isWebTeamReturnPath(saved)) {
    return saved;
  }
  return safeFallback;
}
