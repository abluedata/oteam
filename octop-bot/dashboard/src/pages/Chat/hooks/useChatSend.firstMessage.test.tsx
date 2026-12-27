import { act, renderHook } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import * as chatStore from "./chatStore";
import { useSendMessage } from "./useSendMessage";
import { useChatSend } from "./useChatSend";
import { useChatMessageQueue } from "./useChatMessageQueue";
import type { ConversationMode } from "../utils/conversationMode";
import { PENDING_THREAD_ID } from "../constants";
import { bindPrivateChatBrowser } from "../../../utils/browserProfile";

const navigate = vi.fn();
vi.mock("../ChatRouteContext", () => ({ useChatNavigate: () => navigate }));
vi.mock("../../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 17 }),
}));
vi.mock("@/utils/antdMessage", () => ({ message: { error: vi.fn() } }));

function renderChat(create: () => Promise<string>) {
  return renderHook(
    ({ agent }: { agent: string }) =>
      useChatSend({
        resolvedAgentId: agent,
        activeThreadId: null,
        selectedModel: null,
        selectedConnectors: [],
        selectedKnowledgeBaseIds: [],
        reasoningMode: "auto",
        reasoningEffort: null,
        sendMessage: useSendMessage(),
        createSession: () => ({
          session: {
            id: PENDING_THREAD_ID,
            threadId: "",
            channelType: "dashboard",
            name: "",
            updatedAt: null,
          },
          resolvedId: create(),
        }),
        t: i18n.t,
      }),
    { wrapper: MemoryRouter, initialProps: { agent: "chief" } },
  );
}

describe("first chat message", () => {
  beforeEach(() => {
    navigate.mockClear();
    vi.spyOn(chatStore, "sendTurn").mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    chatStore.removeSession("thread-1");
    chatStore.removeSession("thread-2");
  });

  it.each([
    ["ask", "", false],
    ["plan", "", true],
    ["craft", "plan", true],
  ] as const)(
    "keeps queued private turns restricted after switching modes (%s/%s)",
    (mode, acpMode, image) => {
      vi.useFakeTimers();
      try {
        const { result, rerender } = renderHook(
          ({ streaming }: { streaming: boolean }) => {
            const conversationMode: ConversationMode = streaming
              ? mode
              : "craft";
            const sessionMode = streaming ? acpMode : "default";
            const { handleSend } = useChatSend({
              resolvedAgentId: "chief",
              activeThreadId: "thread-1",
              selectedModel: null,
              selectedConnectors: [],
              selectedKnowledgeBaseIds: [],
              reasoningMode: "auto",
              reasoningEffort: null,
              conversationMode,
              sessionMode,
              sendMessage: useSendMessage(),
              createSession: vi.fn(),
              t: i18n.t,
            });
            return useChatMessageQueue({
              agentId: "chief",
              threadId: "thread-1",
              isStreaming: streaming,
              isThreadStreaming: () => false,
              conversationMode,
              sessionMode,
              onFlush(item, ctx) {
                return (
                  handleSend(item.text, item.attachments, {
                    threadId: ctx.threadId,
                    agentId: ctx.agentId,
                    botBrowser: item.botBrowser,
                    ...item.restrictions,
                  }) === true
                );
              },
            });
          },
          { wrapper: MemoryRouter, initialProps: { streaming: true } },
        );
        act(() => {
          result.current.enqueue({
            botBrowser: true,
            text: "@专家 看一下",
            attachments: image
              ? [
                  {
                    kind: "image",
                    url: "preview",
                    workspacePath: "inbound/a.png",
                  },
                ]
              : undefined,
          });
        });
        rerender({ streaming: false });
        act(() => {
          vi.runAllTimers();
        });
        expect(chatStore.sendTurn).toHaveBeenCalledTimes(1);
        const sent = vi.mocked(chatStore.sendTurn).mock.calls[0];
        expect(sent[17]).toBe(true);
        expect(sent[13]).toBe(acpMode || mode);
        expect(sent[16]).toBe(acpMode);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("does not share pending messages across two new chats", async () => {
    const create = vi
      .fn()
      .mockResolvedValueOnce("thread-1")
      .mockResolvedValueOnce("thread-2");
    const { result } = renderChat(create);
    await act(async () => {
      expect(await result.current.handleSend("first")).toBe(true);
      expect(await result.current.handleSend("second")).toBe(true);
    });
    expect(
      chatStore.getSnapshot("thread-1").messages.map((m) => m.content),
    ).toEqual(["first"]);
    expect(
      chatStore.getSnapshot("thread-2").messages.map((m) => m.content),
    ).toEqual(["second"]);
    expect(chatStore.getSnapshot(PENDING_THREAD_ID).messages).toHaveLength(0);
  });

  it("delivers a late first turn to the right private chat without stealing focus", async () => {
    const unbind = bindPrivateChatBrowser("chief", null);
    let resolve!: (id: string) => void;
    const { result, rerender } = renderChat(
      () =>
        new Promise<string>((r) => {
          resolve = r;
        }),
    );
    const sent = result.current.handleSend("first");
    rerender({ agent: "another" });
    unbind();
    await act(async () => {
      resolve("thread-1");
      expect(await sent).toBe(true);
    });
    expect(navigate).not.toHaveBeenCalled();
    expect(chatStore.sendTurn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(chatStore.sendTurn).mock.calls[0].slice(0, 3)).toEqual([
      "thread-1",
      "first",
      "chief",
    ]);
    expect(vi.mocked(chatStore.sendTurn).mock.calls[0].at(-1)).toBe(true);
  });

  it("rejects a failed create without clearing the original draft or changing route", async () => {
    const { result } = renderChat(async () => "");
    expect(await result.current.handleSend("keep this")).toBe(false);
    expect(chatStore.sendTurn).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });
});
