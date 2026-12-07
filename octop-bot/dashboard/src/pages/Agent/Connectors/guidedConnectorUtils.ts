export type GuidedConnectorKind = "weknora";

export function isGuidedConnector(
  kind: string | undefined,
): kind is GuidedConnectorKind {
  return kind === "weknora";
}

export function extractHttpUrl(text: string): string | null {
  const match = text.trim().match(/https?:\/\/[^\s<>"']+/i);
  if (!match) return null;
  return match[0].replace(/[),.;，。；）]+$/u, "");
}

export function consoleUrlFromServiceUrl(
  kind: GuidedConnectorKind,
  value: string,
): string | null {
  try {
    const url = new URL(value.trim());
    if (!["http:", "https:"].includes(url.protocol)) return null;
    if (
      kind === "weknora" &&
      ["127.0.0.1", "localhost"].includes(url.hostname) &&
      url.port === "8080"
    ) {
      return `${url.protocol}//${url.hostname}`;
    }
    return url.origin;
  } catch {
    return null;
  }
}
