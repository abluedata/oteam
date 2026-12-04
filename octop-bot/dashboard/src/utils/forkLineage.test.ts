import { beforeEach, describe, expect, it } from "vitest";
import {
  dismissForkLineage,
  getForkLineage,
  readForkLineageMap,
  saveForkLineage,
} from "./forkLineage";

describe("forkLineage", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it("saves, reads, and dismisses fork lineage records", () => {
    saveForkLineage({
      forkedThreadId: "th_fork_2",
      sourceThreadId: "th_orig_1",
      sourceTitle: "友好问候",
      agentId: "bot_chief",
      copiedMessages: 4,
      createdAt: 1000,
    });

    const record = getForkLineage("th_fork_2");
    expect(record).toMatchObject({
      forkedThreadId: "th_fork_2",
      sourceThreadId: "th_orig_1",
      sourceTitle: "友好问候",
      agentId: "bot_chief",
      copiedMessages: 4,
    });
    expect(readForkLineageMap()["th_fork_2"]).toBeDefined();

    dismissForkLineage("th_fork_2");
    expect(getForkLineage("th_fork_2")?.dismissed).toBe(true);
  });

  it("ignores self-referential thread ids", () => {
    saveForkLineage({
      forkedThreadId: "same_id",
      sourceThreadId: "same_id",
      sourceTitle: "同名",
      agentId: "bot_chief",
      copiedMessages: 0,
      createdAt: 1000,
    });
    expect(getForkLineage("same_id")).toBeNull();
  });
});
