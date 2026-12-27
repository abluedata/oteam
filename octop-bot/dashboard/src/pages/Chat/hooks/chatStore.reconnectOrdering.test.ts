import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as store from "./chatStore";
import { preparePersonalSocket } from "./chatSocket";
import { clearInflightTail } from "../utils/inflightTranscriptCache";
import { octopThreadsApi } from "../../../api/modules/octopThreads";

const session = "reconnect-ordering";
class Socket {
  static instances: Socket[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    Socket.instances.push(this);
    queueMicrotask(() => {
      if (this.readyState !== Socket.CONNECTING) return;
      this.readyState = 1;
      this.onopen?.();
    });
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  frame(data: object) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
}

const emptyQueue = {
  type: "steer.queue_snapshot",
  thread_id: session,
  turn_id: null,
  queue_length: 0,
  continuation_count: 0,
  items: [],
};

beforeEach(() => {
  Socket.instances = [];
  vi.stubGlobal("WebSocket", Socket);
});
afterEach(() => {
  store.removeSession(session);
  clearInflightTail(session);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("uses a matching listener handshake once when sending before subscribe", async () => {
  const listening = store.attachThread(session, "agent", session);
  const turn = store.sendTurn(
    session,
    "hello",
    "agent",
    "",
    [],
    undefined,
    null,
    session,
  );
  await listening;
  await Promise.resolve();
  expect(Socket.instances).toHaveLength(1);
  const socket = Socket.instances[0];
  expect(socket.sent.map((frame) => JSON.parse(frame).type)).toEqual([
    "user_turn",
  ]);
  socket.frame({ type: "turn.started", turn_id: "new" });
  socket.frame({ type: "token", content: "only once" });
  socket.frame({ type: "turn.ended", turn_id: "new" });
  await turn;
  expect(store.getSnapshot(session).messages.map((m) => m.content)).toEqual([
    "only once",
  ]);
});

it("sends exactly once on a private listener after an explicit idle acknowledgement", async () => {
  await store.attachThread(session, "agent", session);
  const socket = Socket.instances[0];
  socket.frame({ type: "turn_status", thread_id: session, active: false });
  socket.frame(emptyQueue);
  const turn = store.sendTurn(
    session,
    "hello",
    "agent",
    "",
    [],
    undefined,
    null,
    session,
  );
  expect(Socket.instances).toHaveLength(1);
  expect(socket.sent.map((frame) => JSON.parse(frame).type)).toEqual([
    "subscribe",
    "user_turn",
  ]);
  socket.frame({ type: "turn.started", turn_id: "new" });
  socket.frame({ type: "turn.ended", turn_id: "new" });
  await turn;
});

it.each([
  "no acknowledgement",
  "no queue snapshot",
  "pending work",
  "another turn",
  "expired",
])("keeps the send separate when the listener has %s", async (condition) => {
  vi.useFakeTimers();
  await store.attachThread(session, "agent", session);
  const socket = Socket.instances[0];
  if (condition !== "no acknowledgement") {
    socket.frame({ type: "turn_status", thread_id: session, active: false });
  }
  if (condition === "pending work") {
    socket.frame({ ...emptyQueue, turn_id: "in-flight" });
  } else if (condition !== "no queue snapshot") {
    socket.frame(emptyQueue);
  }
  if (condition === "another turn")
    socket.frame({ type: "turn.started", turn_id: "old" });
  if (condition === "expired") vi.advanceTimersByTime(10000);
  const turn = store.sendTurn(
    session,
    "hello",
    "agent",
    "",
    [],
    undefined,
    null,
    session,
  );
  await Promise.resolve();
  expect(Socket.instances).toHaveLength(2);
  expect(socket.sent.map((frame) => JSON.parse(frame).type)).toEqual([
    "subscribe",
  ]);
  Socket.instances[1].frame({ type: "turn.started", turn_id: "new" });
  Socket.instances[1].frame({ type: "turn.ended", turn_id: "new" });
  await turn;
});

it("holds a personal handshake without sending anything until the thread resolves", async () => {
  localStorage.setItem("auth_token", "test-account");
  try {
    const bind = preparePersonalSocket("agent");
    await Promise.resolve();
    const socket = Socket.instances[0];
    expect(socket.sent).toEqual([]);
    bind(session);
    const turn = store.sendTurn(
      session,
      "hello",
      "agent",
      "",
      [],
      undefined,
      null,
      session,
    );
    expect(Socket.instances).toHaveLength(1);
    expect(socket.sent.map((frame) => JSON.parse(frame).thread_id)).toEqual([
      session,
    ]);
    socket.frame({ type: "turn.ended", turn_id: "new" });
    await turn;
  } finally {
    localStorage.removeItem("auth_token");
  }
});

it("releases superseded, failed and unused personal handshakes without sending a frame", async () => {
  vi.useFakeTimers();
  localStorage.setItem("auth_token", "test-account");
  try {
    preparePersonalSocket("bridge:link:remote");
    expect(Socket.instances).toHaveLength(0);
    const stale = preparePersonalSocket("first");
    const failed = preparePersonalSocket("second");
    stale("old-thread");
    failed();
    preparePersonalSocket("third")("unused-thread");
    await Promise.resolve();
    vi.advanceTimersByTime(10000);
    expect(Socket.instances.map((s) => s.readyState)).toEqual([3, 3, 3]);
    expect(Socket.instances.flatMap((s) => s.sent)).toEqual([]);
  } finally {
    localStorage.removeItem("auth_token");
  }
});

it.each(["agent", "thread", "account"])(
  "discards a pending listener after changing %s",
  async (change) => {
    const listening = store.attachThread(session, "agent", session);
    const token = localStorage.getItem("auth_token");
    try {
      if (change === "account")
        localStorage.setItem("auth_token", "new-identity");
      const turn = store.sendTurn(
        session,
        "hello",
        change === "agent" ? "other" : "agent",
        "",
        [],
        undefined,
        null,
        change === "thread" ? "other" : session,
      );
      await listening;
      await Promise.resolve();
      expect(Socket.instances).toHaveLength(2);
      expect(Socket.instances[0].sent).toEqual([]);
      expect(Socket.instances[0].readyState).toBe(3);
      expect(Socket.instances[1].sent).toHaveLength(1);
      Socket.instances[1].frame({ type: "turn.ended", turn_id: "new" });
      await turn;
    } finally {
      if (token == null) localStorage.removeItem("auth_token");
      else localStorage.setItem("auth_token", token);
    }
  },
);

it("keeps a resumed tool-only turn timed and clears it on the matching end", async () => {
  const start = Math.floor(Date.now() / 1000) - 350;
  const outcome = {
    id: "current",
    status: "running" as const,
    phase: "started",
    resume_count: 0,
    started_at: start,
  };
  store.hydrateTurn(session, outcome, true);
  await store.attachThread(session, "agent", session);
  const socket = Socket.instances[0];
  socket.frame({ type: "turn_status", active: true });
  socket.frame({ type: "turn.resumed", turn_id: "current" });
  socket.frame({
    type: "tool_call_chunk",
    turn_id: "current",
    id: "one",
    name: "read_file",
    args: "{}",
  });
  socket.frame({
    type: "tool_result",
    turn_id: "current",
    messages: [{ tool_call_id: "one", content: "ok" }],
  });
  expect(store.getSnapshot(session).messages.at(-1)).toMatchObject({
    status: "done",
    turnId: "current",
  });
  expect(store.getSnapshot(session).thinkingStartedAt).toBe(start * 1000);
  socket.frame({ type: "turn.ended", turn_id: "other" });
  expect(store.getSnapshot(session).isStreaming).toBe(true);
  socket.frame({ type: "turn.ended", turn_id: "current" });
  expect(store.getSnapshot(session)).toMatchObject({
    isStreaming: false,
    liveSpeakers: [],
    thinkingStartedAt: null,
  });
});

it.each(["new", "connecting", "idle"])(
  "sends one cancellation and publishes one end on a %s socket",
  async (mode) => {
    const cancel = vi
      .spyOn(octopThreadsApi, "cancel")
      .mockResolvedValue(undefined);
    const ended = vi.fn();
    const unsubscribe = store.onStreamEvent((event) => {
      if (event.sessionId === session && event.kind === "streamEnd") ended();
    });
    try {
      if (mode === "idle") {
        await store.attachThread(session, "agent", session);
        Socket.instances[0].frame({
          type: "turn_status",
          thread_id: session,
          active: false,
        });
        Socket.instances[0].frame(emptyQueue);
      }
      const listening =
        mode === "connecting"
          ? store.attachThread(session, "agent", session)
          : undefined;
      const pending = store.sendTurn(
        session,
        "slow",
        "agent",
        "",
        undefined,
        undefined,
        null,
        session,
      );
      await listening;
      await Promise.resolve();
      expect(Socket.instances).toHaveLength(1);
      const socket = Socket.instances[0];
      socket.frame({ type: "turn.started", turn_id: "first" });
      socket.frame({ type: "token", content: "partial" });
      store.cancelStream(session);
      await pending;
      expect(socket.sent.map((row) => JSON.parse(row).type)).toEqual([
        ...(mode === "idle" ? ["subscribe"] : []),
        "user_turn",
        "cancel",
      ]);
      expect(ended).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(store.getSnapshot(session).isStreaming).toBe(false);
    } finally {
      unsubscribe();
      cancel.mockRestore();
    }
  },
);

it.each(["before subscription", "after turn.started"])(
  "resubscribes once without replaying a rejected checkpoint %s",
  async (timing) => {
    const checkpoint = {
      id: "previous",
      status: "failed" as const,
      phase: "ended",
      resume_count: 1,
      can_resume: true,
    };
    const load = () => {
      store.hydrateTurn(session, checkpoint, false);
      store.setMessages(session, []);
    };
    load();
    // Resource changes can reject a checkpoint while history still offers it.
    const refresh = vi.fn().mockImplementationOnce(load);
    const onRejected = vi.fn();
    const resume = () =>
      store.sendTurn(
        session,
        { resumeTurnId: checkpoint.id, onRejected },
        "agent",
        "",
        undefined,
        refresh,
        null,
        session,
      );
    const pending = resume();
    await Promise.resolve();
    const rejected = Socket.instances[0];
    if (timing === "after turn.started")
      rejected.frame({ type: "turn.started", turn_id: "superseded" });
    rejected.frame({ type: "resume.rejected", thread_id: session });
    await pending;
    expect(rejected.readyState).toBe(3);
    expect(onRejected).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot(session)).toMatchObject({
      isStreaming: false,
      activeTurnId: null,
      messages: [],
      lastTurn: { id: checkpoint.id, can_resume: false },
    });
    await resume();
    await store.attachThread(session, "agent", session);
    rejected.frame({ type: "resume.rejected", thread_id: session });
    rejected.onclose?.();
    expect(Socket.instances).toHaveLength(2);
    expect(
      Socket.instances.flatMap((ws) => ws.sent.map((s) => JSON.parse(s))),
    ).toEqual([
      {
        type: "resume_turn",
        thread_id: session,
        expected_turn_id: checkpoint.id,
      },
      { type: "subscribe", thread_id: session },
    ]);
    const listening = Socket.instances[1];
    listening.frame({ type: "turn_status", active: true, thread_id: session });
    expect(store.getSnapshot(session).isStreaming).toBe(true);
    listening.frame({ type: "turn.started", turn_id: "fresh" });
    listening.frame({
      type: "turn.ended",
      turn_id: "fresh",
      last_turn: { ...checkpoint, id: "fresh" },
    });
    expect(store.getSnapshot(session).lastTurn).toMatchObject({
      id: "fresh",
      can_resume: true,
    });
    expect(onRejected).toHaveBeenCalledTimes(1);
  },
);

it("ignores late frames and close events from a replaced socket", async () => {
  const first = store.sendTurn(
    session,
    "first",
    "agent",
    "",
    undefined,
    undefined,
    null,
    session,
  );
  await Promise.resolve();
  const old = Socket.instances[0];
  old.frame({ type: "turn.started", turn_id: "old" });
  old.frame({ type: "token", content: "first reply" });
  old.frame({ type: "turn.ended", turn_id: "old" });
  await first;
  store.appendUserMessage(session, {
    id: "new-user",
    role: "user",
    content: "next",
    timestamp: 1,
  });
  const second = store.sendTurn(
    session,
    "second",
    "agent",
    "",
    undefined,
    undefined,
    null,
    session,
  );
  await Promise.resolve();
  const current = Socket.instances[1];
  current.frame({
    type: "turn.started",
    turn_id: "new",
  });
  old.frame({ type: "token", content: "ghost old reply" });
  old.frame({ type: "turn.ended", turn_id: "old" });
  old.close();
  current.frame({ type: "turn.ended", turn_id: "old" });
  expect(store.getSnapshot(session).activeTurnId).toBe("new");
  expect(store.getSnapshot(session).isStreaming).toBe(true);
  expect(
    store.getSnapshot(session).messages.find((m) => m.id === "new-user")
      ?.localPending,
  ).toBe(true);
  current.frame({ type: "token", content: "second reply" });
  current.frame({ type: "turn.ended", turn_id: "new" });
  await second;
  expect(store.getSnapshot(session).messages.map((m) => m.content)).toEqual([
    "first reply",
    "next",
    "second reply",
  ]);
});

it("seals a restored streaming bubble when the turn is already idle", async () => {
  store.setMessages(session, [
    {
      id: "u",
      role: "user",
      content: "问题",
      timestamp: 1,
      turnId: "turn-a",
    },
    {
      id: "a",
      role: "assistant",
      content: "半截",
      status: "streaming",
      timestamp: 2,
      turnId: "turn-a",
    },
  ]);
  const pending = store.attachThread(session, "agent", session);
  await pending;
  Socket.instances[0].frame({
    type: "turn_status",
    active: false,
    thread_id: session,
  });
  expect(store.getSnapshot(session).messages[1]?.status).toBe("done");
  expect(store.getSnapshot(session).isStreaming).toBe(false);
});

it("reconnects by subscribing without resending the user message", async () => {
  vi.useFakeTimers();
  const sent = store.sendTurn(
    session,
    "question",
    "agent",
    "",
    undefined,
    undefined,
    null,
    session,
  );
  await Promise.resolve();
  const old = Socket.instances[0];
  old.frame({ type: "token", content: "first" });
  old.close();
  await sent;
  await vi.advanceTimersByTimeAsync(400);
  const resumed = Socket.instances[1];
  expect(resumed).toBeDefined();
  expect(resumed.sent.map((row) => JSON.parse(row).type)).toEqual([
    "subscribe",
  ]);
  resumed.frame({
    type: "turn_status",
    active: true,
    thread_id: session,
  });
  old.frame({ type: "token", content: "ghost" });
  resumed.frame({ type: "token", content: " second" });
  resumed.frame({ type: "done" });
  expect(store.getSnapshot(session).messages.at(-1)?.content).toBe(
    "first second",
  );
  expect(store.getSnapshot(session).isStreaming).toBe(false);
});
