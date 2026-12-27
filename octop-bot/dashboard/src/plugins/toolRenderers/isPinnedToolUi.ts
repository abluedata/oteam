import type { ChatMessage } from "../../pages/Chat/hooks/useChat";
import type { AssistantTurnSplit } from "../../pages/Chat/utils/messageContent";
import { parseOctopToolOutput } from "./parseToolOutput";
import { resolveToolRendererByName } from "./registry";

export function isSilentPluginUiData(data: unknown): boolean {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const rec = data as Record<string, unknown>;
  if (rec.silent === true) return true;
  if (Array.isArray(rec.items) && rec.items.length === 0) return true;
  return false;
}

type ToolData = NonNullable<ChatMessage["toolData"]>;

// A turn is inspected several times per token. Keep only the envelope decision
// for a live tool, never its decoded result or the dynamic renderer lookup.
const envelopePins = new WeakMap<
  ToolData,
  { output: string; pinned: boolean | undefined }
>();

function envelopePin(tool: ToolData): boolean | undefined {
  const output = tool.output;
  const cached = envelopePins.get(tool);
  if (cached && cached.output === output) return cached.pinned;
  if (cached) envelopePins.delete(tool);
  // Only a top-level object can contain octop_ui. Already-decoded objects
  // remain supported and can change in place, so only cache strings.
  if (!output || (typeof output === "string" && !/^\s*\{/.test(output))) {
    return undefined;
  }
  const parsed = parseOctopToolOutput(output);
  const pinned = parsed.octopUi
    ? !isSilentPluginUiData(parsed.data)
    : undefined;
  if (typeof output === "string") envelopePins.set(tool, { output, pinned });
  return pinned;
}

/**
 * Tools with custom / structured UI render as sibling blocks outside the
 * foldable process body. They still count toward the summary headline
 * (``已调用 N 次工具``); only their detail UI is pinned out of the fold.
 */
export function isPinnedToolUiMessage(message: ChatMessage): boolean {
  const toolData = message.toolData;
  if (!toolData) return false;
  const pinned = envelopePin(toolData);
  if (pinned !== undefined) return pinned;
  const reg = resolveToolRendererByName(toolData.name);
  return reg != null && reg.id !== "default" && reg.pluginId !== "builtin";
}

/** Split rich-UI tools out of the foldable process summary. */
export function partitionPinnedTools(split: AssistantTurnSplit): {
  pinned: ChatMessage[];
  folded: AssistantTurnSplit;
} {
  const pinned: ChatMessage[] = [];
  const pinnedIds = new Set<string>();
  for (const step of split.processSteps) {
    if (step.kind === "tool" && isPinnedToolUiMessage(step.message)) {
      pinned.push(step.message);
      pinnedIds.add(step.message.id);
    }
  }
  if (pinned.length === 0) {
    return { pinned, folded: split };
  }
  return {
    pinned,
    folded: {
      tools: split.tools.filter((m) => !pinnedIds.has(m.id)),
      thinkings: split.thinkings,
      processSteps: split.processSteps.filter(
        (step) => step.kind !== "tool" || !pinnedIds.has(step.message.id),
      ),
      answerMessage: split.answerMessage,
      errorMessages: split.errorMessages,
    },
  };
}
