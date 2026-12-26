import type { LocalSessionProvider } from "../../api/modules/localSessions";
import { parseApiError } from "../../utils/apiError";

/** Codex can reject resume before HTTP acceptance or later over the turn stream. */
export function isCodexWriterConflict(
  sessionKey: string | null,
  error: unknown,
  provider?: LocalSessionProvider | null,
) {
  const isCodex = provider
    ? provider === "codex"
    : Boolean(sessionKey?.startsWith("codex:"));
  if (!isCodex) return false;
  const parsed = parseApiError(error);
  const text =
    typeof error === "string"
      ? error
      : error instanceof Error
      ? error.message
      : "";
  return /already has an active writer/i.test(
    [parsed?.details?.reason, parsed?.message, text].join(" "),
  );
}
