import { getApiUrl } from "./config";

/**
 * Lightweight bootstrap probe for ``GET /api/setup/status`` without importing
 * ``request.ts`` (keeps ``i18n.ts`` initialization free of circular imports).
 */
export async function probeSetupRequired(): Promise<boolean> {
  try {
    const res = await fetch(getApiUrl("/setup/status"));
    if (!res.ok) return true;
    const body = (await res.json()) as { setup_required?: boolean };
    return body.setup_required === true;
  } catch {
    return true;
  }
}
