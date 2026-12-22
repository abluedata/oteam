import { parseApiError } from "../../utils/apiError";

/** Codex can reject resume before HTTP acceptance or later over the turn stream. */
export function isCodexWriterConflict(
  sessionKey: string | null,
  error: unknown,
) {
  if (!sessionKey?.startsWith("codex:")) return false;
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
