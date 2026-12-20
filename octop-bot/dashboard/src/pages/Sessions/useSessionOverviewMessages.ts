import { useEffect, useState } from "react";
import {
  localSessionsApi,
  type LocalSessionMessage,
  type LocalSessionSummary,
} from "../../api/modules/localSessions";
import { octopThreadsApi } from "../../api/modules/octopThreads";
import { getSnapshot, isHistoryStale } from "../Chat/hooks/chatStore";
import {
  convertHistoryMessages,
  type ChatMessage,
} from "../Chat/hooks/useChat";
import {
  getCachedSessionDetail,
  setCachedSessionDetail,
} from "./sessionCaches";

const EMPTY: LocalSessionMessage[] = [];

function fromChat(messages: ChatMessage[]): LocalSessionMessage[] {
  return messages.flatMap((m): LocalSessionMessage[] => {
    if (
      (m.role !== "user" && m.role !== "assistant") ||
      m.toolData ||
      m.hitlData
    )
      return [];
    const files = (m.attachments ?? [])
      .map((file) => file.filename)
      .filter(Boolean);
    return [
      {
        message_id: m.id,
        role: m.role,
        content: [m.content, ...files].filter(Boolean).join("\n"),
        created_at: m.timestamp ? m.timestamp / 1000 : null,
        context_tokens: m.usage?.total_tokens,
        thinking: "",
        tool_summary: "",
        model: "",
      },
    ];
  });
}

// Reuse the visible tail (including optimistic IDs). Read older pages without
// prepending them to the chat and moving the reader's scroll position.
async function readChat(
  agentId: string,
  threadId: string,
  cancelled: () => boolean,
) {
  const snap = getSnapshot(threadId);
  const useTail =
    (snap.historyHydrated || snap.messages.length > 0) &&
    !isHistoryStale(threadId);
  const pages = useTail ? [fromChat(snap.messages)] : [];
  let offset = useTail ? snap.historyNextOffset : 0;
  let cursor = useTail ? snap.historyNextCursor : null;
  let more = !useTail || snap.historyHasMore;
  while (more && !cancelled()) {
    const page = await octopThreadsApi.history(agentId, threadId, {
      limit: 100,
      offset,
      cursor,
    });
    if (
      page.thread_id !== threadId ||
      page.history_loading ||
      page.history_status === "failed"
    ) {
      throw new Error("History unavailable");
    }
    pages.push(fromChat(convertHistoryMessages(page.messages, agentId)));
    more = Boolean(page.has_more);
    offset += page.limit ?? 100;
    cursor = page.next_cursor ?? null;
  }
  // A newly persisted reply can shift offset-based pages since the tail loaded.
  const seen = new Set<string>();
  return pages
    .map((page) =>
      page.filter((m) => {
        if (seen.has(m.message_id)) return false;
        seen.add(m.message_id);
        return true;
      }),
    )
    .reverse()
    .flat();
}

export function useSessionOverviewMessages(
  open: boolean,
  session: LocalSessionSummary | null,
  supplied?: LocalSessionMessage[],
) {
  const [result, setResult] = useState<{
    key: string;
    messages: LocalSessionMessage[];
    failed?: boolean;
  } | null>(null);
  const key = session?.session_key;
  const agent = session?.agent_id;
  const thread = session?.thread_id;
  const isChat = session?.provider === "oteam";
  useEffect(() => {
    setResult(null);
    if (!open || supplied || !key) return;
    let cancelled = false;
    async function load(sessionKey: string) {
      if (isChat) {
        if (!agent || !thread) return EMPTY;
        return readChat(agent, thread, () => cancelled);
      }
      const cached = getCachedSessionDetail(sessionKey);
      if (cached) return cached.messages;
      const detail = await localSessionsApi.detail(sessionKey);
      if (!cancelled) setCachedSessionDetail(sessionKey, detail);
      return detail.messages;
    }
    void load(key).then(
      (messages) => {
        if (!cancelled) setResult({ key, messages });
      },
      () => {
        if (!cancelled) setResult({ key, messages: EMPTY, failed: true });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [open, supplied, key, isChat, agent, thread]);
  const current = result?.key === key ? result : null;
  return {
    messages: supplied ?? current?.messages ?? EMPTY,
    loading: Boolean(open && key && !supplied && !current),
    failed: Boolean(current?.failed),
  };
}
