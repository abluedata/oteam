import { usageContextInput } from "./useChatContextWindow";
import type { ChatSendOverrides } from "./useChatSend";
import type { ChatInputProps } from "../components/chatInputTypes";
import type { SlashActionChunk } from "../../../utils/parseHarnessChunk";
import type { SessionStreamState } from "./sseHelpers";

export type CompactionProgress = {
  phase: "started" | "done";
  before?: number;
  after?: number;
  max?: number;
};

function lastInput(state: SessionStreamState) {
  const latest = state.contextUsage?.input_tokens;
  if (latest && latest > 0) return latest;
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const input = usageContextInput(state.messages[i].usage);
    if (input) return input;
  }
}

export function startCompaction(state: SessionStreamState) {
  if (state.compaction?.phase !== "started")
    state.compaction = { phase: "started", before: lastInput(state) };
}

export function finishManualCompaction(
  state: SessionStreamState,
  chunk: SlashActionChunk,
) {
  const removed = chunk.removed_tokens;
  const before =
    chunk.before_tokens ?? state.compaction?.before ?? lastInput(state);
  const after =
    chunk.after_tokens ??
    (before && removed && removed > 0 && removed < before
      ? before - removed
      : undefined);
  if (after) state.contextUsage = { input_tokens: after };
  state.compaction = { phase: "done", before, after, max: chunk.max_tokens };
}

export function observeCompaction(
  state: SessionStreamState,
  data: unknown,
  snapshot = false,
) {
  if (!data || typeof data !== "object") return;
  if (
    "kind" in data &&
    data.kind === "context_compaction" &&
    "phase" in data &&
    data.phase === "started"
  ) {
    startCompaction(state);
    return;
  }
  // Snapshots replay the previous summary on every turn. Only a new model
  // update commits the current summary.
  if (
    !snapshot &&
    "_summarization_event" in data &&
    data._summarization_event
  ) {
    const before = state.compaction?.before;
    const after = state.contextUsage?.input_tokens;
    state.compaction = {
      phase: "done",
      before,
      after: after === before ? undefined : after,
    };
  }
}

export function contextControls(
  threadId: string | null | undefined,
  messages: SessionStreamState["messages"],
  progress: CompactionProgress | undefined,
  blocked: boolean,
  send: (
    text: string,
    attachments: undefined,
    overrides: ChatSendOverrides,
  ) => unknown,
): ChatInputProps["contextControl"] {
  const last = messages.at(-1);
  if (!threadId || !last) return;
  return {
    progress,
    blocked,
    error: last.status === "error" ? last.content : undefined,
    compact: () =>
      void send("/compact", undefined, {
        threadId,
        selectedConnectors: [],
        selectedKnowledgeBaseIds: [],
        selectedTargetAgents: [],
      }),
  };
}
