/** Built-in execution engines. User-defined ACP runners are a separate catalog. */
export const externalAgentLabels = {
  antigravity: "Antigravity",
  codex: "Codex",
  pi: "Pi",
} as const;

export type ExternalAgentId = keyof typeof externalAgentLabels;
export const externalAgentIds = Object.keys(
  externalAgentLabels,
) as ExternalAgentId[];

export function isExternalAgentId(value: unknown): value is ExternalAgentId {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(externalAgentLabels, value)
  );
}
