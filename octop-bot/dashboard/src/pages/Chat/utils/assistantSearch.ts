import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import type { ChatMessage } from "../hooks/sseHelpers";

import { assignedSteps, handoffMessageId } from "./taskConversations";

export function normalizeSearch(s: string) {
  return s.normalize("NFKC").trim().toLowerCase();
}

export function matchesTask(item: LinkedTaskMessage, q: string) {
  const steps = assignedSteps(item);
  const names = steps.length
    ? steps.map((s) => s.expert_name || s.agent)
    : item.selected_experts || [];
  return [
    item.title,
    item.request_text,
    item.question_text,
    item.guidance,
    item.result_excerpt,
    ...names,
    ...(item.guidance_history ?? []),
    ...(item.question_history ?? []),
    ...steps.flatMap((step) => [step.assignment, step.feedback]),
  ].some((value) => value && normalizeSearch(value).includes(q));
}

/** Count a source message, its task cards and the corresponding receipts once.
 * A panel-only turn or an unloaded source remains independently discoverable.
 */
export function searchAssistant(
  messages: ChatMessage[],
  tasks: LinkedTaskMessage[],
  query: string,
) {
  const q = normalizeSearch(query);
  if (!q) return { messages, tasks, count: 0 };
  const direct = new Set(
    messages
      .filter(
        (m) =>
          (m.role === "user" || m.role === "assistant") &&
          !m.toolData &&
          normalizeSearch(m.content).includes(q),
      )
      .map((m) => m.id),
  );
  const visible = new Set(direct);
  const matches = new Set(direct);
  // One prompt can produce several unrelated receipts. A match in a specific
  // assignment takes precedence over a hit in its shared source text.
  const specific = new Set(
    tasks.filter(
      (item) =>
        !item.revoked &&
        (direct.has(handoffMessageId(item)) || matchesTask(item, q)),
    ),
  );
  const specificSources = new Set(
    [...specific].map((item) => item.source_message_id),
  );
  const found = tasks.filter((item) => {
    if (item.revoked) return false;
    const source = item.source_message_id;
    const receipt = handoffMessageId(item);
    if (
      !specific.has(item) &&
      !(source && direct.has(source) && !specificSources.has(source))
    )
      return false;
    if (source) visible.add(source);
    visible.add(receipt);
    matches.delete(receipt);
    matches.add(source || "task:" + item.group_id);
    return true;
  });
  return {
    messages: messages.filter((m) => visible.has(m.id)),
    tasks: found,
    count: matches.size,
  };
}
