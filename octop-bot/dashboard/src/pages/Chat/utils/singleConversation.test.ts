import { describe, expect, it } from "vitest";
import type { OctopAgent } from "../../../context/AgentContext";
import { isSingleConversation } from "./singleConversation";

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
