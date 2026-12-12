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
import { RemoteStream } from "./useRemoteStream";

type Entry = { command: Command; state: "sending" | "unknown" | "missing" };
const prefix = "oteam:remote:";
function journalKey(identity: string, target: Target) {
  return (
    prefix + JSON.stringify([identity, target.target_type, target.target_id])
  );
}

export function clearPrivateData(identity: string, allowed: Target[] = []) {
  const keep = new Set(allowed.map((target) => journalKey(identity, target)));
  for (const key of Object.keys(sessionStorage)) {
    if (
      !keep.has(key) &&
      key.startsWith(prefix + "[" + JSON.stringify(identity) + ",")
    )
      sessionStorage.removeItem(key);
  }
}

function load(key: string): Entry[] {
  const raw = sessionStorage.getItem(key);
  if (!raw) return [];
  try {
    return JSON.parse(raw).map((command: Command) => ({
      command,
      state: "unknown",
    }));
  } catch {
    return [];
  }
}

// Key the owning pane by target. An offline connection keeps the same pane,
// including its draft and unresolved commands, until the identity changes.
export function useRemoteRun(
  api: RemoteApi | undefined,
  target: Target,
  identity: string,
  onDenied: () => void,
) {
  const key = journalKey(identity, target);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [receipt, setReceipt] = useState<Receipt>();
  const [unsettled, setUnsettled] = useState<Entry[]>(() => load(key));
  const [issue, setIssue] = useState("");
  const [syncing, setSyncing] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const commands = useRef(unsettled);
  const active = useRef(0);
  const { run_id } = target;
  const renew = () => setRefresh((n) => n + 1);

  function save(entries: Entry[]) {
    if (entries.length)
      sessionStorage.setItem(
        key,
        JSON.stringify(entries.map((e) => e.command)),
      );
    else sessionStorage.removeItem(key);
    commands.current = entries;
    setUnsettled(entries);
  }

  function deny() {
    sessionStorage.removeItem(key);
    commands.current = [];
    setUnsettled([]);
    setSnapshot(undefined);
    setReceipt(undefined);
    onDenied();
  }

  function settle(command: Command, answer: Receipt) {
    if (
      answer.command_id !== command.command_id ||
      !sameScope(command, answer) ||
      (command.run_id && answer.run_id !== command.run_id)
    )
      throw new Error("receipt");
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
    setSyncing(true);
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
      retry = window.setTimeout(renew, 2000);
    };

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
            ++subscription;
            unsubscribe?.();
            void replace().catch(failed);
            return;
          }
          setSnapshot(stream.value);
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
      const fresh = await channel.snapshot(target);
      if (!valid()) return;
      if (fresh.run_id !== run_id || !sameScope(fresh, target)) {
        deny();
        return;
      }
      setSnapshot(fresh);
      recovering = false;
      listen(new RemoteStream(fresh));
      setSyncing(false);
    }

    async function recover() {
      const pending = load(key);
      commands.current = pending;
      setUnsettled(pending);
      for (const { command } of pending) {
        const answer = await channel.lookup(
          { ...target, run_id: command.run_id },
          command.command_id,
        );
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
      window.clearTimeout(retry);
      unsubscribe?.();
    };
    // Ignore summary-only refreshes. A change in scope, run or transport
    // creates a new subscription and invalidates all previous callbacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, run_id, api, refresh]);

  async function send(command: Command) {
    if (!api || syncing || !sameScope(command, target)) return;
    const version = active.current;
    const existing = commands.current.find(
      (e) => e.command.command_id === command.command_id,
    );
    if (
      existing?.state === "sending" ||
      (!existing && commands.current.length && command.kind !== "stop")
    )
      return;
    if (
      command.kind === "stop" &&
      commands.current.some((e) => e !== existing && e.command.kind === "stop")
    )
      return;
    try {
      save([
        ...commands.current.filter((e) => e !== existing),
        { command, state: "sending" },
      ]);
    } catch {
      setIssue("storage");
      return;
    }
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
    renew();
  }

  return {
    snapshot,
    receipt,
    unsettled,
    syncing,
    issue,
    send,
    renew,
    dismiss: (entry: Entry) =>
      save(commands.current.filter((e) => e !== entry)),
  };
}
