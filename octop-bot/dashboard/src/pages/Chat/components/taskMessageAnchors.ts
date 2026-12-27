import { useRef, useEffect, useCallback, useMemo, type ReactNode } from "react";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import type { ChatMessage } from "../hooks/sseHelpers";
import type { MessageGroup } from "../utils/messageGrouping";
import { handoffMessageId } from "../utils/taskConversations";

const REAL_EPOCH_MS = 1e11;
const CLOCK_SKEW_MS = 2500;
const ACTIVE_STATUSES = new Set([
  "accepted",
  "running",
  "waiting",
  "paused",
  "stopping",
  "stop_unconfirmed",
]);

export interface AnchoredTaskBuckets {
  byGroupIndex: Map<number, LinkedTaskMessage[]>;
  unanchored: LinkedTaskMessage[];
}

export function latestAnchorMessageId(
  messages: ReadonlyArray<ChatMessage>,
): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (
      (msg.role === "user" || msg.role === "assistant") &&
      msg.id &&
      !msg.id.startsWith("handoff:")
    ) {
      return msg.id;
    }
  }
  return null;
}

function isHandoffGroup(group: MessageGroup): boolean {
  return (
    group.messages.length > 0 &&
    group.messages.every(
      (msg) =>
        msg.role === "assistant" && Boolean(msg.id?.startsWith("handoff:")),
    )
  );
}

function groupTimestampMs(group: MessageGroup): number | null {
  let earliest = Infinity;
  for (const msg of group.messages) {
    if (typeof msg.timestamp === "number" && msg.timestamp >= REAL_EPOCH_MS) {
      if (msg.timestamp < earliest) earliest = msg.timestamp;
    }
  }
  return Number.isFinite(earliest) ? earliest : null;
}

function taskTimestampMs(task: LinkedTaskMessage): number | null {
  if (typeof task.created_at !== "number" || task.created_at <= 0) return null;
  const ms =
    task.created_at >= REAL_EPOCH_MS ? task.created_at : task.created_at * 1000;
  return ms >= REAL_EPOCH_MS ? ms : null;
}

function turnEndIndex(
  groups: ReadonlyArray<MessageGroup>,
  matchedIndex: number,
): number {
  let anchor = matchedIndex;
  if (groups[anchor]?.messages[0]?.role !== "user") return anchor;
  let next = anchor + 1;
  while (
    next < groups.length &&
    groups[next].messages[0]?.role === "assistant" &&
    !isHandoffGroup(groups[next])
  ) {
    anchor = next;
    next += 1;
  }
  return anchor;
}

