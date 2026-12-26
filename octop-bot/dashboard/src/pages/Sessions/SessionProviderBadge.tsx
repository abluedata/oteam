import { externalAgentLabels } from "../../api/modules/externalAgents";
import type {
  LocalSessionProvider,
  LocalSessionStatus,
} from "../../api/modules/localSessions";

export const LOCAL_SESSION_STATUS_COLOR: Record<LocalSessionStatus, string> = {
  running: "success",
  idle: "processing",
  stopped: "default",
};

const PROVIDER_LABELS: Record<LocalSessionProvider, string> = {
  ...externalAgentLabels,
  claude_code: "Claude Code",
  oteam: "Oteam",
};

const GENERIC_MODEL_PLACEHOLDERS = new Set([
  "openai",
  "anthropic",
  "google",
  "oteam",
]);

export function providerDisplayLabel(
  provider: LocalSessionProvider,
  explicit?: string | null,
): string {
  return (explicit || "").trim() || PROVIDER_LABELS[provider] || "Oteam";
}

export function cleanModelName(model?: string | null): string {
  const trimmed = (model || "").trim();
  if (!trimmed || GENERIC_MODEL_PLACEHOLDERS.has(trimmed.toLowerCase())) {
    return "";
  }
  return trimmed;
}

export function formatTurnIdentity(
  provider: LocalSessionProvider,
  providerLabel?: string | null,
  model?: string | null,
  effort?: string | null,
): string {
  const parts: string[] = [];
  const label = providerDisplayLabel(provider, providerLabel);
  const cleanModel = cleanModelName(model);
  const cleanEffort = (effort || "").trim();
  parts.push(label);
  if (cleanModel && cleanModel.toLowerCase() !== label.toLowerCase()) {
    parts.push(cleanModel);
  }
  if (cleanEffort) {
    parts.push(cleanEffort);
  }
  return parts.join(" · ");
}

export function formatRelativeAge(updatedAt: number | null): string {
  if (!updatedAt) return "";
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000) - updatedAt);
  if (diffSec < 60) return "<1m";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}
