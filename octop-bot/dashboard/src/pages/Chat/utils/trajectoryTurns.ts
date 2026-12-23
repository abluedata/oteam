import type { TFunction } from "i18next";
import type { TrajectoryEvent } from "../../../api/modules/trajectory";

/** A manual continuation has a new execution id but no new user message. */
export function trajectoryTurnGroups(events: readonly TrajectoryEvent[]) {
  const roots = new Map<string, string>();
  for (const event of events) {
    if (event.kind !== "turn" || !event.turn_id) continue;
    const previous = event.payload.resume_of_turn_id;
    if (typeof previous === "string" && previous) {
      roots.set(event.turn_id, roots.get(previous) ?? previous);
    }
  }
  return (event?: TrajectoryEvent) =>
    event?.turn_id ? roots.get(event.turn_id) ?? event.turn_id : null;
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
