import { describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../hooks/useChat";
import {
  findSpeakerTextToContinue,
  groupConsecutiveAssistantMessages,
  isRoomHostSpeaker,
  sameStreamingSpeaker,
  speakerTurnWasInterrupted,
} from "./messageGrouping";
import { splitAssistantTurn, stripHeartbeatTags } from "./messageContent";

function msg(
  role: ChatMessage["role"],
  id: string,
  extra?: Partial<ChatMessage>,
): ChatMessage {
  return {
    id,
    role,
    content: extra?.content ?? "",
    status: "done",
    timestamp: Date.now(),
    ...extra,
  };
}

describe("sameStreamingSpeaker", () => {
  it("keeps unlabeled host tokens together and splits a member", () => {
    expect(sameStreamingSpeaker(undefined, undefined)).toBe(true);
    expect(sameStreamingSpeaker("doctor", "doctor")).toBe(true);
    expect(sameStreamingSpeaker(undefined, "doctor")).toBe(false);
    expect(sameStreamingSpeaker("doctor", undefined)).toBe(false);
    expect(sameStreamingSpeaker("doctor", "host")).toBe(false);
  });

  it("aliases unlabeled tokens to the room host in 1:1", () => {
    expect(sameStreamingSpeaker("host", undefined, "host")).toBe(true);
    expect(sameStreamingSpeaker(undefined, "host", "host")).toBe(true);
    expect(sameStreamingSpeaker("host", "host", "host")).toBe(true);
    expect(sameStreamingSpeaker("doctor", undefined, "host")).toBe(false);
    expect(sameStreamingSpeaker("host", "doctor", "host")).toBe(false);
  });

  it("does not treat a missing id as the room host in a team room", () => {
    expect(sameStreamingSpeaker("host", undefined, "host", true)).toBe(false);
    expect(sameStreamingSpeaker(undefined, "host", "host", true)).toBe(false);
    expect(sameStreamingSpeaker("host", "host", "host", true)).toBe(true);
    expect(sameStreamingSpeaker("doctor", undefined, "host", true)).toBe(false);
    expect(sameStreamingSpeaker("host", "doctor", "host", true)).toBe(false);
  });
});

describe("isRoomHostSpeaker", () => {
  it("treats unlabeled tokens and the room id as the host", () => {
    expect(isRoomHostSpeaker(undefined, "host")).toBe(true);
    expect(isRoomHostSpeaker("host", "host")).toBe(true);
    expect(isRoomHostSpeaker("doctor", "host")).toBe(false);
  });
});

describe("groupConsecutiveAssistantMessages", () => {
  it("renders concurrent private reports separately from a progress reply and each other", () => {
    const groups = groupConsecutiveAssistantMessages([
      msg("assistant", "progress", { content: "还在执行" }),
      msg("assistant", "handoff:first:1:1", { content: "第一件结果" }),
      msg("assistant", "handoff:second:1:1", { content: "第二件结果" }),
    ]);
    expect(groups.map((g) => g.messages.map((m) => m.content))).toEqual([
      ["还在执行"],
      ["第一件结果"],
      ["第二件结果"],
    ]);
  });

  it("keeps tool-role rows inside the assistant turn", () => {
    const groups = groupConsecutiveAssistantMessages([
      msg("user", "u1", { content: "hi" }),
      msg("assistant", "a1", {
        toolData: { name: "read_file", arguments: "{}" },
      }),
      msg("tool", "t1", {
        toolData: { name: "read_file", output: "ok" },
      }),
      msg("assistant", "a2", {
        content: "done",
        contentBlocks: [{ type: "thinking", content: "…" }],
      }),
    ]);

    expect(groups).toHaveLength(2);
    expect(groups[0].messages.map((m) => m.id)).toEqual(["u1"]);
    expect(groups[1].isGroup).toBe(true);
    expect(groups[1].messages.map((m) => m.id)).toEqual(["a1", "t1", "a2"]);
  });

  it("splits wrap-up from the host dispatch group", () => {
    const groups = groupConsecutiveAssistantMessages([
      msg("assistant", "host1", { content: "I will ask" }),
      msg("assistant", "wrap", {
        content: "here is the summary",
        teamWrapup: true,
      }),
    ]);
    expect(groups.map((group) => group.messages.map((m) => m.id))).toEqual([
      ["host1"],
      ["wrap"],
    ]);
  });

  it("keeps a 1:1 ask_agent turn in one group", () => {
    const groups = groupConsecutiveAssistantMessages([
      msg("assistant", "host1", { content: "I will ask" }),
      msg("assistant", "tool", {
        toolData: { name: "ask_agent", arguments: "{}", output: "queued" },
      }),
      msg("assistant", "host2", { content: "here is the summary" }),
    ]);
    expect(groups.map((group) => group.messages.map((m) => m.id))).toEqual([
      ["host1", "tool", "host2"],
    ]);
  });

  it("keeps unlabeled and host-stamped rows together in a 1:1 room", () => {
    const groups = groupConsecutiveAssistantMessages(
      [
        msg("assistant", "a1", { content: "first" }),
        msg("assistant", "a2", {
          content: "second",
          speakerAgentId: "C9EBEC",
        }),
      ],
      "C9EBEC",
    );
    expect(groups.map((group) => group.messages.map((m) => m.id))).toEqual([
      ["a1", "a2"],
    ]);
  });

  it("splits consecutive assistants when the team speaker changes", () => {
    const groups = groupConsecutiveAssistantMessages([
      msg("user", "u1", { content: "ask the doctor" }),
      msg("assistant", "host1", { content: "I will ask" }),
      msg("assistant", "member1", {
        content: "take rest",
        speakerAgentId: "doctor",
      }),
      msg("assistant", "host2", {
        content: "here is the summary",
        speakerAgentId: "host",
      }),
    ]);
    expect(groups.map((group) => group.messages.map((m) => m.id))).toEqual([
      ["u1"],
      ["host1"],
      ["member1"],
      ["host2"],
    ]);
  });

  it("continues the speaker text bubble even if it is not last", () => {
    const messages = [
      msg("assistant", "host", { content: "I will ask" }),
      msg("assistant", "member", {
        content: "please ",
        speakerAgentId: "doctor",
        status: "done",
      }),
    ];
    expect(findSpeakerTextToContinue(messages, "doctor")).toBe(1);
    expect(findSpeakerTextToContinue(messages, undefined)).toBe(0);
  });

  it("walks past another speaker instead of opening a new bubble", () => {
    const messages = [
      msg("assistant", "host1", { content: "I" }),
      msg("assistant", "member1", {
        content: "please",
        speakerAgentId: "doctor",
      }),
      msg("assistant", "host2", { content: " will" }),
      msg("assistant", "member2", {
        content: " rest",
        speakerAgentId: "doctor",
      }),
    ];
    expect(findSpeakerTextToContinue(messages, undefined)).toBe(2);
    expect(findSpeakerTextToContinue(messages, "doctor")).toBe(3);
  });

  it("still starts a new bubble after this speaker's own tool", () => {
    const messages = [
      msg("assistant", "host", { content: "I will ask" }),
      msg("assistant", "tool", {
        toolData: { name: "ask_agent", arguments: "{}" },
      }),
      msg("assistant", "member", {
        content: "please",
        speakerAgentId: "doctor",
      }),
    ];
    expect(findSpeakerTextToContinue(messages, undefined)).toBe(-1);
    expect(findSpeakerTextToContinue(messages, "doctor")).toBe(2);
    expect(
      findSpeakerTextToContinue(messages, undefined, undefined, {
        continueThroughTools: ["ask_agent"],
      }),
    ).toBe(0);
  });

  it("keeps a team member answer on one bubble across completed tools", () => {
    const messages = [
      msg("assistant", "member", {
        content: "我先查一下",
        speakerAgentId: "doctor",
        status: "done",
      }),
      msg("assistant", "tool", {
        toolData: {
          name: "read_file",
          arguments: "{}",
          output: "labs ok",
        },
        speakerAgentId: "doctor",
      }),
    ];
    expect(
      findSpeakerTextToContinue(messages, "doctor", "host", {
        teamRoom: true,
        continueThroughTools: ["ask_agent"],
      }),
    ).toBe(0);
    // Host still treats completed tools as a break.
    expect(
      findSpeakerTextToContinue(
        [
          msg("assistant", "host", {
            content: "稍等",
            speakerAgentId: "host",
            status: "done",
          }),
          msg("assistant", "tool", {
            toolData: {
              name: "ask_agent",
              arguments: "{}",
              output: "queued",
            },
            speakerAgentId: "host",
          }),
        ],
        "host",
        "host",
        { teamRoom: true, continueThroughTools: ["ask_agent"] },
      ),
    ).toBe(-1);
  });

  it("treats a completed ask_agent as a turn break", () => {
    const messages = [
      msg("assistant", "host", { content: "I will ask" }),
      msg("assistant", "tool", {
        toolData: { name: "ask_agent", arguments: "{}", output: "queued" },
      }),
      msg("assistant", "member", {
        content: "please",
        speakerAgentId: "doctor",
      }),
    ];
    expect(
      findSpeakerTextToContinue(messages, undefined, undefined, {
        continueThroughTools: ["ask_agent"],
      }),
    ).toBe(-1);
    expect(speakerTurnWasInterrupted(messages, 0, undefined)).toBe(true);
  });

  it("does not resume a prior turn after a user message", () => {
    const messages = [
      msg("assistant", "old", { content: "before" }),
      msg("user", "u1", { content: "again" }),
      msg("assistant", "member", {
        content: "please",
        speakerAgentId: "doctor",
      }),
    ];
    expect(findSpeakerTextToContinue(messages, undefined)).toBe(-1);
    expect(findSpeakerTextToContinue(messages, "doctor")).toBe(2);
  });

  it("does not continue a stamped host bubble from an unlabeled token", () => {
    const messages = [
      msg("assistant", "host", {
        content: "I will ask",
        speakerAgentId: "host",
      }),
      msg("assistant", "member", {
        content: "please",
        speakerAgentId: "doctor",
      }),
    ];
    expect(
      findSpeakerTextToContinue(messages, undefined, "host", {
        teamRoom: true,
      }),
    ).toBe(-1);
    expect(findSpeakerTextToContinue(messages, "host", "host")).toBe(0);
    expect(findSpeakerTextToContinue(messages, "doctor", "host")).toBe(1);
  });

  it("continues a stamped 1:1 host bubble from an unlabeled token", () => {
    const messages = [
      msg("assistant", "host", {
        content: "Hello",
        speakerAgentId: "C9EBEC",
      }),
    ];
    expect(findSpeakerTextToContinue(messages, undefined, "C9EBEC")).toBe(0);
  });

  it("continues the answer that was already on screen, not the approval card", () => {
    const messages = [
      msg("assistant", "text", {
        content: "磁盘还剩 8G",
        speakerAgentId: "doctor",
      }),
      msg("assistant", "card", {
        speakerAgentId: "doctor",
        hitlData: {
          action_requests: [{ name: "execute", args: {} }],
          status: "approved",
        },
      }),
    ];
    expect(
      findSpeakerTextToContinue(messages, "doctor", "host", {
        teamRoom: true,
      }),
    ).toBe(0);
    const plain = [
      msg("assistant", "text", { content: "磁盘还剩 8G" }),
      msg("assistant", "card", {
        hitlData: {
          action_requests: [{ name: "execute", args: {} }],
          status: "approved",
        },
      }),
    ];
    expect(findSpeakerTextToContinue(plain, undefined, "host")).toBe(0);
  });

  it("merges split member texts into one answer bubble", () => {
    const split = splitAssistantTurn([
      msg("assistant", "m1", {
        content: "please ",
        speakerAgentId: "doctor",
      }),
      msg("assistant", "m2", {
        content: "rest",
        speakerAgentId: "doctor",
      }),
    ]);
    expect(split.answerMessage?.content).toBe("please rest");
  });

  it("keeps member narration across tool rounds in the answer", () => {
    const split = splitAssistantTurn([
      msg("assistant", "m1", {
        content: "我先查一下资料",
        speakerAgentId: "doctor",
      }),
      msg("assistant", "tool", {
        speakerAgentId: "doctor",
        toolData: { name: "read_file", arguments: "{}", output: "ok" },
      }),
      msg("assistant", "m2", {
        content: "结论如下",
        speakerAgentId: "doctor",
      }),
    ]);
    expect(split.answerMessage?.content).toBe("我先查一下资料 结论如下");
  });

  it("keeps a stream error out of the joined answer", () => {
    const split = splitAssistantTurn([
      msg("assistant", "m1", { content: "先看一下日志" }),
      msg("assistant", "err", {
        content:
          "LLM call failed: LengthFinishReasonError('length limit was reached')",
        status: "error",
      }),
    ]);
    expect(split.answerMessage?.content).toBe("先看一下日志");
    expect(split.answerMessage?.status).not.toBe("error");
    expect(split.errorMessages).toHaveLength(1);
    expect(split.errorMessages?.[0]?.content).toBe(
      "LLM call failed: LengthFinishReasonError('length limit was reached')",
    );
  });

  it("keeps a 1:1 ReAct conclusion as the answer", () => {
    const split = splitAssistantTurn([
      msg("assistant", "host1", { content: "I will ask" }),
      msg("assistant", "tool", {
        toolData: { name: "ask_agent", arguments: "{}", output: "queued" },
      }),
      msg("assistant", "host2", { content: "here is the summary" }),
    ]);
    expect(split.answerMessage?.content).toBe("here is the summary");
  });

  it("does not join an identical host dispatch twice", () => {
    const split = splitAssistantTurn([
      msg("assistant", "h1", {
        content: "已安排临床助手为您整理心脏病的治疗方案，稍等片刻。",
        speakerAgentId: "host",
      }),
      msg("assistant", "h2", {
        content: "已安排临床助手为您整理心脏病的治疗方案，稍等片刻。",
        speakerAgentId: "host",
      }),
    ]);
    expect(split.answerMessage?.content).toBe(
      "已安排临床助手为您整理心脏病的治疗方案，稍等片刻。",
    );
  });

  it("still splits on user messages", () => {
    const groups = groupConsecutiveAssistantMessages([
      msg("assistant", "a1", { content: "one" }),
      msg("user", "u1", { content: "again" }),
      msg("assistant", "a2", { content: "two" }),
    ]);
    expect(groups).toHaveLength(3);
    expect(groups[1].messages[0].id).toBe("u1");
  });
});

describe("stripHeartbeatTags", () => {
  it("strips trailing automation heartbeat blocks while keeping report content", () => {
    const raw =
      "GitHub 周报正文。\n\n<heartbeat> <automation_id>github</automation_id> <decision>NOTIFY</decision> <message>已整理</message>\n</heartbeat>";
    expect(stripHeartbeatTags(raw)).toBe("GitHub 周报正文。");
  });

  it("hides incomplete streaming heartbeat blocks outside code fences", () => {
    const streaming =
      "GitHub 周报正文。\n<heartbeat> <automation_id>github</automation_id>";
    expect(stripHeartbeatTags(streaming)).toBe("GitHub 周报正文。");
  });

  it("preserves heartbeat examples inside fenced code blocks", () => {
    const codeSample =
      "示例：\n```xml\n<heartbeat><automation_id>demo</automation_id></heartbeat>\n```";
    expect(stripHeartbeatTags(codeSample)).toBe(codeSample);
  });

  it("extracts NOTIFY message when heartbeat is the only content and drops SILENT", () => {
    expect(
      stripHeartbeatTags(
        "<heartbeat><decision>NOTIFY</decision><message>通知摘要</message></heartbeat>",
      ),
    ).toBe("通知摘要");
    expect(
      stripHeartbeatTags("<heartbeat><decision>SILENT</decision></heartbeat>"),
    ).toBe("");
  });

  it("strips oai-mem-citation, orphan closing tags, and ::directive lines", () => {
    const raw = [
      "</rollout_ids> </oai-mem-citation>",
      '::browser-complete{title="Checked browser access availability"}',
      "正常回复内容。",
      "<oai-mem-citation> <citation_entries> MEMORY.md:42-45 </citation_entries> <rollout_ids> abc </rollout_ids> </oai-mem-citation>",
    ].join("\n");
    expect(stripHeartbeatTags(raw)).toBe("正常回复内容。");
  });
});

describe("long assistant turns", () => {
  it("copies each turn without repeatedly normalizing identical speaker IDs", () => {
    const rows = Array.from({ length: 128 }, (_, i) =>
      msg(i % 2 ? "assistant" : "tool", String(i), {
        speakerAgentId: " host ",
      }),
    );
    Object.freeze(rows);
    const trim = vi.spyOn(String.prototype, "trim");
    try {
      const groups = groupConsecutiveAssistantMessages(rows, "host");
      const trimCount = trim.mock.calls.length;
      expect(trimCount).toBeLessThanOrEqual(2);
      expect(groups).toHaveLength(1);
      expect(groups[0].messages).not.toBe(rows);
      expect(groups[0].messages).toHaveLength(rows.length);
      expect(groups[0].messages[0]).toBe(rows[0]);
      groups[0].messages.pop();
      expect(rows).toHaveLength(128);
    } finally {
      trim.mockRestore();
    }
  });

  it("does not scan the list of resumable tools for every in-flight call", () => {
    const names = ["first", "second", "last"];
    let reads = 0;
    Object.defineProperty(names, 0, {
      get() {
        reads++;
        return "first";
      },
    });
    const messages = [
      msg("assistant", "reply"),
      ...Array.from({ length: 100 }, (_, i) =>
        msg("assistant", String(i), {
          toolData: { name: "last", arguments: "{}" },
        }),
      ),
    ];
    expect(
      findSpeakerTextToContinue(messages, undefined, undefined, {
        continueThroughTools: names,
      }),
    ).toBe(0);
    expect(reads).toBeLessThanOrEqual(1);
  });

  it("checks each wrap-up boundary without rescanning the group", () => {
    let reads = 0;
    const messages = Array.from({ length: 128 }, (_, i) =>
      Object.defineProperty(
        msg(i % 2 ? "assistant" : "tool", String(i)),
        "teamWrapup",
        {
          get() {
            reads++;
            return i >= 100 && i < 120;
          },
        },
      ),
    );
    const groups = groupConsecutiveAssistantMessages(messages);
    expect(groups.map((group) => group.messages.length)).toEqual([100, 20, 8]);
    expect(reads).toBeLessThanOrEqual(2 * messages.length);
  });

  it("stops at the most recent matching text or blocking tool", () => {
    let reads = 0;
    const older = Object.defineProperty(msg("assistant", "earlier"), "role", {
      get() {
        reads++;
        return "assistant";
      },
    });
    const reply = msg("assistant", "answer");
    const other = msg("assistant", "side", { speakerAgentId: "other" });
    const tool = msg("assistant", "tool", {
      toolData: { name: "ask_agent", arguments: "{}", output: "done" },
    });
    const options = { continueThroughTools: ["ask_agent"] };
    expect(findSpeakerTextToContinue([older, reply, other])).toBe(1);
    expect(
      findSpeakerTextToContinue(
        [older, tool, other],
        undefined,
        undefined,
        options,
      ),
    ).toBe(-1);
    expect(reads).toBe(0);
  });
});
