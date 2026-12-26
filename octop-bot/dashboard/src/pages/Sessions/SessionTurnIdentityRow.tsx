import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type {
  LocalSessionMessage,
  LocalSessionProvider,
} from "../../api/modules/localSessions";
import { ModelIcon } from "../../components/ModelIcon";
import { cleanModelName, providerDisplayLabel } from "./SessionProviderBadge";

export function formatDurationCompact(durationMs?: number | null): string {
  if (
    typeof durationMs !== "number" ||
    !Number.isFinite(durationMs) ||
    durationMs <= 0
  ) {
    return "";
  }
  const totalSec = Math.round(durationMs / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs > 0 ? `${mins}m${secs}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours}h${remMins}m` : `${hours}h`;
}

export function formatContextTokens(tokens?: number | null): string {
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens <= 0) {
    return "";
  }
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(1)}k`;
  }
  return String(tokens);
}

export function formatProcessSummary(
  msg: LocalSessionMessage,
  t: TFunction,
): string {
  const steps = msg.step_count ?? 0;
  const cmds = msg.command_count ?? 0;
  const tools = msg.tool_count ?? 0;
  if (steps > 0 || cmds > 0 || tools > 0) {
    const parts: string[] = [];
    if (steps > 0)
      parts.push(t("workspaceSessions.execution.steps", { count: steps }));
    const actions: string[] = [];
    if (cmds > 0)
      actions.push(t("workspaceSessions.execution.commands", { count: cmds }));
    if (tools > 0)
      actions.push(t("workspaceSessions.execution.tools", { count: tools }));
    if (actions.length > 0)
      parts.push(actions.join(t("workspaceSessions.execution.separator")));
    return parts.join(" · ");
  }
  if (msg.thinking) {
    return t("workspaceSessions.thinkingBlock", "思考过程");
  }
  return "";
}

export function TurnIdentityRow({
  provider,
  providerLabel,
  model,
  effort,
  timeText,
}: {
  provider: LocalSessionProvider;
  providerLabel?: string;
  model?: string;
  effort?: string;
  timeText?: string;
}) {
  const { t } = useTranslation();
  const label = providerDisplayLabel(provider, providerLabel);
  const cleanModel = cleanModelName(model);
  const cleanEffort = (effort || "").trim();
  const isUltra = cleanEffort.toLowerCase() === "ultra";
  const showLocalBadge = provider !== "oteam";
  const hasDistinctModel =
    Boolean(cleanModel) && cleanModel.toLowerCase() !== label.toLowerCase();

  return (
    <div
      data-testid="assistant-turn-identity"
      style={{
        display: "inline-flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 6,
        marginBottom: 4,
        color: "var(--fn-text-secondary)",
        fontSize: 12.5,
      }}
    >
      <ModelIcon model={provider} size={15} />
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
          fontWeight: 500,
          color: "var(--fn-text-primary)",
        }}
      >
        {label}
        {hasDistinctModel && (
          <>
            {" · "}
            <ModelIcon model={cleanModel} beside={provider} size={14} />
            {cleanModel}
          </>
        )}
      </span>
      {cleanEffort && (
        <>
          <span style={{ color: "var(--fn-text-tertiary)" }}> · </span>
          <span
            style={
              isUltra
                ? {
                    fontWeight: 600,
                    background:
                      "linear-gradient(90deg, #6366f1 0%, #c026d3 100%)",
                    WebkitBackgroundClip: "text",
                    WebkitTextFillColor: "transparent",
                  }
                : { color: "var(--fn-text-tertiary)" }
            }
          >
            {cleanEffort}
          </span>
        </>
      )}
      {showLocalBadge && (
        <span
          style={{
            fontSize: 11,
            lineHeight: "16px",
            padding: "1px 6px",
            borderRadius: 6,
            background: "var(--fn-bg-subtle)",
            color: "var(--fn-text-secondary)",
            border: "1px solid var(--fn-border-subtle, rgba(0,0,0,0.06))",
          }}
        >
          {t("workspaceSessions.localAccount")}
        </span>
      )}
      {timeText && (
        <span
          style={{
            fontSize: 11.5,
            color: "var(--fn-text-tertiary)",
            fontVariantNumeric: "tabular-nums",
            whiteSpace: "nowrap",
          }}
        >
          {timeText}
        </span>
      )}
    </div>
  );
}
