import type { ChatMessage } from "../hooks/useChat";

export interface MessageGroup {
  isGroup: boolean;
  messages: ChatMessage[];
}

/** Roles that belong to an assistant ReAct turn (must not split the group). */
function isAssistantTurnRole(role: string): boolean {
  return role === "assistant" || role === "tool";
}

export function messageSpeakerId(message: ChatMessage): string {
  return (message.speakerAgentId || "").trim();
}

/** Speakers match when ids are equal. Empty ids match each other (1:1).
 *
 * In a 1:1 room, unlabeled tokens are the host — alias them to ``hostAgentId``.
 * Team rooms stamp every frame; do not alias there or two live streams merge.
 */
export function sameStreamingSpeaker(
  currentSpeakerId: string | undefined,
  incomingSpeakerId: string | undefined,
  hostAgentId?: string,
  teamRoom = false,
): boolean {
  const current = (currentSpeakerId || "").trim();
  const incoming = (incomingSpeakerId || "").trim();
  if (current && incoming) return current === incoming;
  if (!current && !incoming) return true;
  if (teamRoom) return false;
  return (
    isRoomHostSpeaker(currentSpeakerId, hostAgentId) &&
    isRoomHostSpeaker(incomingSpeakerId, hostAgentId)
  );
}

/** Unlabeled tokens are the 1:1 / legacy host. Stamped tokens match the room id. */
export function isRoomHostSpeaker(
  speakerId?: string,
  hostAgentId?: string,
): boolean {
  const incoming = (speakerId || "").trim();
  if (!incoming) return true;
  const host = (hostAgentId || "").trim();
  return Boolean(host && incoming === host);
}

/** History grouping may alias unlabeled rows to the room host. Live tokens must not. */
export function sameGroupedSpeaker(
  currentSpeakerId: string | undefined,
  incomingSpeakerId: string | undefined,
  hostAgentId?: string,
): boolean {
  if (currentSpeakerId === incomingSpeakerId) return true;
  if (sameStreamingSpeaker(currentSpeakerId, incomingSpeakerId, hostAgentId)) {
    return true;
  }
  return (
    isRoomHostSpeaker(currentSpeakerId, hostAgentId) &&
    isRoomHostSpeaker(incomingSpeakerId, hostAgentId)
  );
}

/** Last text bubble of this speaker in the current turn (before a later tool).
 *
 * Other speakers are skipped, not treated as a turn break — host and member
 * tokens interleave on the team room socket. Stop only at the last user
 * message so a later turn cannot resume the previous one.
 *
 * ``continueThroughTools`` only skips *in-flight* tools (no output yet). A
 * completed ``ask_agent`` is a turn break so the host wrap-up after members
 * reply opens a new bubble instead of appending to the dispatch text.
 *
 * Team **members** keep one answer bubble across their own completed tools
 * (normal ReAct). Host still treats completed tools as a break.
 */
export function findSpeakerTextToContinue(
  messages: ChatMessage[],
  speakerId?: string,
  hostAgentId?: string,
  options?: { continueThroughTools?: string[]; teamRoom?: boolean },
): number {
  let skipTools: Set<string> | undefined;
  const teamRoom = Boolean(options?.teamRoom);
  const memberContinuesThroughTools =
    teamRoom &&
    Boolean((speakerId || "").trim()) &&
    !isRoomHostSpeaker(speakerId, hostAgentId);
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role === "user") break;
    if (message.role !== "assistant") continue;
    if (
      !sameStreamingSpeaker(
        message.speakerAgentId,
        speakerId,
        hostAgentId,
        teamRoom,
      )
    )
      continue;
    if (message.teamWrapup) continue;
    // Approval cards are not answer text. Continuing them hides the reply,
    // because the card renders instead of message content.
    if (message.hitlData) continue;
    if (message.toolData) {
      if (memberContinuesThroughTools) continue;
      if (!message.toolData.output && options?.continueThroughTools?.length) {
        skipTools ??= new Set(options.continueThroughTools);
        if (skipTools.has(message.toolData.name || "")) continue;
      }
      return -1;
    }
    return i;
  }
  return -1;
}

/** True when a later visible reply from another speaker follows *targetIdx*. */
export function speakerTurnWasInterrupted(
  messages: ChatMessage[],
  targetIdx: number,
  speakerId?: string,
  hostAgentId?: string,
  teamRoom = false,
): boolean {
  for (let i = targetIdx + 1; i < messages.length; i++) {
    const message = messages[i];
    if (message.role === "user") break;
    if (message.role !== "assistant" || message.toolData) continue;
    if (
      sameStreamingSpeaker(
        message.speakerAgentId,
        speakerId,
        hostAgentId,
        teamRoom,
      )
    ) {
      continue;
    }
    if ((message.content || "").trim()) return true;
  }
  return false;
}

/**
 * Group consecutive assistant-turn messages for unified turn rendering.
 *
 * History loads often keep unmatched ``tool``-role rows between AI steps;
 * treating them as turn breakers produced multiple process summaries for one
 * user round-trip. Keep ``tool`` inside the assistant group.
 */
export function groupConsecutiveAssistantMessages(
  messages: ChatMessage[],
  hostAgentId?: string,
): MessageGroup[] {
  const groups: MessageGroup[] = [];
  // Keep the open turn as a range. Copy its references once at the boundary
  // instead of growing a new array on every row of a long assistant reply.
  let start = 0;
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const isGroup = isAssistantTurnRole(msg.role);
    // Background reports are standalone replies even without a user turn.
    if (
      !isGroup ||
      (msg.role === "assistant" && msg.id.startsWith("handoff:"))
    ) {
      if (start < i) {
        groups.push({ isGroup: true, messages: messages.slice(start, i) });
      }
      groups.push({ isGroup, messages: [msg] });
      start = i + 1;
      continue;
    }
    if (i === start) continue;

    // Every wrap-up transition starts a group, so the last row represents it.
    const previous = messages[i - 1];
    if (
      Boolean(previous.teamWrapup) !== Boolean(msg.teamWrapup) ||
      !sameGroupedSpeaker(
        previous.speakerAgentId,
        msg.speakerAgentId,
        hostAgentId,
      )
    ) {
      groups.push({ isGroup: true, messages: messages.slice(start, i) });
      start = i;
    }
  }
  if (start < messages.length) {
    groups.push({ isGroup: true, messages: messages.slice(start) });
  }
  return groups;
}
