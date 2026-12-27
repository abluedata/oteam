import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as store from "./chatStore";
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
  constructor() {
    Socket.instances.push(this);
    queueMicrotask(() => {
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

it("sends one socket cancellation and publishes a single end before queued turns run", async () => {
  const cancel = vi
    .spyOn(octopThreadsApi, "cancel")
    .mockResolvedValue(undefined);
  const ended = vi.fn();
  const unsubscribe = store.onStreamEvent((event) => {
    if (event.sessionId === session && event.kind === "streamEnd") ended();
  });
  try {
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
    await Promise.resolve();
    const socket = Socket.instances[0];
    socket.frame({ type: "turn.started", turn_id: "first" });
    socket.frame({ type: "token", content: "partial" });
    store.cancelStream(session);
    await pending;
    expect(socket.sent.map((row) => JSON.parse(row).type)).toEqual([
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
});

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
