import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getSnapshot, ingestHarnessChunk, removeSession, setSessionTeamRoom } from "./chatStore";

const SESSION = "test-team-stream";

describe("team peer speaker attribution and errors", () => {
  afterEach(() => {
    removeSession(SESSION);
  });

  beforeEach(() => {
    setSessionTeamRoom(SESSION, true);
  });

  it("rewrites peer-local member speakers onto Bridge shadow ids", () => {
    ingestHarnessChunk(
      SESSION,
      {
        type: "token",
        content: "please rest",
        agent_id: "doctor",
      },
      "bridge:cid:host",
    );
    const { messages } = getSnapshot(SESSION);
    expect(
      messages.find((item) => item.content.includes("please rest"))
        ?.speakerAgentId,
    ).toBe("bridge:cid:doctor");
  });

  it("keeps solo ask_agent streaming during delegated peer hitl and attributes peer errors", () => {
    ingestHarnessChunk(SESSION, {
      type: "tool_call_chunk",
      id: "solo-ask",
      name: "ask_agent",
      args: '{"expert":"doctor"}',
    });
    ingestHarnessChunk(SESSION, {
      type: "hitl_required",
      agent_id: "doctor",
      request: {
        pending_id: "p-doc",
        action_requests: [{ name: "read_file", args: { path: "a.py" } }],
      },
    });
    ingestHarnessChunk(SESSION, {
      type: "error",
      agent_id: "doctor",
      message: "Operation not permitted",
    });

    const { messages } = getSnapshot(SESSION);
    const askTool = messages.find((m) => m.toolData?.name === "ask_agent");
    expect(askTool?.status).toBe("streaming");
    const hitl = messages.find((m) => m.hitlData?.pending_id === "p-doc");
    expect(hitl?.speakerAgentId).toBe("doctor");
    const err = messages.find((m) => m.status === "error");
    expect(err?.speakerAgentId).toBe("doctor");
    expect(err?.content).toBe("Operation not permitted");
  });
});
