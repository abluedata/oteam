import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildComposerContext,
  resolveTurnModelRef,
} from "../utils/chatMessages";
import { generateId } from "../../../utils/messageParser";
import type { ConversationMode } from "../utils/conversationMode";
import type { ChatAttachment, UserComposerContext } from "./sseHelpers";
import * as chatStore from "./chatStore";

export const CHAT_QUEUE_MAX_ITEMS = 10;

type RestrictedMode = "ask" | "plan";

export type QueuedChatItem = {
  restrictions?: {
    conversationMode: RestrictedMode;
    sessionMode: RestrictedMode | "";
  };
  id: string;
  botBrowser?: boolean;
  text: string;
  attachments?: ChatAttachment[];
  composerContext?: UserComposerContext;
  modelRef?: string | null;
  createdAt: number;
};

export type EnqueueChatItemInput = {
  text: string;
  botBrowser?: boolean;
  attachments?: ChatAttachment[];
  composerContext?: UserComposerContext;
  modelRef?: string | null;
};

/** The send buttons and submission must inspect the same composer snapshot. */
export function useBusyInput({
  attachments,
  selectedSkillSlugs,
  selectedConnectors,
  selectedKnowledgeBaseIds,
  selectedModel,
  reasoningMode,
  reasoningEffort,
  defaultModel,
}: {
  attachments: ChatAttachment[];
  selectedSkillSlugs: string[];
  selectedConnectors: string[];
  selectedKnowledgeBaseIds: string[];
  selectedModel?: string | null;
  reasoningMode?: UserComposerContext["reasoningMode"];
  reasoningEffort?: string | null;
  defaultModel?: string | null;
}) {
  return useMemo(
    () => ({
      attachments: attachments.length > 0 ? attachments : undefined,
      composerContext: buildComposerContext({
        skills: selectedSkillSlugs,
        connectors: selectedConnectors,
        knowledgeBaseIds: selectedKnowledgeBaseIds,
        selectedModel,
        reasoningMode,
        reasoningEffort,
      }),
      modelRef: resolveTurnModelRef(selectedModel, defaultModel),
    }),
    [
      attachments,
      selectedSkillSlugs,
      selectedConnectors,
      selectedKnowledgeBaseIds,
      selectedModel,
      reasoningMode,
      reasoningEffort,
      defaultModel,
    ],
  );
}

export type ChatQueueFlushContext = {
  agentId: string;
  threadId: string;
  queueKey: string;
};

/** Return `false` to re-queue the item at the head after a failed send. */
export type ChatQueueFlushHandler = (
  item: QueuedChatItem,
  ctx: ChatQueueFlushContext,
) => boolean | void;

export function threadQueueKey(
  agentId: string | null | undefined,
  threadId: string | null | undefined,
): string {
  return JSON.stringify([agentId ?? "", threadId ?? ""]);
}

export function parseThreadQueueKey(key: string): {
  agentId: string;
  threadId: string;
} {
  const [agentId, threadId] = JSON.parse(key) as [string, string];
  return { agentId, threadId };
}

function queueKeysForThread(
  queues: Record<string, QueuedChatItem[]>,
  threadId: string,
): string[] {
  if (!threadId) return [];
  return Object.keys(queues).filter(
    (k) =>
      parseThreadQueueKey(k).threadId === threadId &&
      (queues[k]?.length ?? 0) > 0,
  );
}

function withoutQueueKey(
  prev: Record<string, QueuedChatItem[]>,
  key: string,
): Record<string, QueuedChatItem[]> {
  if (!(key in prev)) return prev;
  const { [key]: _, ...rest } = prev;
  return rest;
}

function defaultSubscribeStreamEnd(
  listener: (sessionId: string) => void,
): () => void {
  return chatStore.onStreamEvent((event) => {
    if (event.kind === "streamEnd") listener(event.sessionId);
  });
}

function defaultIsThreadStreaming(threadId: string): boolean {
  if (!threadId) return false;
  return chatStore.getSnapshot(threadId).isStreaming;
}

