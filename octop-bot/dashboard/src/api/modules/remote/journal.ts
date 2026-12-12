import { journalKey, forgetJournalKey } from "./identity";
import {
  sameScope,
  scopeOf,
  statusOf,
  type Command,
  type Receipt,
  type Scope,
  type Target,
  type RemoteApi,
} from "./types";

const prefix = "oteam:remote:";
const selection = (identity: string) => prefix + "selected:" + identity;
const encoder = new TextEncoder();

export function scopeKey(identity: string, target: Scope) {
  return (
    prefix + JSON.stringify([identity, target.target_type, target.target_id])
  );
}

function nameOf(identity: string, command: Command) {
  return scopeKey(identity, command) + ":" + command.command_id;
}

function encode(data: Uint8Array) {
  let text = "";
  for (let i = 0; i < data.length; i += 8192)
    text += String.fromCharCode(...data.subarray(i, i + 8192));
  return btoa(text);
}

export async function storeCommand(
  identity: string,
  command: Command,
  active: () => boolean,
) {
  const name = nameOf(identity, command);
  const key = await journalKey(identity, true);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(name) },
    key,
    encoder.encode(JSON.stringify(command)),
  );
  if (active())
    localStorage.setItem(name, encode(iv) + encode(new Uint8Array(sealed)));
}

export function removeCommand(identity: string, command: Command) {
  localStorage.removeItem(nameOf(identity, command));
}

export async function loadCommands(
  identity: string,
  scope: Scope,
  active: () => boolean,
) {
  const base = scopeKey(identity, scope);
  // Upgrade a tab opened on the old version before looking up any receipts.
  const raw = sessionStorage.getItem(base);
  if (raw) {
    sessionStorage.removeItem(base);
    for (const command of JSON.parse(raw) as Command[]) {
      if (sameScope(command, scope))
        await storeCommand(identity, command, active);
    }
  }
  const entries = Object.keys(localStorage).filter((name) =>
    name.startsWith(base + ":"),
  );
  if (!entries.length || !active()) return [];
  const key = await journalKey(identity, false);
  const pending: Command[] = [];
  for (const name of entries) {
    if (!active()) break;
    const sealed = localStorage.getItem(name);
    if (!sealed) continue;
    const bytes = Uint8Array.from(atob(sealed), (char) => char.charCodeAt(0));
    const clear = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: bytes.subarray(0, 12),
        additionalData: encoder.encode(name),
      },
      key,
      bytes.subarray(12),
    );
    const command = JSON.parse(new TextDecoder().decode(clear)) as Command;
    if (!sameScope(command, scope) || nameOf(identity, command) !== name)
      throw new Error("storage");
    pending.push(command);
  }
  return pending;
}

export function clearScope(identity: string, scope: Scope) {
  const base = scopeKey(identity, scope);
  sessionStorage.removeItem(base);
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(base + ":")) localStorage.removeItem(key);
  }
  const selected = lastSelection(identity);
  if (selected && sameScope(selected, scope))
    localStorage.removeItem(selection(identity));
}

export function clearPrivateData(identity: string, allowed?: Scope[]) {
  if (!allowed) void forgetJournalKey(identity).catch(() => {});
  const keep = new Set(allowed?.map((target) => scopeKey(identity, target)));
  const start = prefix + "[" + JSON.stringify(identity) + ",";
  for (const storage of [sessionStorage, localStorage]) {
    for (const name of Object.keys(storage)) {
      if (!name.startsWith(start)) continue;
      const base =
        storage === sessionStorage
          ? name
          : name.slice(0, name.lastIndexOf(":"));
      if (!keep.has(base)) storage.removeItem(name);
    }
  }
  const selected = lastSelection(identity);
  if (!selected || !keep.has(scopeKey(identity, selected)))
    localStorage.removeItem(selection(identity));
}

export function lastSelection(identity: string): Scope | undefined {
  try {
    const raw = localStorage.getItem(selection(identity));
    return raw ? scopeOf(JSON.parse(raw)) : undefined;
  } catch {
    return undefined;
  }
}

export function rememberSelection(identity: string, scope: Scope) {
  localStorage.setItem(selection(identity), JSON.stringify(scopeOf(scope)));
}

export function matchesCommand(command: Command, answer: Receipt) {
  return (
    answer.command_id === command.command_id &&
    sameScope(command, answer) &&
    (!command.run_id || answer.run_id === command.run_id)
  );
}

// On connection, reconcile other allowed tasks without opening their
// transcripts. Missing or uncertain receipts stay encrypted until reviewed.
export async function checkOtherTargets(
  identity: string,
  api: RemoteApi,
  targets: Target[],
  selected: Target,
  active: () => boolean,
  denied: (target: Target) => void,
) {
  const pending = new Set(
    Object.keys(localStorage)
      .filter((key) => key.startsWith(prefix + "["))
      .map((key) => key.slice(0, key.lastIndexOf(":"))),
  );
  for (const target of targets) {
    if (!active()) return;
    const base = scopeKey(identity, target);
    if (
      sameScope(selected, target) ||
      (!pending.has(base) && !sessionStorage.getItem(base))
    )
      continue;
    try {
      const commands = await loadCommands(identity, target, active);
      for (const command of commands) {
        if (!active()) return;
        const answer = await api.lookup(
          { ...target, run_id: command.run_id },
          command.command_id,
        );
        if (active() && answer && matchesCommand(command, answer))
          removeCommand(identity, command);
      }
    } catch (error) {
      if (active() && [403, 404].includes(statusOf(error))) {
        clearScope(identity, target);
        denied(target);
      }
    }
  }
}
