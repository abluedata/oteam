import { routerBasename } from "./publicUrl";

type LocationLike = Pick<Location, "protocol" | "origin">;

/**
 * Resolve the default URL shown in the embedded browser address bar and used
 * when launching a fresh browser session.
 *
 * Follows the site currently hosting the dashboard (including any configured
 * subpath such as ``/octop``) so local development defaults to
 * ``http://localhost:5173`` and server deployments default to their own URL.
 * Non-HTTP(S) origins (for example the Electron desktop shell's ``octop://``
 * scheme or SSR) return ``""`` instead of an unnavigable URL.
 */
export function resolveDefaultBrowserUrl(
  loc: LocationLike | null = typeof window !== "undefined"
    ? window.location
    : null,
  basePath: string | undefined = routerBasename(),
): string {
  if (!loc) return "";
  const protocol = loc.protocol.toLowerCase();
  if (protocol !== "http:" && protocol !== "https:") return "";
  const origin = loc.origin?.trim();
  if (!origin || origin === "null") return "";
  const normalizedBase = basePath?.trim().replace(/\/+$/, "") || "";
  if (!normalizedBase || normalizedBase === "/") return origin;
  return `${origin}${
    normalizedBase.startsWith("/") ? normalizedBase : `/${normalizedBase}`
  }`;
}
