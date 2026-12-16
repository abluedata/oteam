import type { ChatMessage, DecisionNotice } from "../hooks/useChat";
import { isBrowserToolName } from "../constants";
import { isChatStreamError } from "../../../utils/chatStreamError";

const THINKING_TAG_RE = /<(?:think|thinking)>[\s\S]*?<\/(?:think|thinking)>/gi;
const THINKING_OPEN_RE = /<(?:think|thinking)>/i;
const THINKING_CLOSE_RE = /<\/(?:think|thinking)>/i;
const INTERNAL_TAG_NAMES =
  "heartbeat|oai-mem-citation|environment_context|INSTRUCTIONS|" +
  "permissions\\s+instructions|collaboration_mode|system-reminder|" +
  "local-command-stdout|local-command-caveat|command-name|command-message|command-args";
const INTERNAL_FENCE_OR_TAG_RE = new RegExp(
  `\`\`\`[\\s\\S]*?\`\`\`|` +
    `<(?:${INTERNAL_TAG_NAMES})\\b[^>]*>[\\s\\S]*?<\\/(?:${INTERNAL_TAG_NAMES})>\\s*|` +
    `<\\/(?:heartbeat|oai-mem-citation|citation_entries|rollout_ids)>\\s*|` +
    `^[ \\t]*::[a-z][a-z0-9_-]*\\{[^\\n]*\\}[ \\t]*(?:\\r?\\n|$)`,
  "gim",
);
const INTERNAL_OPEN_RE =
  /<(?:heartbeat|oai-mem-citation|environment_context|system-reminder)\b[^>]*>/i;
const HEARTBEAT_NOTIFY_RE =
  /<decision>\s*NOTIFY\s*<\/decision>[\s\S]*?<message>([\s\S]*?)<\/message>/i;

