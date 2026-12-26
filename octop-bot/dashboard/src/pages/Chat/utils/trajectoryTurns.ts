import type { TFunction } from "i18next";
import type { TrajectoryEvent } from "../../../api/modules/trajectory";

/** A manual continuation has a new execution id but no new user message. */
export function trajectoryTurnGroups(events: readonly TrajectoryEvent[]) {
  const roots = new Map<string, string>();
  const groups = new Map<string, string | null>();
  let current: string | null = null;
  let legacy: string | null = null;
  for (const event of events) {
    const id = event.turn_id;
    // A page can begin mid-turn, before its user row has been loaded.
    const visibleTail =
      current === null && (event.kind === "assistant" || event.kind === "tool");
    if (event.kind === "user" || visibleTail) {
      current = id || `event:${event.event_id}`;
      // Older rows used a per-thread sequence, or had no execution id.
      legacy =
        !id || id.startsWith(`${event.thread_id}:turn:`) ? current : null;
    } else if (id) {
      if (event.kind === "turn") {
        const previous = event.payload.resume_of_turn_id;
        if (typeof previous === "string" && previous) {
          roots.set(id, roots.get(previous) ?? previous);
        } else if (legacy) {
          roots.set(id, legacy);
        }
        legacy = null;
      }
      current = roots.get(id) ?? id;
    }
    groups.set(event.event_id, current);
  }
  return (event?: TrajectoryEvent) =>
    event ? groups.get(event.event_id) ?? null : null;
}

export function trajectoryTurnStatus(
  event: TrajectoryEvent,
  t: TFunction,
): string {
  const result = event.payload;
  switch (result.status ?? event.summary) {
    case "running": {
      const phase = result.phase;
      if (phase === "waiting_approval")
        return t("chat.publishTask.waitingApproval");
      if (phase === "waiting" || phase === "resuming") {
        return t(`chat.turn.${phase}`, {
          current: Number(result.resume_count) + (phase === "waiting" ? 1 : 0),
          max: result.max_attempts,
          seconds: Math.ceil(Number(result.retry_after ?? 0)),
        });
      }
      return t("common.running");
    }
    case "done":
      return t("chat.trajectoryInspectorCompleted");
    case "aborted":
      return t("chat.turn.aborted");
    case "failed":
      return (
        t("chat.turn.failed") +
        (result.provider_status ? ` (HTTP ${result.provider_status})` : "")
      );
    case "limit_reached":
      return (
        t("chat.turn.limit_reached") +
        (result.recursion_limit ? ` (${result.recursion_limit})` : "")
      );
    default:
      return event.summary;
  }
}
