import { buildDashboardChatWsUrl } from "../../../api/modules/wsChat";
import { getAuthToken } from "../../../api/request";
import { isBridgeAgentId } from "../../../utils/remoteExpert";

const CHAT_WS_PING_MS = 25_000;
const REUSE_MS = 5000;

export type LiveSocket = {
  ws: WebSocket;
  agentId: string;
  threadId: string;
  /**
   * Socket was closed on purpose (replace / done / user stop). Unexpected drop
   * is false so auto-resume can re-subscribe.
   */
  intentionalClose: boolean;
  /**
   * User hit stop (or cancelStream). Distinct from intentional socket *replace*
   * while the server turn should keep running.
   */
  userCancelled: boolean;
  /** Subscribe-only socket — replacing it must not send `cancel` to the host. */
  listenOnly?: boolean;
  releaseListener?: () => void;
  listenerStartedAt?: number;
  pingTimer?: ReturnType<typeof setInterval>;
};

export function startSocketPing(live: LiveSocket): void {
  if (live.pingTimer != null) return;
  live.pingTimer = setInterval(() => {
    if (live.ws.readyState !== WebSocket.OPEN) return;
    try {
      live.ws.send(JSON.stringify({ type: "ping" }));
    } catch {
      // ignore
    }
  }, CHAT_WS_PING_MS);
}

export function stopSocketPing(live: LiveSocket): void {
  if (live.pingTimer == null) return;
  clearInterval(live.pingTimer);
  live.pingTimer = undefined;
}

// At most one personal chat is opening. An unbound socket never subscribes,
// sends a turn or receives thread history before the server confirms the ID.
let opening: {
  ws: WebSocket;
  threadId?: string;
  startedAt: number;
  discard: () => void;
  timer: ReturnType<typeof setTimeout>;
} | null = null;

export function preparePersonalSocket(
  agentId: string,
): (threadId?: string) => void {
  opening?.discard();
  if (isBridgeAgentId(agentId) || document.hidden) return () => {};
  const ws = tryOpenDashboardWs(agentId);
  if (!ws) return () => {};
  const discard = () => {
    if (opening?.ws !== ws) return;
    clearTimeout(opening.timer);
    opening = null;
    ws.close();
  };
  opening = {
    ws,
    startedAt: Date.now(),
    discard,
    timer: setTimeout(discard, REUSE_MS),
  };
  return (threadId) => {
    if (opening?.ws !== ws) return;
    if (threadId) opening.threadId = threadId;
    else discard();
  };
}

/** Use only a connection for the exact current endpoint, including credentials. */
export function tryOpenDashboardWs(
  agentId: string,
  threadId?: string,
): WebSocket | null {
  try {
    if (!threadId && !getAuthToken()) return null;
    const url = buildDashboardChatWsUrl(agentId);
    if (opening && threadId && opening.threadId === threadId) {
      const { ws, timer } = opening;
      if (
        ws.url === url &&
        Date.now() - opening.startedAt < REUSE_MS &&
        (ws.readyState === WebSocket.OPEN ||
          ws.readyState === WebSocket.CONNECTING)
      ) {
        clearTimeout(timer);
        opening = null;
        return ws;
      }
      opening.discard();
    }
    return new WebSocket(url);
  } catch {
    return null;
  }
}

export function bindOpen(ws: WebSocket, onOpen: () => void) {
  if (ws.readyState === WebSocket.OPEN) onOpen();
  else ws.onopen = onOpen;
}

/** The server follows an idle turn_status with the current steering queue. */
export function isEmptyQueue(data: Record<string, unknown>, threadId: string) {
  return (
    data.type === "steer.queue_snapshot" &&
    data.thread_id === threadId &&
    data.turn_id === null &&
    data.queue_length === 0 &&
    data.continuation_count === 0 &&
    Array.isArray(data.items) &&
    data.items.length === 0
  );
}

/** An unopened listener is unbound. An open one needs a fresh server idle acknowledgement. */
export function takeIdleListener(
  live: LiveSocket | undefined,
  agentId: string,
  threadId: string,
): WebSocket | null {
  if (
    !live?.listenOnly ||
    !live.releaseListener ||
    (live.listenerStartedAt != null &&
      Date.now() - live.listenerStartedAt >= REUSE_MS) ||
    live.intentionalClose ||
    live.userCancelled ||
    isBridgeAgentId(agentId) ||
    live.agentId !== agentId ||
    live.threadId !== threadId ||
    (live.ws.readyState !== WebSocket.CONNECTING &&
      live.ws.readyState !== WebSocket.OPEN)
  )
    return null;
  try {
    if (live.ws.url !== buildDashboardChatWsUrl(agentId)) return null;
  } catch {
    return null;
  }
  live.releaseListener();
  stopSocketPing(live);
  return live.ws;
}
