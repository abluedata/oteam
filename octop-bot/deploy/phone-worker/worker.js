import { android } from "./android.js";
import { DurableObject } from "cloudflare:workers";

const missing = () => new Response("Not found", { status: 404 });
const assets = new Set([
  "/phone.js",
  "/phone.css",
  "/phone.webmanifest",
  "/pwa-192.png",
  "/pwa-512.png",
]);
const page = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Oteam Mobile</title><link rel="manifest" href="/phone.webmanifest">
<link rel="icon" href="/pwa-192.png"><link rel="stylesheet" href="/phone.css">
<script type="module" src="/phone.js"></script></head><body><div id="root"></div></body></html>`;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;
    if (
      (req.method !== "GET" && req.method !== "HEAD") ||
      url.search ||
      (url.protocol !== "https:" && url.hostname !== "127.0.0.1")
    )
      return missing();
    if (
      path === "/android" ||
      path.endsWith(".apk") ||
      path === "/.well-known/assetlinks.json"
    )
      return (await android(req, env, path)) || missing();
    if (req.method === "HEAD") return missing();
    if (path === "/") return Response.redirect(url.origin + "/phone", 302);
    if (path === "/phone" || assets.has(path)) {
      const res =
        path === "/phone"
          ? new Response(page, {
              headers: { "content-type": "text/html; charset=utf-8" },
            })
          : await env.ASSETS.fetch(req);
      const headers = new Headers(res.headers);
      headers.set(
        "Content-Security-Policy",
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; manifest-src 'self'; connect-src " +
          url.origin.replace(/^http/, "ws") +
          "; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
      );
      headers.set("Cache-Control", "no-store");
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("Referrer-Policy", "no-referrer");
      return new Response(res.body, { status: res.status, headers });
    }
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return missing();
    let roomId;
    if (path === "/api/remote/host") {
      const token = /^Bearer ([\w-]{43})$/.exec(
        req.headers.get("Authorization") || "",
      )?.[1];
      if (!token || req.headers.has("Origin"))
        return new Response(null, { status: 403 });
      const hash = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(token),
      );
      roomId = Array.from(new Uint8Array(hash), (v) =>
        v.toString(16).padStart(2, "0"),
      ).join("");
    } else if (/^\/api\/remote\/connect\/[a-f0-9]{64}$/.test(path)) {
      if (req.headers.get("Origin") !== url.origin)
        return new Response(null, { status: 403 });
      roomId = path.split("/").pop();
    } else return missing();
    const ip = req.headers.get("CF-Connecting-IP");
    if (
      url.hostname !== "127.0.0.1" &&
      (!ip || !(await env.CONNECTIONS.limit({ key: ip })).success)
    )
      return new Response(null, { status: 429 });
    // The host proves possession of the installation secret. Phones know only
    // its public routing digest, delivered in the desktop invitation fragment.
    const room = env.ROOM.get(env.ROOM.idFromName(roomId));
    const headers = new Headers(req.headers);
    headers.delete("Authorization");
    headers.delete("Cookie");
    return room.fetch(new Request(req, { headers }));
  },
};

const encoded = (s, max) =>
  typeof s === "string" &&
  s.length >= 24 &&
  s.length <= max &&
  /^[A-Za-z0-9+/]+={0,2}$/.test(s);

export class PhoneRoom extends DurableObject {
  fetch(req) {
    const desktop = new URL(req.url).pathname === "/api/remote/host";
    const hosts = this.ctx
      .getWebSockets("host")
      .filter((s) => s.readyState === 1);
    if (desktop && hosts.length) return new Response(null, { status: 409 });
    if (!desktop && !hosts.length) return new Response(null, { status: 503 });
    if (!desktop && this.ctx.getWebSockets("mobile").length >= 8)
      return new Response(null, { status: 429 });
    const id = desktop ? "host" : crypto.randomUUID();
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, desktop ? ["host"] : ["mobile", id]);
    server.serializeAttachment({ id, phase: "key", at: Date.now() });
    if (
      !desktop &&
      this.ctx
        .getWebSockets("mobile")
        .filter((s) => s.deserializeAttachment().phase !== "sealed").length ===
        1
    )
      this.ctx.storage.setAlarm(Date.now() + 16000);
    return new Response(null, { status: 101, webSocket: client });
  }
  webSocketMessage(ws, raw) {
    const state = ws.deserializeAttachment();
    const desktop = state.id === "host";
    try {
      const epoch = Math.floor(Date.now() / 1000);
      const frames = state.epoch === epoch ? state.frames + 1 : 1;
      if (frames > (desktop ? 256 : 32)) throw Error();
      ws.serializeAttachment({ ...state, epoch, frames });
      if (typeof raw !== "string" || raw.length > (desktop ? 1400000 : 88000))
        throw Error();
      const frame = JSON.parse(raw);
      if (!Array.isArray(frame) || frame.length !== (desktop ? 3 : 2))
        throw Error();
      const [id, kind, body] = desktop ? frame : [state.id, ...frame];
      if (desktop && (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)))
        throw Error();
      const peer = this.ctx
        .getWebSockets(desktop ? id : "host")
        .find((s) => s.readyState === 1);
      if (!peer) {
        if (!desktop) ws.close(1012, "offline");
        return;
      }
      const mobile = desktop ? peer : ws;
      const data = mobile.deserializeAttachment();
      if (desktop && kind === "close") {
        mobile.close(1000);
        return;
      }
      if (
        !desktop &&
        kind === "key" &&
        data.phase === "key" &&
        encoded(body, 88) &&
        body.length === 88
      ) {
        mobile.serializeAttachment({ ...data, phase: "salt" });
      } else if (
        desktop &&
        kind === "salt" &&
        data.phase === "salt" &&
        encoded(body, 44) &&
        body.length === 44
      ) {
        mobile.serializeAttachment({ ...data, phase: "sealed" });
      } else if (
        kind !== "sealed" ||
        data.phase !== "sealed" ||
        !encoded(body, desktop ? 1398130 : 87500)
      ) {
        mobile.close(1008, "invalid envelope");
        return;
      }
      peer.send(JSON.stringify(desktop ? [kind, body] : [id, kind, body]));
    } catch {
      ws.close(1008, "invalid frame");
    }
  }
  async alarm() {
    let next = Infinity;
    for (const ws of this.ctx.getWebSockets("mobile")) {
      const { phase, at } = ws.deserializeAttachment();
      if (phase === "sealed") continue;
      if (Date.now() - at >= 15000) ws.close(1008, "timeout");
      else next = Math.min(next, at + 16000);
    }
    if (Number.isFinite(next)) await this.ctx.storage.setAlarm(next);
  }
  webSocketClose(ws) {
    const { id } = ws.deserializeAttachment();
    if (id === "host") {
      for (const phone of this.ctx.getWebSockets("mobile"))
        phone.close(1012, "offline");
    } else {
      for (const host of this.ctx.getWebSockets("host"))
        if (host.readyState === 1) host.send(JSON.stringify([id, "close", ""]));
    }
  }
  webSocketError(ws) {
    this.webSocketClose(ws);
  }
}
