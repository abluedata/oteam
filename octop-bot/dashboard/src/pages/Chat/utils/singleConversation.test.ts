import { describe, expect, it } from "vitest";
import type { OctopAgent } from "../../../context/AgentContext";
import {
  isSingleConversation,
  waitingForChatAgent,
} from "./singleConversation";

const local = { agent_id: "editor", is_owner: true } as OctopAgent;
describe("single chat by owned local expert", () => {
  it("applies to the chief and owned experts including shared-out and managed experts", () => {
    expect(
      isSingleConversation({ ...local, is_owner: undefined }, "editor"),
    ).toBe(true);
    expect(isSingleConversation(local, "chief")).toBe(true);
    expect(isSingleConversation({ ...local, is_shared: true }, "chief")).toBe(
      true,
    );
    expect(
      isSingleConversation(
        { ...local, kind: "managed", config: { managed_runner: "codex" } },
        "chief",
      ),
    ).toBe(true);
  });
  it("waits for an owned expert's first workspace before enabling a blank send", () => {
    expect(waitingForChatAgent(local, false, undefined, true)).toBe(true);
    expect(waitingForChatAgent(local, false, "chief", true)).toBe(false);
    expect(waitingForChatAgent(local, false, undefined, false)).toBe(false);
    expect(waitingForChatAgent(null, true, undefined, false)).toBe(true);
    expect(waitingForChatAgent(null, false, undefined, true)).toBe(true);
    for (const other of [
      { ...local, is_owner: false },
      { ...local, kind: "team" },
      { ...local, bridge: true },
    ])
      expect(waitingForChatAgent(other, false, undefined, true)).toBe(false);
  });
  it("leaves missing, unowned, team and bridge agents alone", () => {
    expect(isSingleConversation(undefined, "chief")).toBe(false);
    expect(isSingleConversation(local, null)).toBe(false);
    expect(isSingleConversation(local, "")).toBe(false);
    for (const other of [
      { ...local, is_owner: false, is_shared: true },
      { ...local, is_owner: undefined },
      { ...local, kind: "team" },
      { ...local, bridge: true },
      { ...local, agent_id: "bridge:peer:expert" },
    ])
      expect(isSingleConversation(other, "chief")).toBe(false);
  });
});