interface UseChatMessageQueueParams {
  conversationMode?: ConversationMode;
  sessionMode?: string;
  agentId: string | null | undefined;
  threadId: string | null | undefined;
  isStreaming: boolean;
  onFlush: ChatQueueFlushHandler;
  /**
   * When true, keep the queue intact (e.g. open HITL pause). Retries on the
   * next stream-end / idle edge after the blocker clears.
   */
  shouldDeferFlush?: (threadId: string) => boolean;
  /** Test seam — defaults to chatStore streamEnd events. */
  subscribeStreamEnd?: (listener: (sessionId: string) => void) => () => void;
  /** Test seam — defaults to chatStore session snapshot. */
  isThreadStreaming?: (threadId: string) => boolean;
}

/**
 * Per-thread FIFO message queue for typing while a turn is streaming.
 * Flushes when the active thread's `isStreaming` falls false, when a
 * chatStore `streamEnd` fires for a queued thread (incl. background), or
 * when returning to an idle thread that still has items.
 */
export function useChatMessageQueue({
  conversationMode,
  sessionMode,
  agentId,
  threadId,
  isStreaming,
  onFlush,
  shouldDeferFlush,
  subscribeStreamEnd = defaultSubscribeStreamEnd,
  isThreadStreaming = defaultIsThreadStreaming,
}: UseChatMessageQueueParams) {
  const [queues, setQueues] = useState<Record<string, QueuedChatItem[]>>({});
  const key = threadQueueKey(agentId, threadId);
  const items = queues[key] ?? [];

  const queuesRef = useRef(queues);
  queuesRef.current = queues;
  const onFlushRef = useRef(onFlush);
  onFlushRef.current = onFlush;
  const shouldDeferFlushRef = useRef(shouldDeferFlush);
  shouldDeferFlushRef.current = shouldDeferFlush;
  const isThreadStreamingRef = useRef(isThreadStreaming);
  isThreadStreamingRef.current = isThreadStreaming;
  const flushTimers = useRef(new Map<string, number>());
  /** Streaming edge is tracked per queue key so thread switches never mis-flush. */
  const streamStateRef = useRef<{ key: string; streaming: boolean }>({
    key,
    streaming: isStreaming,
  });

  const writeQueues = useCallback((next: Record<string, QueuedChatItem[]>) => {
    queuesRef.current = next;
    setQueues(next);
  }, []);

  const enqueue = useCallback(
    (input: EnqueueChatItemInput): "ok" | "empty" | "full" => {
      const trimmed = input.text.trim();
      const hasAttachments = Boolean(input.attachments?.length);
      if (!trimmed && !hasAttachments) return "empty";

      const latest = queuesRef.current[key] ?? [];
      if (latest.length >= CHAT_QUEUE_MAX_ITEMS) return "full";

      // Background flushes use the newest view's send callback. A private
      // ask/plan turn must not inherit craft mode from that other view.
      const restrictedSession =
        sessionMode === "ask" || sessionMode === "plan" ? sessionMode : "";
      const restrictedMode =
        conversationMode === "ask" || conversationMode === "plan"
          ? conversationMode
          : restrictedSession;
      const item: QueuedChatItem = {
        restrictions:
          input.botBrowser && restrictedMode
            ? {
                conversationMode: restrictedMode,
                sessionMode: restrictedSession,
              }
            : undefined,
        id: generateId(),
        botBrowser: input.botBrowser,
        text: trimmed,
        attachments:
          input.attachments && input.attachments.length > 0
            ? input.attachments.map((a) => ({ ...a }))
            : undefined,
        composerContext: input.composerContext
          ? { ...input.composerContext }
          : undefined,
        modelRef: input.modelRef ?? null,
        createdAt: Date.now(),
      };
      writeQueues({ ...queuesRef.current, [key]: [...latest, item] });
      return "ok";
    },
    [key, writeQueues, conversationMode, sessionMode],
  );

  const remove = useCallback(
    (id: string) => {
      const current = queuesRef.current[key] ?? [];
      const next = current.filter((item) => item.id !== id);
      if (next.length === current.length) return;
      if (next.length === 0) {
        writeQueues(withoutQueueKey(queuesRef.current, key));
        return;
      }
      writeQueues({ ...queuesRef.current, [key]: next });
    },
    [key, writeQueues],
  );

  const reclaim = useCallback(
    (id: string): QueuedChatItem | null => {
      const current = queuesRef.current[key] ?? [];
      const found = current.find((item) => item.id === id) ?? null;
      if (!found) return null;
      const next = current.filter((item) => item.id !== id);
      if (next.length === 0) {
        writeQueues(withoutQueueKey(queuesRef.current, key));
      } else {
        writeQueues({ ...queuesRef.current, [key]: next });
      }
      return found;
    },
    [key, writeQueues],
  );

  /** Atomically pop head by id for the given queue key. */
  const dequeueHead = useCallback(
    (queueKey: string): QueuedChatItem | null => {
      const current = queuesRef.current[queueKey] ?? [];
      if (current.length === 0) return null;
      const head = current[0] ?? null;
      if (!head) return null;
      const next = current.filter((item) => item.id !== head.id);
      if (next.length === 0) {
        writeQueues(withoutQueueKey(queuesRef.current, queueKey));
      } else {
        writeQueues({ ...queuesRef.current, [queueKey]: next });
      }
      return head;
    },
    [writeQueues],
  );

  const requeueFront = useCallback(
    (queueKey: string, item: QueuedChatItem) => {
      const current = queuesRef.current[queueKey] ?? [];
      if (current.some((entry) => entry.id === item.id)) return;
      const next =
        current.length >= CHAT_QUEUE_MAX_ITEMS
          ? [item, ...current.slice(0, CHAT_QUEUE_MAX_ITEMS - 1)]
          : [item, ...current];
      writeQueues({ ...queuesRef.current, [queueKey]: next });
    },
    [writeQueues],
  );

  const cancelScheduledFlush = useCallback((queueKey: string) => {
    window.clearTimeout(flushTimers.current.get(queueKey));
    flushTimers.current.delete(queueKey);
  }, []);

  useEffect(() => {
    const timers = flushTimers.current;
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const scheduleFlush = useCallback(
    (queueKey: string) => {
      cancelScheduledFlush(queueKey);
      if ((queuesRef.current[queueKey] ?? []).length === 0) return;
      const timer = window.setTimeout(() => {
        flushTimers.current.delete(queueKey);
        const { agentId: flushAgentId, threadId: flushThreadId } =
          parseThreadQueueKey(queueKey);
        // Another turn may have started between schedule and fire.
        if (flushThreadId && isThreadStreamingRef.current(flushThreadId)) {
          return;
        }
        // Open HITL (ask / approval) must not start a new turn — that cancels
        // the interrupt via PatchToolCallsMiddleware.
        if (
          flushThreadId &&
          shouldDeferFlushRef.current?.(flushThreadId) === true
        ) {
          return;
        }
        const head = dequeueHead(queueKey);
        if (!head) return;
        try {
          const ok = onFlushRef.current(head, {
            agentId: flushAgentId,
            threadId: flushThreadId,
            queueKey,
          });
          if (ok === false) {
            requeueFront(queueKey, head);
          }
        } catch {
          requeueFront(queueKey, head);
        }
      }, 0);
      flushTimers.current.set(queueKey, timer);
    },
    [cancelScheduledFlush, dequeueHead, requeueFront],
  );

  useEffect(() => {
    const prev = streamStateRef.current;
    streamStateRef.current = { key, streaming: isStreaming };

    if (isStreaming) {
      cancelScheduledFlush(key);
    } else if (prev.key !== key || prev.streaming) {
      scheduleFlush(key);
    }
  }, [key, isStreaming, scheduleFlush, cancelScheduledFlush]);

  // Background (and active) threads: flush when chatStore reports streamEnd.
  useEffect(() => {
    return subscribeStreamEnd((sessionId) => {
      for (const queueKey of queueKeysForThread(queuesRef.current, sessionId)) {
        scheduleFlush(queueKey);
      }
    });
  }, [subscribeStreamEnd, scheduleFlush]);

  const enqueueAndCheck = useCallback(
    (input: EnqueueChatItemInput, checkIdle = false) => {
      const result = enqueue(input);
      // A parallel request can learn the server was idle after the streamEnd event.
      if (checkIdle && result === "ok") scheduleFlush(key);
      return result;
    },
    [enqueue, key, scheduleFlush],
  );

  return {
    items,
    enqueue: enqueueAndCheck,
    remove,
    reclaim,
  };
}
