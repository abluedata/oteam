import { useEffect, useRef, useState } from "react";
import {
  sameScope,
  statusOf,
  type Command,
  type Receipt,
  type RemoteApi,
  type Snapshot,
  type Target,
} from "../../api/modules/remote/types";
import {
  clearScope,
  loadCommands,
  matchesCommand,
  removeCommand,
  scopeKey,
  storeCommand,
} from "../../api/modules/remote/journal";
import { RemoteStream } from "./useRemoteStream";

type Entry = {
  command: Command;
  state: "sending" | "unknown" | "missing";
  lookupTimedOut?: boolean;
};
type Draft = { id: string; text: string };
type SendOptions = {
  draft?: string;
  onRetained?: () => void;
  confirmRetry?: boolean;
};

// Key the owning pane by target. An offline connection keeps the same pane,
// including its draft and unresolved commands, until the identity changes.
export function useRemoteRun(
  api: RemoteApi | undefined,
  target: Target,
  identity: string,
  onDenied: (target: Target) => void,
) {
  const key = scopeKey(identity, target);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [receipt, setReceipt] = useState<Receipt>();
  const [unsettled, setUnsettled] = useState<Entry[]>([]);
  // Rejected text is no longer an outstanding command. Keep it only on
  // the current authorized pane, even when encryption itself failed.
  const [notApplied, setNotApplied] = useState<Draft[]>([]);
  const [issue, setIssue] = useState("");
  const [syncing, setSyncing] = useState(true);
  const [partial, setPartial] = useState(false);
  const failures = useRef(0);
  const [refresh, setRefresh] = useState(0);
  const commands = useRef(unsettled);
  const active = useRef(0);
  const { run_id } = target;
  const refreshRun = () => setRefresh((n) => n + 1);
  const renew = () => {
    failures.current = 0;
    refreshRun();
  };

  function save(entries: Entry[]) {
    for (const item of commands.current) {
      if (
        !entries.some((e) => e.command.command_id === item.command.command_id)
      )
        removeCommand(identity, item.command);
    }
    commands.current = entries;
    setUnsettled(entries);
  }

  function deny() {
    clearScope(identity, target);
    commands.current = [];
    setUnsettled([]);
    setNotApplied([]);
    setSnapshot(undefined);
    setReceipt(undefined);
    onDenied(target);
  }

  function settle(command: Command, answer: Receipt) {
    if (!matchesCommand(command, answer)) throw new Error("receipt");
    save(
      commands.current.filter(
        (e) => e.command.command_id !== command.command_id,
      ),
    );
    setReceipt(answer);
  }

  // A reconnect performs reads only. Resending is a separate explicit action.
  useEffect(() => {
    const version = ++active.current;
    const valid = () => version === active.current;
    let retry: number | undefined;
    let unsubscribe: (() => void) | undefined;
    let subscription = 0;
    let recovering = false;
    let frameId: number | undefined;
    let queuedSnapshot: Snapshot | undefined;
    const cancelQueuedFrame = () => {
      if (frameId !== undefined) {
        window.cancelAnimationFrame(frameId);
        frameId = undefined;
      }
      queuedSnapshot = undefined;
    };
    const commitSnapshot = (next: Snapshot, immediate: boolean) => {
      if (immediate || typeof window.requestAnimationFrame !== "function") {
        cancelQueuedFrame();
        setSnapshot(next);
        return;
      }
      queuedSnapshot = next;
      if (frameId !== undefined) return;
      frameId = window.requestAnimationFrame(() => {
        frameId = undefined;
        const latest = queuedSnapshot;
        queuedSnapshot = undefined;
        if (latest && valid()) setSnapshot(latest);
      });
    };
    setSyncing(true);
    setPartial(false);
    setIssue((previous) => (previous === "snapshotError" ? "" : previous));
    if (!api) return;
    const channel = api;
    const failed = (error: unknown) => {
      if (!valid()) return;
      const status = statusOf(error);
      if (status === 403 || status === 404) {
        deny();
        return;
      }
      unsubscribe?.();
      setSyncing(true);
      window.clearTimeout(retry);
      if (
        (status >= 400 && status < 500 && status !== 408 && status !== 409) ||
        ++failures.current > 2
      ) {
        setIssue("snapshotError");
        return;
      }
      retry = window.setTimeout(refreshRun, 2000);
    };

    let lastCursor = "";
    function listen(stream: RemoteStream) {
      const id = ++subscription;
      unsubscribe?.();
      unsubscribe = channel.subscribe(
        target,
        stream.value,
        (event) => {
          if (!valid() || id !== subscription) return;
          const result = stream.receive(event);
          if (result === "ignored") return;
          if (result === "snapshot" || (recovering && result === "gap")) {
            cancelQueuedFrame();
            ++subscription;
            unsubscribe?.();
            void replace().catch(failed);
            return;
          }
          const isDelta =
            event.kind === "delta" ||
            event.kind === "message_delta" ||
            event.kind === "output_delta";
          commitSnapshot(stream.value, !isDelta || result === "gap");
          recovering = result === "gap";
          if (recovering) listen(stream);
        },
        (error) => {
          if (!valid() || id !== subscription) return;
          if (statusOf(error) === 409) {
            ++subscription;
            unsubscribe?.();
            void replace().catch(failed);
          } else failed(error);
        },
      );
    }

    async function replace() {
      setSyncing(true);
      if (!run_id) {
        setSnapshot(undefined);
        setSyncing(false);
        return;
      }
      const fresh = await channel.snapshot(target, (head) => {
        if (!valid() || head.run_id !== run_id || !sameScope(head, target))
          return;
        setSnapshot(head);
        setPartial(true);
      });
      if (!valid()) return;
      if (fresh.run_id !== run_id || !sameScope(fresh, target)) {
        deny();
        return;
      }
      const cursor = JSON.stringify([
        fresh.stream_id,
        fresh.epoch,
        fresh.through_seq,
      ]);
      if (lastCursor === cursor && ++failures.current > 2) {
        setIssue("snapshotError");
        return;
      }
      if (lastCursor !== cursor) failures.current = 0;
      lastCursor = cursor;
      setSnapshot(fresh);
      setPartial(false);
      recovering = false;
      listen(new RemoteStream(fresh));
      setSyncing(false);
    }

    async function recover() {
      let pending: Entry[];
      try {
        const stored = await loadCommands(identity, target, valid);
        if (!valid()) return;
        pending = stored.map((command) => ({ command, state: "unknown" }));
      } catch {
        if (!valid()) return;
        setIssue("storage");
        pending = commands.current;
      }
      commands.current = pending;
      setUnsettled(pending);
      for (const { command } of pending) {
        let answer: Receipt | null;
        try {
          answer = await channel.lookup(
            { ...target, run_id: command.run_id },
            command.command_id,
          );
        } catch (error) {
          if (!valid()) return;
          if ([403, 404].includes(statusOf(error))) throw error;
          // A failed lookup never sends a command. A timeout may permit
          // a separately confirmed retry of a stop after the next snapshot.
          if (
            [408, 504].includes(statusOf(error)) ||
            (error instanceof Error &&
              ["TimeoutError", "AbortError"].includes(error.name))
          ) {
            save(
              commands.current.map((e) =>
                e.command === command ? { ...e, lookupTimedOut: true } : e,
              ),
            );
          }
          continue;
        }
        if (!valid()) return;
        if (answer) settle(command, answer);
        else
          save(
            commands.current.map((e) =>
              e.command === command ? { command, state: "missing" } : e,
            ),
          );
      }
      if (valid()) await replace();
    }
    void recover().catch(failed);
    return () => {
      active.current = version + 1;
      cancelQueuedFrame();
      window.clearTimeout(retry);
      unsubscribe?.();
    };
    // Ignore summary-only refreshes. A change in scope, run or transport
    // creates a new subscription and invalidates all previous callbacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, run_id, api, refresh]);

  function retryableStop(entry: Entry) {
    const { command } = entry;
    return (
      !!api &&
      !syncing &&
      !!snapshot &&
      entry.state === "unknown" &&
      !!entry.lookupTimedOut &&
      command.kind === "stop" &&
      sameScope(command, target) &&
      sameScope(command, snapshot) &&
      command.run_id === snapshot.run_id &&
      command.run_id === target.run_id &&
      command.generation === snapshot.generation &&
      target.capabilities.includes("stop") &&
      (snapshot.capabilities?.includes("stop") ?? true) &&
      [snapshot.status, target.status].every((status) =>
        ["accepted", "running", "waiting", "paused"].includes(status),
      )
    );
  }

  async function send(command: Command, options: SendOptions = {}) {
    if (
      !api ||
      (syncing && !(partial && command.kind === "stop")) ||
      !sameScope(command, target)
    )
      return;
    const version = active.current;
    const existing = commands.current.find(
      (e) => e.command.command_id === command.command_id,
    );
    if (
      existing?.state === "sending" ||
      (existing && existing.command !== command) ||
      (existing?.state === "unknown" &&
        !(options.confirmRetry && retryableStop(existing))) ||
      (options.confirmRetry && !existing) ||
      (!existing && commands.current.length && command.kind !== "stop")
    )
      return;
    if (
      command.kind === "stop" &&
      commands.current.some((e) => e !== existing && e.command.kind === "stop")
    )
      return;
    const preserve = () => {
      const text = options.draft ?? command.text;
      if (text)
        setNotApplied((drafts) => [
          ...drafts,
          { id: command.command_id, text },
        ]);
    };
    try {
      save([
        ...commands.current.filter((e) => e !== existing),
        { command, state: "sending" },
      ]);
      if (!existing)
        await storeCommand(identity, command, () => active.current === version);
      if (active.current !== version) return;
    } catch {
      if (active.current !== version) return;
      commands.current = commands.current.filter((e) => e.command !== command);
      setUnsettled(commands.current);
      preserve();
      options.onRetained?.();
      setIssue("storage");
      return;
    }
    options.onRetained?.();
    setIssue("");
    setReceipt(undefined);
    try {
      const answer = await api.command(command);
      if (version !== active.current) return;
      settle(command, answer);
    } catch (error) {
      if (version !== active.current) return;
      const status = statusOf(error);
      if (status === 403 || status === 404) {
        deny();
        return;
      }
      if ([400, 409, 422].includes(status)) {
        preserve();
        save(
          commands.current.filter(
            (e) => e.command.command_id !== command.command_id,
          ),
        );
        setIssue(status === 409 ? "conflict" : "invalid");
      } else {
        save(
          commands.current.map((e) =>
            e.command === command ? { command, state: "unknown" } : e,
          ),
        );
      }
    }
    // An append may settle while the stop is still being encrypted.
    // Refreshing here would invalidate and silently cancel the stop.
    if (
      !commands.current.some(
        (e) => e.state === "sending" && e.command.kind === "stop",
      )
    )
      renew();
  }

  return {
    snapshot,
    receipt,
    unsettled,
    notApplied,
    discard: (id: string) =>
      setNotApplied((drafts) => drafts.filter((draft) => draft.id !== id)),
    retryableStop,
    syncing,
    canStop: !!api && !!snapshot && (!syncing || partial),
    issue,
    send,
    renew,
    dismiss: (entry: Entry) =>
      save(commands.current.filter((e) => e !== entry)),
  };
}
