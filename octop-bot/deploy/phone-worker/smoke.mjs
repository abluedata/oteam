import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { once } from "node:events";
import { WebSocket } from "ws";
const origin = process.env.TEST_ORIGIN ?? "http://127.0.0.1:8799";
const base = origin.replace(/^http/, "ws") + "/api/remote/";
for (const path of [
  "/api/remote/devices",
  "/api/auth/login",
  "/remote",
  "/api/remote/connect?code=123",
]) {
  const r = await fetch(origin + path);
  assert.equal(r.status, 404, path);
}
const phone = await fetch(origin + "/phone");
assert.equal(phone.status, 200);
assert.match(
  phone.headers.get("content-security-policy"),
  /frame-ancestors 'none'/,
);
async function refused(path, options, status) {
  const ws = new WebSocket(base + path, options);
  const [, response] = await once(ws, "unexpected-response");
  assert.equal(response.statusCode, status);
  response.resume();
}
await refused("host", { headers: { Authorization: "Bearer invalid" } }, 403);
const route = (letter) =>
  "connect/" + createHash("sha256").update(letter.repeat(43)).digest("hex");
await refused(route("x"), { origin: "https://invalid.example" }, 403);
if (process.env.TEST_ORIGIN) process.exit(0);
const host = new WebSocket(base + "host", {
  headers: { Authorization: "Bearer " + "x".repeat(43) },
});
await once(host, "open");
await refused(route("y"), { origin }, 503);
const other = new WebSocket(base + "host", {
  headers: { Authorization: "Bearer " + "y".repeat(43) },
});
await once(other, "open");
let leaked = false;
other.on("message", () => (leaked = true));
const mobile = new WebSocket(base + route("x"), { origin });
await once(mobile, "open");
const read = async (ws) =>
  JSON.parse((await once(ws, "message"))[0].toString());
mobile.send(JSON.stringify(["key", "X".repeat(87) + "="]));
const [id, type, key] = await read(host);
assert.equal(type, "key");
host.send(JSON.stringify([id, "salt", "a".repeat(43) + "="]));
assert.equal((await read(mobile))[0], "salt");
mobile.send(JSON.stringify(["command", "append"]));
await once(mobile, "close");
assert.equal(leaked, false);
other.close();
host.close();
console.log(
  "phone-only, origin, registration, routing and plaintext denial OK",
);