/** Strip internal automation/citation XML blocks and directive lines from assistant text. */
export function stripHeartbeatTags(raw: string): string {
  if (!raw) {
    return raw;
  }
  let stripped = raw.replace(INTERNAL_FENCE_OR_TAG_RE, (match) =>
    match.startsWith("```") ? match : "",
  );
  // Hide an incomplete trailing internal block while streaming (outside code fences).
  const openIdx = stripped.search(INTERNAL_OPEN_RE);
  if (openIdx >= 0) {
    const prefix = stripped.slice(0, openIdx);
    const fenceCount = (prefix.match(/```/g) || []).length;
    if (fenceCount % 2 === 0) {
      stripped = prefix;
    }
  }
  const trimmed = stripped.trim();
  if (trimmed) {
    return trimmed;
  }
  // If the entire turn was only a NOTIFY heartbeat, surface its `<message>` body.
  if (/<heartbeat\b/i.test(raw)) {
    const notifyMatch = raw.match(HEARTBEAT_NOTIFY_RE);
    return notifyMatch?.[1]?.trim() ?? "";
  }
  return "";
}

/** Strip `<think>` / `<thinking>` and `<heartbeat>` blocks from visible assistant text. */
export function stripThinkTags(raw: string): string {
  let result = raw.replace(THINKING_TAG_RE, "");
  // Orphan closing tag: drop the hidden prefix before it.
  while (true) {
    const close = result.search(THINKING_CLOSE_RE);
    if (close < 0) break;
    const open = result.search(THINKING_OPEN_RE);
    if (open >= 0 && open < close) break;
    result = result.slice(close).replace(THINKING_CLOSE_RE, "");
  }
  const unclosed = result.search(THINKING_OPEN_RE);
  if (unclosed >= 0) {
    result = result.slice(0, unclosed);
  }
  return stripHeartbeatTags(result.trim());
}

export function deriveMessageContent(message: ChatMessage): {
  thinkingParts: string[];
  textContent: string;
} {
  if (message.contentBlocks && message.contentBlocks.length > 0) {
    const thinkingParts: string[] = [];
    let text = "";
    for (const block of message.contentBlocks) {
      if (block.type === "thinking" && block.content.trim()) {
        thinkingParts.push(block.content);
      } else if (block.type === "text") {
        text += block.content;
      }
    }
    if (text) {
      text = stripThinkTags(text);
    } else if (message.content) {
      text = stripThinkTags(message.content);
    }
    return { thinkingParts, textContent: text };
  }

  if (message.type === "reasoning" && message.content) {
    return { thinkingParts: [message.content], textContent: "" };
  }

  return {
    thinkingParts: [],
    textContent: message.content ? stripThinkTags(message.content) : "",
  };
}

export interface ThinkingProcessItem {
  messageId: string;
  content: string;
  isStreaming?: boolean;
}

export type ProcessStep =
  | { kind: "thinking"; item: ThinkingProcessItem }
  | { kind: "tool"; message: ChatMessage }
  | { kind: "decision"; notice: DecisionNotice };

export interface AssistantTurnSplit {
  tools: ChatMessage[];
  thinkings: ThinkingProcessItem[];
  processSteps: ProcessStep[];
  answerMessage: ChatMessage | null;
  /** Stream failures stay out of the answer so the error box is only the error. */
  errorMessages?: ChatMessage[];
}

function joinAnswerParts(parts: string[]): string {
  let out = "";
  for (const part of parts) {
    if (!part) continue;
    if (!out) {
      out = part;
      continue;
    }
    if (part === out || out.endsWith(part)) continue;
    if (part.startsWith(out) || part.endsWith(out)) {
      out = part.length > out.length ? part : out;
      continue;
    }
    const needSpace =
      !/\s$/u.test(out) &&
      !/^\s/u.test(part) &&
      !/^[，。！？、,.!?;:]/u.test(part);
    out += needSpace ? ` ${part}` : part;
  }
  return out;
}

/** True when a completed tool sits between two visible text bubbles (1:1 ReAct). */
function hasCompletedToolBetweenTexts(messages: ChatMessage[]): boolean {
  let sawText = false;
  let sawToolAfterText = false;
  for (const msg of messages) {
    const { textContent } = deriveMessageContent(msg);
    if (msg.toolData?.output && sawText) {
      sawToolAfterText = true;
    }
    if (!msg.toolData && textContent.trim() && sawToolAfterText) {
      return true;
    }
    if (!msg.toolData && textContent.trim()) {
      sawText = true;
    }
  }
  return false;
}

export function splitAssistantTurn(
  messages: ChatMessage[],
  opts?: { joinAnswerFragments?: boolean },
): AssistantTurnSplit {
  const tools: ChatMessage[] = [];
  const thinkings: ThinkingProcessItem[] = [];
  const processSteps: ProcessStep[] = [];
  const textParts: string[] = [];
  const errorMessages: ChatMessage[] = [];
  const decision = messages.find((item) => item.decision)?.decision;
  if (decision) {
    processSteps.push({ kind: "decision", notice: decision });
  }
  let answerTemplate: ChatMessage | null = null;
  let answerStreaming = false;

  for (const msg of messages) {
    const { thinkingParts, textContent } = deriveMessageContent(msg);
    const thinkingContent = thinkingParts.join("").trim();
    if (thinkingContent) {
      const item: ThinkingProcessItem = {
        messageId: msg.id,
        content: thinkingContent,
        isStreaming: msg.status === "streaming" && !textContent.trim(),
      };
      thinkings.push(item);
      processSteps.push({ kind: "thinking", item });
    }
    if (msg.toolData) {
      tools.push(msg);
      processSteps.push({ kind: "tool", message: msg });
      continue;
    }
    if (
      msg.status === "error" ||
      (msg.role === "assistant" && isChatStreamError(textContent))
    ) {
      const errorText =
        textContent.trim() || msg.errorInfo?.message?.trim() || "";
      errorMessages.push({
        ...msg,
        status: "error",
        content: errorText,
        contentBlocks: undefined,
      });
      continue;
    }
    if (textContent.trim()) {
      textParts.push(textContent);
      answerTemplate = msg;
      answerStreaming = msg.status === "streaming";
    }
  }

  // 1:1 ReAct (text → tool → conclusion) keeps the last bubble as the answer
  // once the turn settles. While generating (or for stamped team speakers),
  // join fragments so the answer never shrinks mid-flight after a tool round.
  const teamStamped = messages.some((item) =>
    Boolean((item.speakerAgentId || "").trim()),
  );
  const joinFragments =
    textParts.length > 1 &&
    (Boolean(opts?.joinAnswerFragments) ||
      teamStamped ||
      messages.some((item) => item.teamWrapup) ||
      !hasCompletedToolBetweenTexts(messages));
  const answerMessage =
    answerTemplate && textParts.length > 0
      ? {
          ...answerTemplate,
          content: joinFragments
            ? joinAnswerParts(textParts)
            : textParts[textParts.length - 1],
          contentBlocks: undefined,
          status: answerStreaming
            ? ("streaming" as const)
            : answerTemplate.status,
        }
      : null;

  return { tools, thinkings, processSteps, answerMessage, errorMessages };
}

export function toAnswerOnlyMessage(message: ChatMessage): ChatMessage {
  const { textContent } = deriveMessageContent(message);
  const textBlocks =
    message.contentBlocks?.filter((block) => block.type === "text") ?? [];
  return {
    ...message,
    content: textContent,
    contentBlocks: textBlocks.length > 0 ? textBlocks : undefined,
    toolData: undefined,
  };
}

export function countProcessStats(split: AssistantTurnSplit): {
  toolCount: number;
  thinkingCount: number;
} {
  const tools = split?.tools ?? [];
  const thinkings = split?.thinkings ?? [];
  return {
    toolCount: tools.length,
    thinkingCount: thinkings.length,
  };
}

export function turnUsedBrowserTool(split: AssistantTurnSplit): boolean {
  return (split?.tools ?? []).some((msg) =>
    isBrowserToolName(msg.toolData?.name),
  );
}

/** Index of the most recent assistant turn that invoked a browser tool, or -1. */
export function findLastBrowserTurnGroupIndex(
  groups: ReadonlyArray<{ messages: ReadonlyArray<ChatMessage> }>,
): number {
  for (let i = groups.length - 1; i >= 0; i--) {
    const group = groups[i];
    if (!group.messages.some((m) => m.role === "assistant")) continue;
    if (turnUsedBrowserTool(splitAssistantTurn([...group.messages]))) return i;
  }
  return -1;
}
