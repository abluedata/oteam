// Loopback only. Synthetic envelopes, no real devices, user tasks or external services.
import { WebSocket } from "ws";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
const origin = "http://127.0.0.1:8799",
  base = "ws://127.0.0.1:8799/api/remote/";
const payload = (n) => randomBytes(n).toString("base64");
const open = async (path, options) => {
  const ws = new WebSocket(base + path, options);
  await once(ws, "open");
  return ws;
};
const results = [];
for (const count of process.argv.slice(2).map(Number)) {
  let closed = 0,
    bytes = 0,
    errors = 0,
    done = false;
  const pairs = [],
    latencies = [],
    sockets = [];
  const send = (ws, obj) => {
    const data = JSON.stringify(obj);
    bytes += Buffer.byteLength(data);
    ws.send(data);
  };
  async function pair() {
    const token = randomBytes(32).toString("base64url");
    const room = createHash("sha256").update(token).digest("hex");
    const host = await open("host", {
      headers: { Authorization: "Bearer " + token },
    });
    sockets.push(host);
    const mobile = await open("connect/" + room, { origin });
    sockets.push(mobile);
    for (const s of [host, mobile]) {
      s.on("error", () => errors++);
      s.on("close", () => {
        if (!done) closed++;
      });
    }
    const body = payload(256),
      reply = payload(1024),
      pending = [];
    host.on("message", (raw) => {
      const [id, k, d] = JSON.parse(raw);
      if (k === "key") host.send(JSON.stringify([id, "salt", payload(32)]));
      if (k === "sealed") {
        if (d !== body) errors++;
        send(host, [id, "sealed", reply]);
      }
    });
    mobile.send(JSON.stringify(["key", payload(65)]));
    await once(mobile, "message");
    mobile.on("message", (raw) => {
      if (JSON.parse(raw)[1] !== reply) errors++;
      latencies.push(performance.now() - pending.shift());
    });
    pairs.push(() => {
      pending.push(performance.now());
      send(mobile, ["sealed", body]);
    });
  }
  for (let i = 0; i < count; i += 10)
    await Promise.all(
      Array.from({ length: Math.min(count - i, 10) }, () => pair()),
    );
  const start = performance.now();
  const rounds = Number(process.env.ROUNDS || 120);
  for (let r = 0; r < rounds; r++) {
    for (const ping of pairs) ping();
    await wait(Math.max(0, start + (r + 1) * 500 - performance.now()));
  }
  const elapsed = (performance.now() - start) / 1000;
  await wait(800);
  done = true;
  latencies.sort((a, b) => a - b);
  const percentile = (n) =>
    +latencies[Math.floor(latencies.length * n)].toFixed(1);
  const result = {
    count,
    elapsed,
    expected: count * rounds,
    replies: latencies.length,
    p50: percentile(0.5),
    p95: percentile(0.95),
    p99: percentile(0.99),
    max: +latencies.at(-1).toFixed(1),
    closed,
    errors,
    bytes,
  };
  results.push(result);
  console.log(JSON.stringify(result));
  for (const ws of sockets) ws.close();
  await wait(1000);
}
