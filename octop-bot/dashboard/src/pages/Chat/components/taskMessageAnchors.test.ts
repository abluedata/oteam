import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import type { ChatMessage } from "../hooks/sseHelpers";
import { groupConsecutiveAssistantMessages } from "../utils/messageGrouping";
import {
  anchorTasksToMessageGroups,
  useAnchoredTaskSlots,
  latestAnchorMessageId,
} from "./taskMessageAnchors";

const BASE_SEC = 1_765_580_000;

function msg(
  id: string,
  role: "user" | "assistant",
  offsetSec: number,
): ChatMessage {
  return {
    id,
    role,
    content: id,
    timestamp: offsetSec > 0 ? (BASE_SEC + offsetSec) * 1000 : offsetSec,
  };
}

function task(
  group_id: string,
  offsetSec: number,
  extra?: Partial<LinkedTaskMessage>,
): LinkedTaskMessage {
  return {
    link_id: 1,
    group_id,
    source_kind: "chat_thread",
    source_id: "thread-1",
    agent_id: "main",
    title: group_id,
    workspace_id: "ws-1",
    project_id: "xiao-o",
    status: "completed",
    generation: 1,
    requirements_version: 1,
    decider_id: 1,
    revoked: false,
    run_id: "run-1",
    can_stop: false,
    personal_chat: true,
    pending: [],
    created_at: offsetSec > 0 ? BASE_SEC + offsetSec : 0,
    ...extra,
  };
}

describe("taskMessageAnchors", () => {
  it("anchors tasks by exact source_message_id after the turn's assistant reply", () => {
    const messages = [
      msg("u1", "user", 10),
      msg("a1", "assistant", 12),
      msg("u2", "user", 40),
      msg("a2", "assistant", 42),
    ];
    const groups = groupConsecutiveAssistantMessages(messages);
    const { byGroupIndex, unanchored } = anchorTasksToMessageGroups(groups, [
      task("t1", 15, { source_message_id: "u1" }),
    ]);

    expect(unanchored).toEqual([]);
    expect(byGroupIndex.get(1)?.map((t) => t.group_id)).toEqual(["t1"]);
    expect(byGroupIndex.get(3)).toBeUndefined();
  });

  it("anchors legacy tasks without source_message_id to their matching turns by timestamp", () => {
    const messages = [
      msg("u1", "user", 10),
      msg("a1", "assistant", 11),
      msg("u2", "user", 30),
      msg("a2", "assistant", 31),
      msg("u3", "user", 60),
      msg("a3", "assistant", 61),
    ];
    const groups = groupConsecutiveAssistantMessages(messages);
    const { byGroupIndex, unanchored } = anchorTasksToMessageGroups(groups, [
      task("t1", 12),
      task("t2", 32),
      task("t3", 62),
    ]);

    expect(unanchored).toEqual([]);
    expect(byGroupIndex.get(1)?.map((t) => t.group_id)).toEqual(["t1"]);
    expect(byGroupIndex.get(3)?.map((t) => t.group_id)).toEqual(["t2"]);
    expect(byGroupIndex.get(5)?.map((t) => t.group_id)).toEqual(["t3"]);
  });

  it("places tasks before a separate handoff summary bubble in the same turn", () => {
    const messages = [
      msg("u1", "user", 10),
      { ...msg("a1", "assistant", 12), turnId: "turn-1" },
      { ...msg("handoff:r1:1:1", "assistant", 25), turnId: "turn-bg" },
      msg("u2", "user", 50),
    ];
    const groups = groupConsecutiveAssistantMessages(messages);
    const { byGroupIndex } = anchorTasksToMessageGroups(groups, [
      task("t1", 13, { source_message_id: "u1" }),
    ]);

    expect(byGroupIndex.get(1)?.map((t) => t.group_id)).toEqual(["t1"]);
  });

  it("hides completed tasks older than the loaded history window while keeping active ones visible", () => {
    const messages = [msg("u2", "user", 100), msg("a2", "assistant", 102)];
    const groups = groupConsecutiveAssistantMessages(messages);
    const { byGroupIndex, unanchored } = anchorTasksToMessageGroups(
      groups,
      [
        task("old-done", 10, { status: "completed" }),
        task("old-running", 20, { status: "running" }),
      ],
      { historyHasMore: true },
    );

    expect(byGroupIndex.size).toBe(0);
    expect(unanchored.map((t) => t.group_id)).toEqual(["old-running"]);
  });

  it("falls back to unanchored when thread has no messages or synthetic timestamps", () => {
    expect(
      anchorTasksToMessageGroups([], [task("t1", 10)]).unanchored.map(
        (t) => t.group_id,
      ),
    ).toEqual(["t1"]);

    const syntheticGroups = groupConsecutiveAssistantMessages([
      msg("u1", "user", 0),
    ]);
    expect(
      anchorTasksToMessageGroups(syntheticGroups, [
        task("t1", 10),
      ]).unanchored.map((t) => t.group_id),
    ).toEqual(["t1"]);
  });

  it("picks the latest non-handoff user or assistant message as anchor id", () => {
    expect(
      latestAnchorMessageId([
        msg("u1", "user", 10),
        msg("a1", "assistant", 12),
        msg("handoff:r1:1:1", "assistant", 20),
      ]),
    ).toBe("a1");
  });
});

it("reveals the task's message group once when returning to virtual history", async () => {
  const groups = groupConsecutiveAssistantMessages([
    msg("q", "user", 1),
    msg("a", "assistant", 2),
    msg("next", "user", 3),
  ]);
  const scrollToIndex = vi.fn(),
    pause = vi.fn();
  const virtual = {
    virtuosoRef: {
      current: {
        scrollToIndex,
      } as unknown as import("react-virtuoso").VirtuosoHandle,
    },
  };
  const { rerender } = renderHook(() =>
    useAnchoredTaskSlots(
      groups,
      {
        linkedTasks: [task("g", 1, { source_message_id: "q" })],
        returnGroup: "g",
      },
      pause,
      virtual,
    ),
  );
  await waitFor(() =>
    expect(scrollToIndex).toHaveBeenCalledWith({ index: 1, align: "center" }),
  );
  rerender();
  expect(pause).toHaveBeenCalledOnce();
});

it("anchors pane continuations to the previous delivery even if a different user message arrives", () => {
  const groups = groupConsecutiveAssistantMessages([
    msg("original", "user", 5),
    msg("handoff:r1:1:1", "assistant", 9),
    msg("unrelated", "user", 13),
    msg("handoff:r2:1:1", "assistant", 20),
  ]);
  const first = task("a", 5, { run_id: "r1", source_message_id: "original" });
  const next = task("b", 15, {
    run_id: "r2",
    source_message_id: "panel-abc",
    parent_task_id: "a",
  });
  const result = anchorTasksToMessageGroups(groups, [first, next]);
  expect(result.byGroupIndex.get(0)).toEqual([first]);
  expect(result.byGroupIndex.get(1)).toEqual([next]);
  expect(result.byGroupIndex.has(2)).toBe(false);
});
