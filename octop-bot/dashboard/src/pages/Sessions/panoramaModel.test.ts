import { describe, expect, it } from "vitest";
import {
  filterPanoramaRows,
  mergePanoramaRows,
  type PanoramaRow,
} from "./panoramaModel";

const local: PanoramaRow = {
  id: "session-1",
  agentId: "a",
  threadId: "t",
  title: "本地会话",
  kind: "session",
  owner: "local",
  status: "running",
  engine: "Codex",
  updated: 10,
  started: null,
  workspace: "演示",
  href: "/sessions/s/example",
};
const chat: PanoramaRow = {
  ...local,
  id: "chat-a:t",
  kind: "chat",
  title: "助手对话",
  owner: "other",
  status: "waiting",
  started: 3,
  href: "/chat/a/t",
};
describe("panorama data", () => {
  it("merges the same agent/thread while retaining the original conversation and waiting state", () => {
    expect(mergePanoramaRows([local], [chat])).toEqual([
      expect.objectContaining({
        kind: "linked",
        owner: "other",
        status: "waiting",
        href: "/sessions/s/example",
        chatHref: "/chat/a/t",
        started: 3,
      }),
    ]);
  });
  it("keeps same IDs in different agents separate", () => {
    expect(
      mergePanoramaRows([local], [{ ...chat, agentId: "b" }]),
    ).toHaveLength(2);
  });
  it("distinguishes unknown local ownership and searches assistant names", () => {
    expect(
      filterPanoramaRows(
        [local, chat],
        {
          owner: "other",
          query: "设计",
          days: 7,
          engine: "",
          status: "",
          includeChats: true,
        },
        new Map([["a", "设计助手"]]),
        20,
      ),
    ).toEqual([chat]);
  });
});
