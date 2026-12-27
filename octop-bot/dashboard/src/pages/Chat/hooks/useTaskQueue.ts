import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import {
  queueGroups,
  needsAnswer,
  requiresDecision,
  terminal,
} from "../utils/miraTaskHelpers";

const changeEvent = "oteam.task-archive";
const fallback = new Map<string, boolean>();

function subscribe(refresh: () => void) {
  const storage = (event: StorageEvent) => {
    if (!event.key || event.key.startsWith(changeEvent + ":")) refresh();
  };
  window.addEventListener(changeEvent, refresh);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(changeEvent, refresh);
    window.removeEventListener("storage", storage);
  };
}

function archived(key: string) {
  const local = fallback.get(key);
  if (local !== undefined) return local;
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function useTaskQueue(items: LinkedTaskMessage[]) {
  const user = useCurrentUser()?.id;
  const key = useCallback(
    (item: LinkedTaskMessage) =>
      "oteam.task-archive:" +
      JSON.stringify([
        user ?? item.decider_id,
        item.agent_id,
        item.source_kind,
        item.source_id,
        item.group_id,
        item.run_id,
        item.generation,
        item.requirements_version,
        item.status,
      ]),
    [user],
  );
  const groups = useMemo(() => queueGroups(items), [items]);
  const snapshot = useCallback(
    () =>
      groups
        .map(({ latest }) =>
          terminal(latest) && archived(key(latest)) ? "1" : "0",
        )
        .join(""),
    [groups, key],
  );
  const hidden = useSyncExternalStore(subscribe, snapshot, snapshot);
  const { current, history } = useMemo(() => {
    const current: typeof groups = [],
      history: typeof groups = [];
    groups.forEach((group, index) => {
      (hidden[index] === "1" ? history : current).push(group);
    });
    return { current, history };
  }, [groups, hidden]);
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
    archive(item: LinkedTaskMessage, hide: boolean) {
      if (!terminal(item)) return;
      const id = key(item);
      try {
        if (hide) localStorage.setItem(id, "1");
        else localStorage.removeItem(id);
        fallback.delete(id);
      } catch {
        fallback.set(id, hide);
      }
      window.dispatchEvent(new Event(changeEvent));
    },
  };
}
