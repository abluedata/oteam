import { useMemo, useSyncExternalStore } from "react";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import type { DispatchProposal } from "../utils/dispatchProposal";

// A display cache only. The server still validates the proposal on every action.
// Never record task titles, paths, approval choices or the user's message here.
const event = "oteam:dispatched-proposals";
const fallback = new Map<string, string>();
const scope = event + ":session";
const inactive = () => () => {};
function subscribe(refresh: () => void) {
  const storage = (e: StorageEvent) => {
    if (!e.key || e.key.startsWith(event + ":")) refresh();
  };
  window.addEventListener(event, refresh);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(event, refresh);
    window.removeEventListener("storage", storage);
  };
}

function read(key: string) {
  const memory = fallback.get(key);
  if (memory) return memory;
  try {
    return (
      (key === event || key === scope ? sessionStorage : localStorage).getItem(
        key,
      ) || "[]"
    );
  } catch {
    return "[]";
  }
}
function parse(raw: string): string[] {
  try {
    const entries: unknown = JSON.parse(raw);
    if (Array.isArray(entries))
      return entries.filter((s) => typeof s === "string");
  } catch {
    // Ignore invalid records, never interpret them as an acceptance.
  }
  return [];
}

function keyFor(p: DispatchProposal) {
  return JSON.stringify([p.proposal_id, p.version]);
}

export function useDispatchReceipts(active = true) {
  const owner = useCurrentUser()?.id;
  const key = owner == null ? scope : event + ":" + owner;
  const snapshot = () => (active ? read(key) : "[]");
  const raw = useSyncExternalStore(
    active ? subscribe : inactive,
    snapshot,
    snapshot,
  );
  const entries = useMemo(() => new Set(parse(raw)), [raw]);

  function record(
    p: DispatchProposal,
    outcome: "accepted" | "stopped" = "accepted",
  ) {
    if (!p.version) return;
    const next = new Set(parse(read(key)));
    const id = (outcome === "stopped" ? "stopped:" : "") + keyFor(p);
    if (next.has(id)) return;
    next.add(id);
    const value = JSON.stringify([...next].slice(-100));
    try {
      (key === scope ? sessionStorage : localStorage).setItem(key, value);
      fallback.delete(key);
    } catch {
      fallback.set(key, value);
    }
    window.dispatchEvent(new Event(event));
  }
  return {
    accepted: (p: DispatchProposal) => entries.has(keyFor(p)),
    stopped: (p: DispatchProposal) => entries.has("stopped:" + keyFor(p)),
    // Previous builds stored only the server-issued, single-use ID in this tab.
    legacy: (p: DispatchProposal) => parse(read(event)).includes(p.proposal_id),
    record,
  };
}
