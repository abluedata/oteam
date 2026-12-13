const SERVER_URL_KEY = "oteam.android.serverUrl";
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
} {
  const text = raw.trim();
  if (!text) return {};
  try {
    if (/^https?:\/\//i.test(text)) {
      const url = new URL(text);
      const hashCode = url.hash
        .replace(/^#/, "")
        .toUpperCase()
        .replace(/[^A-Z2-9]/g, "")
        .slice(0, 12);
      return {
        serverUrl: url.origin,
        code: hashCode || undefined,
      };
    }
  } catch {
    // fall through to plain code extraction
  }
  const plain = text
    .toUpperCase()
    .replace(/[^A-Z2-9]/g, "")
    .slice(0, 12);
  return { code: plain || undefined };
}
