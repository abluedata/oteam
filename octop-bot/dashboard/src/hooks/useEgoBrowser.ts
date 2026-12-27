import { useState, useEffect, useCallback, useRef } from "react";
import { egoApi, type EgoSession } from "../api/modules/egoBrowser";
import { useCurrentUser } from "./useCurrentUser";

interface Snapshot {
  scope: string;
  available: boolean;
  session: EgoSession | null;
  members?: EgoSession[];
  failed?: boolean;
  denied?: boolean;
}

export function useEgoBrowser(
  agent: string | null | undefined,
  thread: string | null,
  visible: boolean,
  open?: () => void,
  streaming = false,
  initialSession?: string,
) {
  const user = useCurrentUser();
  const scope =
    user?.id != null && agent && thread != null
      ? JSON.stringify([user.id, agent, thread])
      : "";
  const [snapshot, set] = useState<Snapshot>();
  const [selection, choose] = useState({ scope, id: initialSession });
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
        const {
          available,
          session,
          members = [],
        } = await egoApi.state(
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
        const related =
          available && thread
            ? members.filter(
                (member) =>
                  member.parent_agent_id === agent &&
                  member.parent_thread_id === thread &&
                  member.agent_id !== agent &&
                  member.session_id &&
                  member.thread_id &&
                  ["control", "view"].includes(member.access),
              )
            : [];
        discover = false;
        enabled = available;
        if (valid || related.length || (available && streamingRef.current))
          delay = 1500;
        // Do not silently switch back to a member whose grant or binding disappeared.
        choose((previous) =>
          previous.scope === scope &&
          previous.id &&
          previous.id !== valid?.session_id &&
          !related.some((member) => member.session_id === previous.id)
            ? { scope, id: undefined }
            : previous,
        );
        set({ scope, available, session: valid, members: related });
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
  const sessions = current?.session
    ? [current.session, ...(current.members ?? [])]
    : current?.members ?? [];
  const session =
    sessions.find(
      (s) => selection.scope === scope && selection.id === s.session_id,
    ) ??
    sessions[0] ??
    current?.session;
  const first = sessions[0]?.session_id;
  useEffect(() => {
    if (!visible || !open || !current?.available || !first) return;
    const id = scope + first;
    if (lastOpened.current === id) return;
    lastOpened.current = id;
    open();
  }, [visible, current, first, open, scope]);
  return {
    scope,
    agent: agent ?? "",
    thread: thread ?? "",
    available: current?.available,
    failed: current?.failed,
    denied: current?.denied,
    session,
    sessions,
    select: (id: string) => choose({ scope, id }),
    refresh,
  };
}
export type EgoBrowser = ReturnType<typeof useEgoBrowser>;
