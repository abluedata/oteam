import type { TurnOutcome } from "../../../api/modules/octopThreads";
import type { SessionEvent } from "./chatStore";
import type { SessionStreamState } from "./sseHelpers";

export function hydrateTurnOutcome(
  state: SessionStreamState,
  result: TurnOutcome | null | undefined,
  turnActive: boolean,
) {
  if (
    state.isStreaming ||
    (state.activeTurnId && state.activeTurnId !== result?.id)
  )
    return;
  // A process exit can leave a stored running phase without a live stream.
  if (
    !turnActive &&
    result?.status === "running" &&
    result.phase !== "waiting_approval"
  ) {
    state.lastTurn = { ...result, phase: "unconfirmed", can_resume: false };
    return;
  }
  // A scope change can invalidate an otherwise resumable stored checkpoint.
  state.lastTurn =
    result?.can_resume && result.id === state.rejectedResumeId
      ? { ...result, can_resume: false }
      : result;
}

export function applyTurnOutcome(
  state: SessionStreamState,
  data: Record<string, unknown>,
  sessionId: string | undefined,
  emitSessionEvent: (event: SessionEvent) => void,
): boolean {
  const type = data.type;
  // Some sockets close at the error frame before turn.ended arrives.
  // Preserve the outcome and still let the normal error renderer run.
  if (
    (type === "turn.ended" || type === "error") &&
    data.last_turn &&
    typeof data.last_turn === "object"
  ) {
    const result = data.last_turn as TurnOutcome;
    if (state.activeTurnId && state.activeTurnId !== result.id) return true;
    state.lastTurn = result;
    if (sessionId && result.status !== "running")
      emitSessionEvent({ kind: "turnSettled", sessionId, lastTurn: result });
  }
  if (type === "model.retry" || type === "turn.retrying") {
    if (
      data.turn_id &&
      state.activeTurnId &&
      data.turn_id !== state.activeTurnId
    )
      return true;
    if (type === "turn.retrying")
      state.lastTurn = data as unknown as TurnOutcome;
    if (type === "model.retry" || data.phase === "waiting") {
      state.messages = state.messages.filter(
        (m) =>
          !(
            m.id === state.streamId &&
            m.role === "assistant" &&
            m.status === "streaming"
          ),
      );
      state.streamMsg = "";
      state.streamId = "";
      state.streamBlockType = "";
    }
    return true;
  }
  return false;
}
