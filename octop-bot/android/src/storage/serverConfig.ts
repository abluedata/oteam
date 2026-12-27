import { parsePhoneLink } from "@dashboard/api/modules/remote/cloud";
const SERVER_URL_KEY = "oteam.android.serverUrl";
export const relayOrigin = "https://oteam.ablue.top";
const OFFICIAL_SERVER_URL = "https://ablue.top";

export const DEFAULT_SERVER_URL = normalizeServerUrl(
  import.meta.env.VITE_OTEAM_SERVER_URL || OFFICIAL_SERVER_URL,
);

export function readServerUrl(): string {
  try {
    const saved = localStorage.getItem(SERVER_URL_KEY)?.trim();
    if (saved) return normalizeServerUrl(saved);
  } catch {
    // ignore storage restrictions
  }
  if (
    typeof window !== "undefined" &&
    /^https?:\/\//i.test(window.location.origin) &&
    window.location.origin !== relayOrigin &&
    !window.location.hostname.includes("localhost")
  ) {
    return normalizeServerUrl(window.location.origin);
  }
  return DEFAULT_SERVER_URL;
}

export function saveServerUrl(raw: string): string {
  const normalized = normalizeServerUrl(raw);
  try {
    if (normalized && normalized !== DEFAULT_SERVER_URL) {
      localStorage.setItem(SERVER_URL_KEY, normalized);
    } else {
      localStorage.removeItem(SERVER_URL_KEY);
    }
  } catch {
    // ignore storage restrictions
  }
  return normalized || DEFAULT_SERVER_URL;
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (/^(https?|wss?):\/\//i.test(trimmed)) {
    return trimmed.replace(/^ws:/i, "http:").replace(/^wss:/i, "https:");
  }
  return `http://${trimmed}`;
}

export function buildRemoteWsUrl(serverUrl: string): string | undefined {
  const normalized = normalizeServerUrl(serverUrl);
  if (!normalized) return undefined;
  const wsBase = normalized
    .replace(/^https:\/\//i, "wss://")
    .replace(/^http:\/\//i, "ws://");
  if (wsBase.endsWith("/api/remote/connect")) return wsBase;
  return `${wsBase}/api/remote/connect`;
}

export function parseInviteInput(raw: string): {
  serverUrl?: string;
  code?: string;
  route?: string;
} {
  const text = raw.trim();
  if (/^[A-Z2-9]{0,12}$/i.test(text)) return { code: text.toUpperCase() };
  try {
    const url = new URL(text);
    if (url.username || url.password || url.search || url.pathname !== "/phone")
      return {};
    if (url.origin === relayOrigin) {
      const link = parsePhoneLink(url.hash.slice(1));
      return link ? { ...link, serverUrl: relayOrigin } : {};
    }
    if (url.protocol === "https:" && /^#[A-Z2-9]{12}$/.test(url.hash))
      return { serverUrl: url.origin, code: url.hash.slice(1) };
  } catch {
    // A partial URL is not a short invitation code.
  }
  return {};
}
