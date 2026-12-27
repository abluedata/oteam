import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { message } from "@/utils/antdMessage";
import {
  organizationMessagesApi,
  type ParallelReply,
} from "../../../api/modules/organizationMessages";
import { newId } from "../../../api/modules/remote/types";
import {
  coordinationCommand,
  isParallelText,
} from "../utils/coordinationCommands";
import type { EnqueueChatItemInput } from "./useChatMessageQueue";
import type { ChatMessage } from "./sseHelpers";

type Props = {
  enabled: boolean;
  privateChat: boolean;
  pending: boolean;
  readOnly: boolean;
  userId?: number | null;
  threadId?: string | null;
  agentId?: string | null;
  messages: ChatMessage[];
  enqueue: (
    input: EnqueueChatItemInput,
    checkIdle?: boolean,
  ) => "ok" | "empty" | "full";
  tryCoordinate: (
    text: string,
    attachments: boolean,
  ) => Promise<boolean> | null;
  sharedTurnBusy: (threadId?: string | null) => boolean;
  refresh: () => void;
};

type Exchange = {
  source: string;
  question: ChatMessage;
  reply?: ParallelReply;
  failed?: boolean;
};

/** Keep extra turns separate from the live socket's streaming bubble and cancel controller. */
export function useParallelChat({
  enabled,
  privateChat,
  pending,
  readOnly,
  userId,
  threadId,
  agentId,
  messages,
  enqueue,
  tryCoordinate,
  sharedTurnBusy,
  refresh,
}: Props) {
  const { t } = useTranslation();
  const available = enabled && privateChat;
  const active = Boolean(
    available && threadId && agentId && userId && !pending,
  );
  const source = JSON.stringify([userId, agentId, threadId]);
  const latest = useRef({ source, refresh });
  latest.current = { source, refresh };
  const [turns, setTurns] = useState<Exchange[]>([]);
  const inFlight = useRef(new Set<string>());
  const saved = useMemo(
    () => new Set(turns.length ? messages.map((m) => m.id) : []),
    [messages, turns.length],
  );
  useEffect(() => {
    if (
      turns.some(
        (turn) =>
          turn.source === source && saved.has(turn.question.id + "-reply"),
      )
    ) {
      setTurns((prev) =>
        prev.filter(
          (turn) =>
            turn.source !== source || !saved.has(turn.question.id + "-reply"),
        ),
      );
    }
  }, [saved, source, turns]);

  const send = useCallback(
    (input: EnqueueChatItemInput, defer = false) => {
      if (sharedTurnBusy(threadId)) {
        message.warning(t("chat.sharedTurnBusy"));
        return "empty" as const;
      }
      if (privateChat && pending) {
        message.warning(t("chat.hitl.finishPendingFirst"));
        return "empty" as const;
      }
      const queued = { ...input, botBrowser: privateChat };
      if (!defer) {
        if (privateChat && readOnly && coordinationCommand(input.text)) {
          message.warning(t("chat.parallel.readOnly"));
          return "empty" as const;
        }
        const manual = tryCoordinate(
          input.text,
          Boolean(input.attachments?.length),
        );
        if (manual) return manual;
      }
      if (!active || !threadId || defer || !isParallelText(input))
        return enqueue(queued);

      const key = JSON.stringify([
        source,
        input.text,
        input.modelRef,
        readOnly,
      ]);
      if (inFlight.current.has(key)) return "empty" as const;
      inFlight.current.add(key);
      const commandId = newId();
      const id = "parallel-" + commandId;
      const question: ChatMessage = {
        id,
        role: "user",
        content: input.text,
        status: "done",
        timestamp: Date.now(),
        composerContext: input.composerContext,
      };
      setTurns((prev) => [...prev, { source, question }]);
      const complete = (reply?: ParallelReply) => {
        setTurns((prev) =>
          prev.map((item) =>
            item.question.id === id ? { ...item, reply, failed: !reply } : item,
          ),
        );
      };
      void organizationMessagesApi
        .parallel({
          source_id: threadId,
          command_id: commandId,
          text: input.text,
          read_only: readOnly,
          model_ref: input.modelRef,
        })
        .then(
          (reply) => {
            if (reply.message_id !== id) return complete();
            if (reply.kind === "inactive") {
              // The stream ended between Enter and HTTP intake. Nothing executed.
              if (enqueue(queued, true) !== "ok") return complete();
              setTurns((prev) =>
                prev.filter((item) => item.question.id !== id),
              );
              return;
            }
            complete(reply);
            if (reply.kind === "accepted" && source === latest.current.source)
              latest.current.refresh();
          },
          () => complete(),
        )
        .finally(() => inFlight.current.delete(key));
      return "ok" as const;
    },
    [
      sharedTurnBusy,
      threadId,
      t,
      privateChat,
      pending,
      readOnly,
      tryCoordinate,
      active,
      enqueue,
      source,
    ],
  );

  const presented = useMemo(() => {
    if (!available || !turns.length) return messages;
    const extra: ChatMessage[] = [];
    for (const { source: origin, question, reply, failed } of turns) {
      const id = question.id;
      if (origin !== source || saved.has(id + "-reply")) continue;
      if (!saved.has(id)) extra.push(question);
      const base = {
        role: "assistant" as const,
        turnId: id,
        timestamp: question.timestamp,
      };
      if (reply?.tool && reply.receipt) {
        extra.push({
          ...base,
          id: id + "-action",
          content: "",
          status: "done",
          toolData: {
            name: reply.tool,
            callId: id + "-call",
            output: JSON.stringify(reply.receipt),
          },
        });
      }
      extra.push({
        ...base,
        id: id + "-reply",
        status: failed ? "error" : "done",
        content:
          reply?.text ||
          t(failed ? "chat.parallel.unconfirmed" : "chat.parallel.pending"),
      });
    }
    return extra.length ? [...messages, ...extra] : messages;
  }, [available, messages, saved, source, turns, t]);
  return { send, active, messages: presented };
}
