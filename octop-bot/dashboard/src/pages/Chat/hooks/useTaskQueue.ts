import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  organizationMessagesApi,
  type LinkedTaskMessage,
} from "../../../api/modules/organizationMessages";
import {
  queueGroups,
  needsAnswer,
  requiresDecision,
  terminal,
} from "../utils/miraTaskHelpers";

function sameRevision(a: LinkedTaskMessage, b: LinkedTaskMessage) {
  return (
    a.source_kind === b.source_kind &&
    a.source_id === b.source_id &&
    a.link_id === b.link_id &&
    a.group_id === b.group_id &&
    a.run_id === b.run_id &&
    a.generation === b.generation &&
    a.requirements_version === b.requirements_version &&
    a.agent_id === b.agent_id &&
    a.decider_id === b.decider_id
  );
}

type Frame = { scope: string };

type Update = {
  frame: Frame;
  rows: LinkedTaskMessage[];
  archived: boolean;
};

// Both queue surfaces, the conversation and its composer see the same change.
// Keep the provisional state local to this frame until the server acknowledges it.
export function useTaskArchive(
  items: LinkedTaskMessage[],
  scope: string,
  owner: number | undefined,
  remember: (item: LinkedTaskMessage) => void,
  refresh: () => Promise<void>,
) {
  // A return to the same conversation starts a new frame. Pending writes from
  // the old account or the previous visit cannot overwrite its refreshed data.
  const frame = useMemo(() => ({ scope }), [scope]);
  const active = useRef<Frame | null>(null);
  useLayoutEffect(() => {
    active.current = frame;
    return () => {
      active.current = null;
    };
  }, [frame]);
  const latest = useRef(items);
  latest.current = items;
  const busy = useRef<Update>();
  const [change, setChange] = useState<Update>();
  const [failed, setFailed] = useState<Frame>();
  const pending = change?.frame === frame ? change : undefined;
  // Hide an archived task immediately, but only unlock a restore after acknowledgement.
  const visible = useMemo(
    () =>
      pending?.archived
        ? items.map((item) =>
            pending.rows.some((row) => sameRevision(item, row))
              ? { ...item, archived_at: 1 }
              : item,
          )
        : items,
    [items, pending],
  );

  function canArchive(item: LinkedTaskMessage) {
    return !!(
      scope &&
      owner &&
      item.link_id > 0 &&
      item.personal_chat &&
      !item.revoked &&
      item.source_kind === "chat_thread" &&
      item.decider_id === owner &&
      terminal(item)
    );
  }

  async function archive(item: LinkedTaskMessage, archived: boolean) {
    if (!canArchive(item) || busy.current?.frame === frame) return;
    const group = queueGroups(items).find((g) => sameRevision(g.latest, item));
    if (!group || group.rounds.some((row) => !canArchive(row))) return;
    const action = { frame, rows: group.rounds, archived };
    busy.current = action;
    setChange(action);
    setFailed(undefined);
    try {
      const result = await organizationMessagesApi.archiveTask({
        source_id: item.source_id,
        task_id: item.group_id,
        link_id: item.link_id,
        run_id: item.run_id,
        generation: item.generation,
        requirements_version: item.requirements_version,
        archived,
      });
      if (active.current !== frame || busy.current !== action) return;
      if (
        !action.rows.every((row) =>
          latest.current.some(
            (current) => sameRevision(row, current) && canArchive(current),
          ),
        )
      )
        return;
      if (
        result.items.length !== action.rows.length ||
        !action.rows.every((row) =>
          result.items.some(
            (next) =>
              sameRevision(row, next) &&
              Boolean(next.archived_at) === archived &&
              canArchive(next),
          ),
        )
      )
        throw new Error("stale");
      result.items.forEach(remember);
    } catch {
      if (active.current === frame) setFailed(frame);
    } finally {
      if (busy.current === action) {
        busy.current = undefined;
        setChange(undefined);
        if (active.current === frame) void refresh();
      }
    }
  }
  return {
    items: visible,
    canArchive,
    archive,
    failed: failed === frame,
    pendingArchive: !!pending,
    remember: (item: LinkedTaskMessage) => {
      if (active.current === frame) remember(item);
    },
    refresh: async () => {
      if (active.current === frame) await refresh();
    },
  };
}

export const TaskArchiveContext = createContext<ReturnType<
  typeof useTaskArchive
> | null>(null);

export function useTaskQueue(items: LinkedTaskMessage[]) {
  const actions = useContext(TaskArchiveContext);
  const visible = actions?.items ?? items;
  const { current, history } = useMemo(() => {
    const groups = queueGroups(visible);
    return {
      current: groups.filter(({ latest }) => !latest.archived_at),
      history: groups.filter(({ latest }) => !!latest.archived_at),
    };
  }, [visible]);
  const latest = current.map((g) => g.latest);
  const waiting = latest.filter(needsAnswer).length;
  const pending = latest.filter(requiresDecision).length;
  return {
    current,
    history,
    waiting,
    pending,
    completed: latest.filter((i) => i.status === "completed").length,
    running: latest.filter((i) => i.status === "running").length,
    queued: latest.filter((i) => i.status === "accepted").length,
    needsAttention: !!(
      waiting ||
      pending ||
      latest.some((i) => i.status === "failed" || i.delivery_error)
    ),
    archive: actions?.archive,
    canArchive: actions?.canArchive ?? (() => false),
    failed: actions?.failed,
    pendingArchive: actions?.pendingArchive,
  };
}
