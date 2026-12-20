import { afterEach, describe, expect, it } from "vitest";
import { convertHistoryMessages } from "./useChat";
import { mergeHistoryWithLocalTail } from "../utils/mergeHistoryTail";
import {
  getSnapshot,
  invalidateHistory,
  isHistoryStale,
  prependHistoryMessages,
  removeSession,
  setHistoryPage,
  setMessages,
  type ChatMessage,
} from "./chatStore";

const SESSION = "test-thread-history";

function makeMessage(id: string): ChatMessage {
  return {
    id,
    role: "user",
    content: `message ${id}`,
    timestamp: Date.now(),
  };
}

describe("prependHistoryMessages", () => {
  afterEach(() => {
    removeSession(SESSION);
  });

  it("skips messages whose ids already exist in the session", () => {
    setHistoryPage(SESSION, [makeMessage("m25"), makeMessage("m26")], {
      hasMore: true,
      nextOffset: 25,
    });

    prependHistoryMessages(
      SESSION,
      [makeMessage("m24"), makeMessage("m25"), makeMessage("m23")],
      { hasMore: true, nextOffset: 50 },
    );

    const ids = getSnapshot(SESSION).messages.map((message) => message.id);
    expect(ids).toEqual(["m24", "m23", "m25", "m26"]);
  });

  it("updates pagination state even when all older messages are duplicates", () => {
    setHistoryPage(SESSION, [makeMessage("m1")], {
      hasMore: true,
      nextOffset: 25,
    });

    prependHistoryMessages(SESSION, [makeMessage("m1")], {
      hasMore: false,
      nextOffset: 50,
    });

    expect(getSnapshot(SESSION).messages).toHaveLength(1);
    expect(getSnapshot(SESSION).historyHasMore).toBe(false);
    expect(getSnapshot(SESSION).historyNextOffset).toBe(50);
  });

  it("keeps one call and its final failure across approval, pagination and refresh", () => {
    const call = {
      type: "tool_use",
      id: "one",
      name: "octop_bot_create",
      input: { name: "开发" },
    };
    const result = {
      type: "tool_result",
      id: "one",
      name: "unknown",
      output: "",
    };
    const older = convertHistoryMessages([
      { id: "user", role: "user", content: "创建专家" },
      { id: "start", role: "assistant", content: [call] },
      { id: "pause", role: "tool", content: [result] },
    ]);
    const latest = convertHistoryMessages([
      { id: "resume", role: "assistant", content: [{ ...call, input: {} }] },
      {
        id: "end",
        role: "tool",
        content: [
          { ...result, output: "permission denied", error_code: "tool_error" },
        ],
      },
      { id: "answer", role: "assistant", content: "未获授权" },
    ]);
    setHistoryPage(SESSION, latest, { hasMore: true, nextOffset: 3 });
    prependHistoryMessages(SESSION, older, { hasMore: false, nextOffset: 6 });
    const { messages } = getSnapshot(SESSION);
    expect(messages.map((m) => m.id)).toEqual(["user", "start", "answer"]);
    expect(messages[1]).toMatchObject({
      status: "error",
      toolData: {
        name: "octop_bot_create",
        arguments: JSON.stringify(call.input),
        output: "permission denied",
        errorCode: "tool_error",
      },
    });
    expect(mergeHistoryWithLocalTail(latest, messages)).toEqual(messages);
  });

  it("keeps tools with the same local ID separate across speakers and user turns", () => {
    const tool = { type: "tool_use", name: "read_file", id: "one", input: {} };
    const rows = convertHistoryMessages([
      { id: "first", role: "assistant", agent_id: "dev", content: [tool] },
      { id: "other", role: "assistant", agent_id: "qa", content: [tool] },
      { id: "next", role: "user", content: "继续" },
      { id: "second", role: "assistant", agent_id: "dev", content: [tool] },
    ]);
    expect(rows.map((m) => m.id)).toEqual(["first", "other", "next", "second"]);
  });
});

describe("invalidateHistory", () => {
  afterEach(() => {
    removeSession(SESSION);
  });

  it("refreshes a first-turn background reply even before any history page was read", () => {
    setMessages(SESSION, [makeMessage("first")]);
    expect(getSnapshot(SESSION).historyHydrated).toBe(false);
    invalidateHistory(SESSION);
    expect(isHistoryStale(SESSION)).toBe(true);
    expect(getSnapshot(SESSION).messages).toHaveLength(1);
  });

  it("marks a hydrated session stale without dropping its messages", () => {
    setHistoryPage(SESSION, [makeMessage("m1")], {
      hasMore: false,
      nextOffset: 1,
    });

    invalidateHistory(SESSION);

    expect(isHistoryStale(SESSION)).toBe(true);
    expect(getSnapshot(SESSION).messages).toHaveLength(1);
    expect(getSnapshot(SESSION).historyHydrated).toBe(true);
  });

  it("clears staleness once the next page lands", () => {
    setHistoryPage(SESSION, [], { hasMore: false, nextOffset: 0 });
    invalidateHistory(SESSION);

    setHistoryPage(SESSION, [makeMessage("m1")], {
      hasMore: false,
      nextOffset: 1,
    });

    expect(isHistoryStale(SESSION)).toBe(false);
  });

  it("ignores sessions that never loaded history", () => {
    invalidateHistory(SESSION);
    expect(isHistoryStale(SESSION)).toBe(false);
  });
});
