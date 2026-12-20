import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  localSessionsApi,
  type LocalSessionSummary,
} from "../../api/modules/localSessions";
import {
  octopThreadsApi,
  type OctopThreadHistory,
} from "../../api/modules/octopThreads";
import { removeSession, setHistoryPage } from "../Chat/hooks/chatStore";
import { clearSessionCaches } from "./sessionCaches";
import { useSessionOverviewMessages } from "./useSessionOverviewMessages";

function summary(thread: string): LocalSessionSummary {
  return {
    session_key: `oteam:agent:${thread}`,
    provider: "oteam",
    agent_id: "agent",
    thread_id: thread,
    native_id: thread,
  } as LocalSessionSummary;
}

describe("session transcript for overview and Markdown export", () => {
  afterEach(() => {
    removeSession("recent");
    clearSessionCaches();
    vi.restoreAllMocks();
  });

  it("reads older pages once, preserves live IDs and excludes tool output and system messages", async () => {
    setHistoryPage(
      "recent",
      [
        { id: "u2", role: "user", content: "next", timestamp: 24000 },
        {
          id: "tool",
          role: "assistant",
          content: "private output",
          toolData: { name: "test" },
          timestamp: 24500,
        },
        { id: "a2", role: "assistant", content: "visible", timestamp: 25000 },
      ],
      { hasMore: true, nextOffset: 25, nextCursor: "older" },
    );
    const history = vi.spyOn(octopThreadsApi, "history").mockResolvedValue({
      thread_id: "recent",
      messages: [
        { id: "s", role: "system", content: "internal" },
        { id: "u1", role: "user", content: "first" },
        { id: "a1", role: "assistant", content: "first answer" },
        { id: "u2", role: "user", content: "overlap" },
      ],
    });
    const { result, rerender } = renderHook(
      (open) => useSessionOverviewMessages(open, summary("recent")),
      { initialProps: false },
    );
    expect(history).not.toHaveBeenCalled();
    rerender(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(history).toHaveBeenCalledTimes(1);
    expect(history).toHaveBeenCalledWith("agent", "recent", {
      limit: 100,
      offset: 25,
      cursor: "older",
    });
    expect(result.current.messages.map((m) => m.content)).toEqual([
      "first",
      "first answer",
      "next",
      "visible",
    ]);
    expect(result.current.messages.at(-1)).toMatchObject({
      message_id: "a2",
      created_at: 25,
    });
  });

  it("never offers another session's transcript while a previous page is pending", async () => {
    let late!: (data: OctopThreadHistory) => void;
    vi.spyOn(octopThreadsApi, "history")
      .mockReturnValueOnce(
        new Promise((resolve) => {
          late = resolve;
        }),
      )
      .mockResolvedValueOnce({ thread_id: "other", messages: [] });
    const detail = vi.spyOn(localSessionsApi, "detail");
    const { result, rerender } = renderHook(
      (id) => useSessionOverviewMessages(true, summary(id)),
      { initialProps: "first" },
    );
    rerender("second");
    await waitFor(() => expect(result.current.failed).toBe(true));
    await act(async () =>
      late({
        thread_id: "first",
        messages: [{ role: "user", content: "old secret" }],
      }),
    );
    expect(result.current.messages).toEqual([]);
    expect(detail).not.toHaveBeenCalled();
  });

  it("serves the current transcript without re-fetching or disclosing it after a switch", async () => {
    setHistoryPage(
      "recent",
      [{ id: "q", role: "user", content: "draft", timestamp: 2000 }],
      { hasMore: false, nextOffset: 25 },
    );
    const history = vi.spyOn(octopThreadsApi, "history").mockResolvedValue({
      thread_id: "loading",
      messages: [],
      history_loading: true,
    });
    const { result, rerender } = renderHook(
      (id) => useSessionOverviewMessages(true, summary(id)),
      { initialProps: "recent" },
    );
    await waitFor(() => expect(result.current.messages).toHaveLength(1));
    expect(history).not.toHaveBeenCalled();
    rerender("loading");
    expect(result.current.messages).toEqual([]);
    await waitFor(() => expect(result.current.failed).toBe(true));
  });
});