export function anchorTasksToMessageGroups(
  groups: ReadonlyArray<MessageGroup>,
  tasks: ReadonlyArray<LinkedTaskMessage>,
  options?: { historyHasMore?: boolean; strictAnchors?: boolean },
): AnchoredTaskBuckets {
  const byGroupIndex = new Map<number, LinkedTaskMessage[]>();
  const unanchored: LinkedTaskMessage[] = [];
  if (!tasks.length) return { byGroupIndex, unanchored };
  if (!groups.length) return { byGroupIndex, unanchored: [...tasks] };

  const idToGroup = new Map<string, number>();
  const timestamps: Array<number | null> = [];
  let oldestGroupTs = Infinity;
  for (let i = 0; i < groups.length; i += 1) {
    for (const msg of groups[i].messages) {
      if (msg.id && !idToGroup.has(msg.id)) idToGroup.set(msg.id, i);
    }
    const ts = isHandoffGroup(groups[i]) ? null : groupTimestampMs(groups[i]);
    timestamps.push(ts);
    if (ts !== null && ts < oldestGroupTs) oldestGroupTs = ts;
  }
  const hasEpochTimeline = Number.isFinite(oldestGroupTs);
  const historyHasMore = Boolean(options?.historyHasMore);

  const attach = (groupIndex: number, task: LinkedTaskMessage) => {
    const bucket = byGroupIndex.get(groupIndex);
    if (bucket) bucket.push(task);
    else byGroupIndex.set(groupIndex, [task]);
  };

  for (const task of tasks) {
    const exactIndex = task.source_message_id
      ? idToGroup.get(task.source_message_id)
      : undefined;
    if (exactIndex !== undefined) {
      attach(turnEndIndex(groups, exactIndex), task);
      continue;
    }

    if (options?.strictAnchors) {
      const report = idToGroup.get(handoffMessageId(task));
      if (report !== undefined) attach(report, task);
      else unanchored.push(task);
      continue;
    }

    // A reply typed in the task pane belongs after its parent report.
    // The pane command ID is deliberately not a human message in the main chat.
    if (task.parent_task_id && task.source_message_id?.startsWith("panel-")) {
      const parent = tasks.find(
        (item) =>
          item.group_id === task.parent_task_id &&
          item.agent_id === task.agent_id &&
          item.source_id === task.source_id &&
          !item.revoked,
      );
      if (parent) {
        const report = idToGroup.get(handoffMessageId(parent));
        if (report !== undefined) {
          attach(report, task);
          continue;
        }
      }
      if (!historyHasMore || ACTIVE_STATUSES.has(task.status))
        unanchored.push(task);
      continue;
    }

    const taskMs = taskTimestampMs(task);
    if (hasEpochTimeline && taskMs !== null) {
      if (taskMs < oldestGroupTs - CLOCK_SKEW_MS) {
        if (historyHasMore) {
          // Keep still-active tasks visible until user loads older messages.
          if (!task.revoked && ACTIVE_STATUSES.has(task.status)) {
            unanchored.push(task);
          }
        } else {
          attach(turnEndIndex(groups, 0), task);
        }
        continue;
      }
      let bestIndex = -1;
      for (let i = 0; i < groups.length; i += 1) {
        const ts = timestamps[i];
        if (ts !== null && ts <= taskMs + CLOCK_SKEW_MS) bestIndex = i;
      }
      if (bestIndex >= 0) {
        attach(turnEndIndex(groups, bestIndex), task);
        continue;
      }
    }

    unanchored.push(task);
  }

  return { byGroupIndex, unanchored };
}

type RenderLinkedTasks = (
  items: LinkedTaskMessage[],
  inline: boolean,
) => ReactNode;
export interface TaskSlotProps {
  strictAnchors?: boolean;
  linkedTasks?: LinkedTaskMessage[];
  renderLinkedTasks?: RenderLinkedTasks;
  returnGroup?: string;
  historyHasMore?: boolean;
}
export function useAnchoredTaskSlots(
  groups: ReadonlyArray<MessageGroup>,
  {
    strictAnchors,
    linkedTasks: tasks,
    renderLinkedTasks,
    returnGroup,
    historyHasMore,
  }: TaskSlotProps,
  pauseAutoScroll?: () => void,
  virtual?: {
    virtuosoRef: { current: import("react-virtuoso").VirtuosoHandle | null };
  } | null,
) {
  const buckets = useMemo(
    () =>
      anchorTasksToMessageGroups(groups, tasks ?? [], {
        historyHasMore,
        strictAnchors,
      }),
    [groups, tasks, historyHasMore, strictAnchors],
  );
  const located = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!returnGroup) {
      located.current = undefined;
      return;
    }
    if (located.current === returnGroup) return;
    const slot = Array.from(buckets.byGroupIndex).find(([, items]) =>
      items.some((item) => item.group_id === returnGroup),
    );
    if (!slot) return;
    const frame = requestAnimationFrame(() => {
      pauseAutoScroll?.();
      virtual?.virtuosoRef.current?.scrollToIndex({
        index: slot[0],
        align: "center",
      });
      located.current = returnGroup;
    });
    return () => cancelAnimationFrame(frame);
  }, [buckets, returnGroup, pauseAutoScroll, virtual]);
  const renderAfterGroup = useCallback(
    (groupIndex: number) => {
      const slot = buckets.byGroupIndex.get(groupIndex);
      return slot?.length && renderLinkedTasks
        ? renderLinkedTasks(slot, true)
        : null;
    },
    [buckets, renderLinkedTasks],
  );
  const unanchoredTasks =
    buckets.unanchored.length > 0 && renderLinkedTasks
      ? renderLinkedTasks(buckets.unanchored, false)
      : null;
  return { renderAfterGroup, unanchoredTasks };
}
