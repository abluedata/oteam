import { stripThinkTags } from "../Chat/utils/messageContent";
import type {
  LocalSessionActivity,
  LocalSessionMessage,
} from "../../api/modules/localSessions";

export function appendActivityText(
  activities: LocalSessionActivity[],
  kind: "text" | "thinking",
  text: string,
): LocalSessionActivity[] {
  const last = activities.at(-1);
  if (last?.kind === kind)
    return [
      ...activities.slice(0, -1),
      { ...last, text: (last.text || "") + text },
    ];
  return [...activities, { id: `live-${activities.length}`, kind, text }];
}

export function upsertActivity(
  activities: LocalSessionActivity[],
  activity: LocalSessionActivity,
): LocalSessionActivity[] {
  const index = activities.findIndex((a) => a.id === activity.id);
  if (index < 0) return [...activities, activity];
  return activities.map((a, i) => (i === index ? { ...a, ...activity } : a));
}

// Keep a whole assistant turn together, while retaining anchors for individual messages.
export function groupSessionMessages(
  messages: LocalSessionMessage[],
): (LocalSessionMessage & { messageIds: string[] })[] {
  const groups: (LocalSessionMessage & { messageIds: string[] })[] = [];
  for (const message of messages) {
    const previous = groups.at(-1);
    if (
      message.role === "assistant" &&
      previous?.role === "assistant" &&
      (message.provider || "") === (previous.provider || "") &&
      message.activities?.length &&
      previous.activities?.length
    ) {
      previous.content += `\n\n${message.content}`;
      previous.activities = [...previous.activities, ...message.activities];
      previous.messageIds.push(message.message_id);
      previous.duration_ms = message.duration_ms ?? previous.duration_ms;
      previous.context_tokens =
        message.context_tokens ?? previous.context_tokens;
      previous.context_window =
        message.context_window ?? previous.context_window;
    } else {
      groups.push({ ...message, messageIds: [message.message_id] });
    }
  }
  return groups;
}

// The native transcript can already contain part of the currently streaming turn.
// Only replace its assistant suffix after identifying this turn's user message.
export function historyBeforeLiveTurn(
  messages: LocalSessionMessage[],
  startedAt?: number,
  prompt?: string,
): LocalSessionMessage[] {
  if (!startedAt || prompt === undefined) return messages;
  let userIndex = messages.length - 1;
  while (userIndex >= 0 && messages[userIndex].role !== "user") userIndex -= 1;
  const user = messages[userIndex];
  if (
    !user ||
    !user.created_at ||
    user.created_at < startedAt ||
    (prompt.trim()
      ? !user.content.trim().startsWith(prompt.trim())
      : !user.images?.length && !/!\[[^\]]*\]\(/.test(user.content))
  )
    return messages;
  return messages.slice(0, userIndex + 1);
}

export function historyContainsActivities(
  messages: LocalSessionMessage[],
  activities: LocalSessionActivity[],
  boundary?: { startedAt?: number; prompt?: string } | null,
): boolean {
  if (!activities.length) return true;
  let userIndex = messages.length - 1;
  while (userIndex >= 0 && messages[userIndex].role !== "user") userIndex--;
  const user = messages[userIndex];
  if (
    boundary?.startedAt &&
    (!user?.created_at || user.created_at < boundary.startedAt)
  )
    return false;
  if (
    boundary?.prompt?.trim() &&
    !user?.content.trim().startsWith(boundary.prompt.trim())
  )
    return false;
  const replies = messages
    .slice(userIndex + 1)
    .filter((m) => m.role === "assistant");
  if (!replies.length) return false;
  const normalize = (text: string) => stripThinkTags(text).replace(/\s+/g, "");
  const liveText = normalize(
    activities
      .filter((a) => a.kind === "text")
      .map((a) => a.text || "")
      .join(""),
  );
  const savedText = normalize(replies.map((m) => m.content).join(""));
  if (liveText && !savedText.endsWith(liveText)) return false;
  const liveTools = activities.filter((a) => a.kind === "tool");
  const savedTools = replies
    .flatMap((m) => m.activities || [])
    .filter((a) => a.kind === "tool");
  const finished = (items: LocalSessionActivity[]) =>
    items.filter((a) => a.status === "completed" || a.status === "failed")
      .length;
  return (
    savedTools.length >= liveTools.length &&
    finished(savedTools) >= finished(liveTools)
  );
}
