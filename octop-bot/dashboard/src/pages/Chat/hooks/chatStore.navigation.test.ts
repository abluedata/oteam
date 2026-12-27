import { expect, it, vi } from "vitest";
import {
  getSnapshot,
  ingestHarnessChunk,
  onSlashAction,
  removeSession,
} from "./chatStore";

it("keeps background replies without routing their commands to the visible chat", () => {
  const receive = vi.fn();
  const unsubscribe = onSlashAction(receive, "foreground");
  const change = {
    type: "slash_action" as const,
    action: "switch_agent",
    agent_id: "target",
  };
  const mode = {
    type: "slash_action" as const,
    action: "set_conversation_mode",
    mode: "plan",
  };
  try {
    ingestHarnessChunk("background", {
      type: "token",
      content: "still working",
    });
    ingestHarnessChunk("background", change);
    ingestHarnessChunk("background", mode);
    expect(getSnapshot("background").messages.at(-1)?.content).toBe(
      "still working",
    );
    expect(receive).not.toHaveBeenCalled();
    ingestHarnessChunk("foreground", change);
    ingestHarnessChunk("foreground", mode);
    expect(receive.mock.calls.map(([event]) => event.action)).toEqual([
      "switch_agent",
      "set_conversation_mode",
    ]);
    unsubscribe();
    ingestHarnessChunk("foreground", change);
    expect(receive).toHaveBeenCalledTimes(2);
  } finally {
    unsubscribe();
    removeSession("background");
    removeSession("foreground");
  }
});
