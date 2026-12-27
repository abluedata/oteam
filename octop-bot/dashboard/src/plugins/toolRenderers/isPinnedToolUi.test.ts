import { describe, expect, it, vi } from "vitest";
import { parseOctopToolOutput } from "./parseToolOutput";
import { isPinnedToolUiMessage, partitionPinnedTools } from "./isPinnedToolUi";
import { registerToolRenderer, unregisterPluginRenderers } from "./registry";
import type { ChatMessage } from "../../pages/Chat/hooks/useChat";
import {
  countProcessStats,
  type AssistantTurnSplit,
} from "../../pages/Chat/utils/messageContent";

describe("parseOctopToolOutput object input", () => {
  it("accepts already-parsed envelope objects", () => {
    const parsed = parseOctopToolOutput({
      octop_ui: { renderer: "demo_card", version: 1 },
      data: { title: "Hello", count: 1 },
      text: "Hello",
    });
    expect(parsed.octopUi?.renderer).toBe("demo_card");
    expect(parsed.data).toEqual({ title: "Hello", count: 1 });
  });
});

describe("isPinnedToolUiMessage", () => {
  it("does not parse ordinary text or arrays when looking for an object envelope", () => {
    const parse = vi.spyOn(JSON, "parse");
    try {
      for (const output of [
        "file content",
        ' [ {"octop_ui": {}} ]',
        '"text"',
        "42",
      ]) {
        const msg = { toolData: { name: "plain", output } } as ChatMessage;
        expect(isPinnedToolUiMessage(msg)).toBe(false);
        expect(parse).not.toHaveBeenCalledWith(output);
      }
    } finally {
      parse.mockRestore();
    }
  });

  it("parses an unchanged output once and respects changes to the same tool", () => {
    const output =
      ' \n\t{"octop_ui":{"renderer":"chart"},"data":{"items":[1]}}';
    const toolData = { name: "statistics", output };
    const msg = { toolData } as ChatMessage;
    const parse = vi.spyOn(JSON, "parse");
    try {
      expect(isPinnedToolUiMessage(msg)).toBe(true);
      expect(isPinnedToolUiMessage({ ...msg })).toBe(true);
      expect(parse.mock.calls.filter(([text]) => text === output)).toHaveLength(
        1,
      );
      toolData.output = output.replace("[1]", "[]");
      expect(isPinnedToolUiMessage(msg)).toBe(false);
      toolData.output = "{incomplete";
      expect(isPinnedToolUiMessage(msg)).toBe(false);
      toolData.output = output;
      expect(isPinnedToolUiMessage(msg)).toBe(true);
    } finally {
      parse.mockRestore();
    }
  });

  it("consults the live registry when cached JSON has no renderer hint", () => {
    const name = "test_dynamic_panel";
    const toolData = { name, output: '{"data":{"count":1}}' };
    const msg = { toolData } as ChatMessage;
    expect(isPinnedToolUiMessage(msg)).toBe(false);
    try {
      registerToolRenderer({
        pluginId: name,
        id: "dynamic_panel",
        tools: [name],
        component: () => null,
      });
      expect(isPinnedToolUiMessage(msg)).toBe(true);
      toolData.name = "other";
      expect(isPinnedToolUiMessage(msg)).toBe(false);
      toolData.name = name;
      expect(isPinnedToolUiMessage(msg)).toBe(true);
    } finally {
      unregisterPluginRenderers(name);
    }
    expect(isPinnedToolUiMessage(msg)).toBe(false);
  });

  it("pins messages whose output has octop_ui", () => {
    const msg = {
      id: "1",
      role: "assistant",
      content: "",
      timestamp: 0,
      toolData: {
        name: "demo_ui_card",
        output: JSON.stringify({
          octop_ui: { renderer: "demo_card" },
          data: { title: "T", count: 1 },
        }),
      },
    } as ChatMessage;
    expect(isPinnedToolUiMessage(msg)).toBe(true);
  });

  it("does not pin plain tool output", () => {
    const msg = {
      id: "2",
      role: "assistant",
      content: "",
      timestamp: 0,
      toolData: { name: "echo", output: "hello" },
    } as ChatMessage;
    expect(isPinnedToolUiMessage(msg)).toBe(false);
  });

  it("does not pin empty or failed hot-list cards", () => {
    const msg = {
      id: "3",
      role: "assistant",
      content: "",
      timestamp: 0,
      toolData: {
        name: "get_hot_topics",
        output: JSON.stringify({
          octop_ui: { renderer: "hot_topics_list" },
          data: { source: "weibo", items: [], error: "403 Forbidden" },
        }),
      },
    } as ChatMessage;
    expect(isPinnedToolUiMessage(msg)).toBe(false);
  });
});

describe("partitionPinnedTools + process summary counts", () => {
  it("keeps pinned tools in full-split counts after they leave the fold", () => {
    const toolMsg = {
      id: "tool-1",
      role: "assistant",
      content: "",
      timestamp: 0,
      toolData: {
        name: "get_server_status",
        output: JSON.stringify({
          octop_ui: { renderer: "server_status_card" },
          data: { ok: true },
        }),
      },
    } as ChatMessage;

    const split: AssistantTurnSplit = {
      tools: [toolMsg],
      thinkings: [
        { messageId: "t1", content: "think A" },
        { messageId: "t2", content: "think B" },
      ],
      processSteps: [
        {
          kind: "thinking",
          item: { messageId: "t1", content: "think A" },
        },
        { kind: "tool", message: toolMsg },
        {
          kind: "thinking",
          item: { messageId: "t2", content: "think B" },
        },
      ],
      answerMessage: null,
    };

    const { pinned, folded } = partitionPinnedTools(split);
    expect(pinned).toHaveLength(1);
    expect(folded.tools).toHaveLength(0);
    // Fold alone would wrongly drop the tool from the headline.
    expect(countProcessStats(folded)).toEqual({
      toolCount: 0,
      thinkingCount: 2,
    });
    // Headline must use the full turn so the tool still counts.
    expect(countProcessStats(split)).toEqual({
      toolCount: 1,
      thinkingCount: 2,
    });
  });
});
