import { useState, useEffect, useCallback, useRef } from "react";
import { egoApi, type EgoSession } from "../api/modules/egoBrowser";
import { useCurrentUser } from "./useCurrentUser";

interface Snapshot {
  scope: string;
  available: boolean;
  session: EgoSession | null;
  failed?: boolean;
  denied?: boolean;
}

export function useEgoBrowser(
  agent: string | null | undefined,
  thread: string | null,
  visible: boolean,
  open?: () => void,
  streaming = false,
) {
  const user = useCurrentUser();
  const scope =
    user?.id != null && agent && thread != null
      ? JSON.stringify([user.id, agent, thread])
      : "";
  const [snapshot, set] = useState<Snapshot>();
  const [nonce, bump] = useState(0);
  const refresh = useCallback(() => bump((n) => n + 1), []);
  const lastOpened = useRef("");
  const streamingRef = useRef(streaming);
  const wake = useRef<() => void>();
  useEffect(() => {
    streamingRef.current = streaming;
    wake.current?.();
  }, [streaming]);
  const current = scope && snapshot?.scope === scope ? snapshot : undefined;
  useEffect(() => {
    if (!scope || !agent || thread == null || !visible) return;
    const abort = new AbortController();
    let timer: number | undefined;
    let discover = true;
    let enabled = true;
    async function poll() {
      timer = undefined;
      let delay = 10000;
      try {
        const { available, session } = await egoApi.state(
          agent!,
          thread!,
          abort.signal,
          Boolean(thread && (streamingRef.current || discover)),
        );
        if (abort.signal.aborted) return;
        const valid =
          available &&
          thread &&
          session &&
          session.thread_id === thread &&
          session.agent_id === agent &&
          ["control", "view"].includes(session.access)
            ? session
            : null;
        discover = false;
        enabled = available;
        if (valid || (available && streamingRef.current)) delay = 1500;
        set({ scope, available, session: valid });
      } catch (err) {
        if (abort.signal.aborted) return;
        const denied =
          err instanceof Error && "status" in err && err.status === 403;
        set({ scope, available: false, session: null, failed: true, denied });
        if (denied) return;
        delay = 5000;
      }
      timer = window.setTimeout(poll, delay);
    }
    // A streaming edge may wake a scheduled poll, but must not restart
    // discovery already in flight for this exact user, agent and thread.
    wake.current = () => {
      if (timer === undefined || !enabled) return;
      window.clearTimeout(timer);
      discover = true;
      void poll();
    };
    void poll();
    return () => {
      wake.current = undefined;
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [scope, visible, agent, thread, nonce]);
  const session = current?.session;
  useEffect(() => {
    if (!visible || !open || !current?.available || !session) return;
    const id = scope + session.session_id;
    if (lastOpened.current === id) return;
    lastOpened.current = id;
    open();
  }, [visible, current, session, open, scope]);
  return {
    scope,
    agent: agent ?? "",
    thread: thread ?? "",
    available: current?.available,
    failed: current?.failed,
    denied: current?.denied,
    session,
    refresh,
  };
}
export type EgoBrowser = ReturnType<typeof useEgoBrowser>;
