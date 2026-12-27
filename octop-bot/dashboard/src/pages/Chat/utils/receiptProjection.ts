import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import type { ChatMessage } from "../hooks/sseHelpers";
import { dispatchOutcome } from "./dispatchOutcome";
import { handoffMessageId } from "./taskConversations";
import { taskParticipants } from "./miraTaskHelpers";

type Delivered = { task: LinkedTaskMessage; text: string };
function clean(value: string) {
  return value
    .trim()
    .replace(/[。.!！]$/, "")
    .trim()
    .replace(
      /^(?:\*\*(.+)\*\*|「(.+)」|“(.+)”)$/s,
      (_m, a, b, c) => a || b || c,
    )
    .trim();
}
function repeats(message: ChatMessage, { task, text }: Delivered) {
  if (message.speakerAgentId && message.speakerAgentId !== task.agent_id)
    return false;
  const actual = clean(message.content);
  if (actual === text) return true;
  const names = taskParticipants(task).map((p) => p.name);
  for (const name of ["", ...names]) {
    if (!actual.startsWith(name)) continue;
    const rest = actual.slice(name.length).trim();
    const match =
      /^(?:(?:已)?(?:回复|回答|返回|回报|完成|交付)|(?:最终)?(?:结果|结论)|(?:result|answer))\s*[：:]\s*(.+)$/is.exec(
        rest,
      );
    if (match && clean(match[1]) === text) return true;
  }
  return false;
}

// Some older turns joined the coordinator's acknowledgement and the final
// answer into a single text block. Only split off a whole matching sentence.
function progressBeforeAnswer(message: ChatMessage, { task, text }: Delivered) {
  if (message.speakerAgentId && message.speakerAgentId !== task.agent_id)
    return;
  const body = message.content
    .trimEnd()
    .replace(/[。.!！]$/, "")
    .trimEnd();
  if (!body.endsWith(text)) return;
  const prefix = body.slice(0, -text.length).trimEnd();
  if (
    !/[。.!！]$/.test(prefix) ||
    !/^(?:我(?:会|已|选|将|先|来)|已(?:交给|安排|派|通知|转交)|I(?:'ll| will| have) )/i.test(
      prefix,
    )
  )
    return;
  if (
    !/(?:专家|助手|派发|转交|原任务|交给|回报|delegate|assign|assistant|expert)/i.test(
      prefix,
    )
  )
    return;
  if (
    /(?:不要|不应|不是|未能|尚未|无法|例如|示例|请勿|修正|更正|失败|未经|instead|failed|example)/i.test(
      prefix,
    )
  )
    return;
  const blocks = message.contentBlocks;
  if (!blocks?.length) return { ...message, content: prefix };
  if (
    blocks
      .map((b) => b.content)
      .join("")
      .replace(/\s/g, "") !== message.content.replace(/\s/g, "")
  )
    return;
  return {
    ...message,
    content: prefix,
    contentBlocks: [{ type: "text" as const, content: prefix }],
  };
}

/** Only hide plain echoes of a delivered answer tied to this exact source or
 * a successful continuation command. Never modify messages kept in history. */
export function projectDeliveries(
  input: ChatMessage[],
  tasks: LinkedTaskMessage[],
) {
  if (!tasks.length) return input;
  const reports = new Map(
    input
      .filter(
        (m) =>
          m.role === "assistant" &&
          m.id.startsWith("handoff:") &&
          (!m.status || m.status === "done") &&
          !m.errorInfo &&
          m.content.trim(),
      )
      .map((m) => [m.id, m]),
  );
  if (!reports.size) return input;
  const related = new Map<string, Delivered[]>();
  const accepted = new Map<string, Delivered>();
  for (const task of tasks) {
    if (
      task.revoked ||
      !task.personal_chat ||
      task.status !== "completed" ||
      !task.run_id
    )
      continue;
    const report = reports.get(handoffMessageId(task));
    if (!report) continue;
    const entry = { task, text: clean(report.content) };
    if (!entry.text) continue;
    accepted.set(task.group_id, entry);
    if (task.source_message_id) {
      const group = related.get(task.source_message_id) ?? [];
      group.push(entry);
      related.set(task.source_message_id, group);
    }
  }
  if (!accepted.size) return input;
  let deliveries: Delivered[] = [];
  let changed = false;
  const adjusted = new Map<ChatMessage, ChatMessage>();
  const displayed = input.filter((m) => {
    if (m.role === "user") deliveries = [...(related.get(m.id) ?? [])];
    if (m.toolData) {
      const outcome = dispatchOutcome(m.toolData);
      if (
        outcome?.state === "accepted" &&
        !m.errorInfo &&
        (!m.status || m.status === "done")
      ) {
        for (const id of outcome.ids) {
          const delivered = accepted.get(id);
          if (
            delivered &&
            (outcome.version === undefined ||
              outcome.version === delivered.task.requirements_version)
          )
            deliveries.push(delivered);
        }
      }
      return true;
    }
    if (
      m.role !== "assistant" ||
      m.id.startsWith("handoff:") ||
      m.errorInfo ||
      m.hitlData ||
      m.decision ||
      m.attachments?.length ||
      m.editedFiles?.length ||
      m.teamWrapup ||
      (m.status && m.status !== "done") ||
      m.contentBlocks?.some((b) => b.type !== "text") ||
      !m.content.trim()
    )
      return true;
    if (deliveries.some((receipt) => repeats(m, receipt))) {
      changed = true;
      return false;
    }
    for (const receipt of deliveries) {
      const progress = progressBeforeAnswer(m, receipt);
      if (!progress) continue;
      adjusted.set(m, progress);
      break;
    }
    return true;
  });
  if (adjusted.size) return displayed.map((m) => adjusted.get(m) ?? m);
  return changed ? displayed : input;
}
