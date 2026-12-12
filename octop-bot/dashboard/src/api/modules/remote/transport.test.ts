import { webcrypto } from "node:crypto";
import { expect, it, afterEach, vi } from "vitest";
import { request } from "../../request";
import { desktopApi, devicesApi } from "./desktop";
import { createKeys } from "./identity";
import { connectPhone } from "./phone";

vi.mock("../../request", () => ({ request: vi.fn() }));
vi.mock("../../config", () => ({
  getWsUrl: (path: string) => "wss://example.com/api" + path,
}));

const target = {
  target_type: "team_task",
  target_id: "T/a",
  run_id: "R3",
  status: "running",
  title: "Example",
  capabilities: ["stop"],
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("sends desktop control and pairing requests to limited paths, without task contents in URLs", async () => {
  vi.mocked(request).mockResolvedValue({});
  await desktopApi.snapshot(target);
  expect(request).toHaveBeenLastCalledWith(
    "/remote/runs/R3?target_type=team_task&target_id=T%2Fa",
    expect.objectContaining({ cache: "no-store" }),
  );
  await desktopApi.lookup(target, "C7");
  expect(request).toHaveBeenLastCalledWith(
    "/remote/commands/C7?target_type=team_task&target_id=T%2Fa&run_id=R3",
    expect.anything(),
  );
  await devicesApi.invite([target]);
  expect(request).toHaveBeenLastCalledWith(
    "/remote/pairings",
    expect.objectContaining({
      body: JSON.stringify({
        targets: [{ target_type: "team_task", target_id: "T/a" }],
      }),
    }),
  );
});

class Socket {
  static instance: Socket;
  sent: Record<string, unknown>[] = [];
  readyState = 1;
  send = (s: string) => this.sent.push(JSON.parse(s));
  close = vi.fn();
  onmessage?: (event: { data: string }) => void;
  onclose?: () => void;
  constructor(public url: string) {
    Socket.instance = this;
  }
  frame(data: unknown) {
    return this.onmessage?.({ data: JSON.stringify(data) });
  }
}

it("signs a fresh challenge without exporting a private key and never puts an invitation in the URL", async () => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("WebSocket", Socket);
  const keys = await createKeys();
  expect(keys.privateKey.extractable).toBe(false);
  const change = vi.fn();
  const stop = connectPhone({ keys, code: "one-use", name: "Test" }, change);
  const socket = Socket.instance;
  expect(socket.url).toBe("wss://example.com/api/remote/connect");
  await socket.frame({ type: "challenge", challenge: "nonce" });
  const frame = socket.sent[0];
  expect(frame).toMatchObject({ type: "claim", code: "one-use", name: "Test" });
  const pub = await crypto.subtle.importKey(
    "spki",
    Buffer.from(frame.public_key, "base64"),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const valid = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    pub,
    Buffer.from(frame.signature, "base64"),
    new TextEncoder().encode("nonce"),
  );
  expect(valid).toBe(true);
  stop();
});

it("only subscribes after ready, correlates receipts, and clears the channel on revoke", async () => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("WebSocket", Socket);
  const keys = await createKeys();
  const change = vi.fn();
  const stop = connectPhone(
    { privateKey: keys.privateKey, device_id: "D7" },
    change,
  );
  const socket = Socket.instance;
  await socket.frame({ type: "challenge", challenge: "new-nonce" });
  expect(socket.sent[0]).toMatchObject({
    type: "authenticate",
    device_id: "D7",
  });
  expect(socket.sent[0]).not.toHaveProperty("public_key");
  await socket.frame({ type: "ready", targets: [target] });
  const { api } = change.mock.calls.at(-1)[0];
  const answer = api.lookup(target, "C7");
  const frame = socket.sent[1];
  expect(frame).toMatchObject({
    type: "lookup",
    target_type: target.target_type,
    target_id: target.target_id,
    command_id: "C7",
    run_id: "R3",
  });
  await socket.frame({
    type: "receipt",
    request_id: "wrong",
    run_id: "R3",
    receipt: null,
  });
  await socket.frame({
    type: "receipt",
    request_id: frame.request_id,
    run_id: "R3",
    receipt: { command_id: "C7" },
  });
  expect(await answer).toEqual({ command_id: "C7" });
  const pending = api.snapshot(target);
  await socket.frame({ type: "error", code: "revoked", status: 403 });
  await expect(pending).rejects.toBeTruthy();
  expect(change).toHaveBeenLastCalledWith({ type: "revoked" });
  expect(socket.close).toHaveBeenCalled();
  stop();
});

it("pulls long UTF-8 snapshots one part at a time, keeping stop and other scopes available", async () => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("WebSocket", Socket);
  const keys = await createKeys();
  const change = vi.fn();
  const close = connectPhone(
    { privateKey: keys.privateKey, device_id: "D7" },
    change,
  );
  const ws = Socket.instance;
  await ws.frame({ type: "challenge", challenge: "new" });
  await ws.frame({ type: "ready", targets: [target] });
  const { api } = change.mock.calls.at(-1)[0];
  const preview = vi.fn();
  const head = {
    ...target,
    generation: 7,
    epoch: 1,
    stream_id: "S",
    through_seq: 1,
    requirements_version: 1,
  };
  const text = "视图🙂".repeat(18000);
  const snapshot = {
    ...head,
    messages: [{ message_id: "m", speaker_id: "s", text }],
    pending: [],
    steps: [],
    appends: [],
  };
  const chunks = JSON.stringify(snapshot).split("🙂");
  const first = chunks.shift() + "🙂";
  const second = chunks.join("🙂");
  const response = api.snapshot(target, preview);
  const start = {
    ...ws.sent.at(-1),
    type: "snapshot_begin",
    head,
    total: new TextEncoder().encode(first + second).length,
  };
  await ws.frame(start);
  expect(preview).toHaveBeenCalledWith(
    expect.objectContaining({ generation: 7, messages: [] }),
  );
  expect(ws.sent.at(-1)).toMatchObject({ type: "snapshot_next", offset: 0 });
  const command = api.command({
    ...target,
    kind: "stop",
    generation: 7,
    command_id: "C7",
  });
  await ws.frame({
    ...ws.sent.at(-1),
    type: "receipt",
    receipt: { command_id: "C7" },
  });
  expect(await command).toMatchObject({ command_id: "C7" });
  await ws.frame({ ...start, type: "snapshot_part", offset: 0, data: first });
  const offset = new TextEncoder().encode(first).length;
  expect(ws.sent.at(-1)).toMatchObject({ type: "snapshot_next", offset });
  await ws.frame({ ...start, type: "snapshot_part", offset, data: second });
  expect(await response).toEqual(snapshot);
  const over = api.snapshot(target, preview);
  await ws.frame({
    ...start,
    request_id: ws.sent.at(-1)?.request_id,
    total: 32 * 1024 ** 2 + 1,
  });
  await expect(over).rejects.toMatchObject({ status: 413 });
  const invalid = api.snapshot(target);
  const frame = { ...start, request_id: ws.sent.at(-1)?.request_id };
  await ws.frame(frame);
  await ws.frame({ ...frame, type: "snapshot_part", offset: 1, data: first });
  await expect(invalid).rejects.toMatchObject({ status: 413 });
  const denied = api.snapshot(target);
  await ws.frame({
    type: "error",
    status: 403,
    request_id: ws.sent.at(-1)?.request_id,
  });
  await expect(denied).rejects.toMatchObject({ status: 403 });
  expect(ws.close).not.toHaveBeenCalled();
  close();
});
