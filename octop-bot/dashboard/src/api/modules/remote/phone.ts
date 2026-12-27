import { cloudSocket } from "./cloud";
import { SnapshotReader, type SnapshotFrame } from "./snapshotReader";
import { getWsUrl } from "../../config";
import { prove, type Claim, type Identity } from "./identity";
import {
  newId,
  scopeOf,
  type Receipt,
  type RemoteApi,
  type RemoteEvent,
  type Snapshot,
  type Scope,
  type Target,
} from "./types";

type Path = "loopback" | "direct" | "relay";
type Change =
  | { type: "claimed"; identity: Identity }
  | { type: "ready"; targets: Target[]; api: RemoteApi; path?: Path }
  | {
      type:
        | "pending"
        | "offline"
        | "revoked"
        | "invalid_pairing"
        | "snapshotError"
        | "forbidden"
        | "superseded";
    };
type Frame = {
  type: string;
  code?: string;
  path?: Path;
  request_id: string;
  run_id: string;
  status?: number;
  challenge: string;
  device_id: string;
  verification_code: string;
  targets: Target[];
  snapshot: Snapshot;
  event: RemoteEvent;
  receipt: Receipt | null;
};
type Listener = {
  resolve: (message: Frame) => void;
  reject: (reason: unknown) => void;
};

// One socket per authorization attempt. Its owner replaces the channel on
// reconnect. Neither an invitation nor a credential is ever put in the URL.
export function connectPhone(
  identity: Identity | Claim,
  change: (state: Change) => void,
  wsUrlOverride?: string,
) {
  const url = wsUrlOverride || getWsUrl("/remote/connect");
  const [room, publicKey] = (identity.route || "").split(".");
  if (import.meta.env.OTEAM_CLOUD_ONLY && !publicKey) {
    queueMicrotask(() => change({ type: "invalid_pairing" }));
    return () => {};
  }
  const ws = publicKey
    ? cloudSocket(
        url + "/" + room,
        publicKey.replace(/-/g, "+").replace(/_/g, "/") + "=",
      )
    : new WebSocket(url);
  const requests = new Map<string, Listener>();
  let closed = false;
  let ready = false;
  let snapshotId: string | undefined;
  let path: Path | undefined;
  let challenged = false;
  let heartbeat: number;
  const deadline = window.setTimeout(() => finish({ type: "offline" }), 10000);

  function finish(state?: Change) {
    if (closed) return;
    closed = true;
    window.clearTimeout(deadline);
    window.clearInterval(heartbeat);
    for (const listener of requests.values())
      listener.reject(new Error("disconnected"));
    requests.clear();
    ws.close();
    if (state) change(state);
  }
  function send(frame: object) {
    if (closed || ws.readyState !== 1) throw new Error("disconnected");
    ws.send(JSON.stringify(frame));
  }
  function ask(
    type: string,
    target?: Scope & { run_id?: string },
    fields: object = {},
    preview?: (head: Snapshot) => void,
  ) {
    const request_id = newId();
    const run_id = target?.run_id ?? "";
    return new Promise<Frame>((resolve, reject) => {
      let timer: number;
      const arm = () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          if (type === "snapshot" || type === "lookup")
            requests.get(request_id)?.reject({ status: 408 });
          else finish({ type: "offline" });
        }, 10000);
      };
      let reader: SnapshotReader | undefined;
      if (type === "snapshot" && target) {
        if (snapshotId) requests.get(snapshotId)?.reject({ status: 409 });
        snapshotId = request_id;
        reader = new SnapshotReader(
          target,
          (offset) => {
            arm();
            send({
              type: "snapshot_next",
              request_id,
              run_id,
              ...scopeOf(target),
              offset,
            });
          },
          preview,
        );
      }
      arm();
      const clear = () => {
        window.clearTimeout(timer);
        requests.delete(request_id);
        if (snapshotId === request_id) snapshotId = undefined;
      };
      requests.set(request_id, {
        resolve: (frame) => {
          if (frame.run_id !== run_id && run_id !== "") {
            clear();
            reject(new Error("run mismatch"));
            return;
          }
          if (
            reader &&
            (frame.type === "snapshot_begin" || frame.type === "snapshot_part")
          ) {
            try {
              const snapshot = reader.receive(
                frame as unknown as SnapshotFrame,
              );
              if (!snapshot) return;
              frame = { ...frame, type: "snapshot", snapshot };
            } catch {
              clear();
              reject({ status: 413 });
              return;
            }
          }
          clear();
          resolve(frame);
        },
        reject: (error) => {
          clear();
          reject(error);
        },
      });
      try {
        send({
          type,
          request_id,
          run_id,
          ...(target ? scopeOf(target) : {}),
          ...fields,
        });
      } catch (error) {
        clear();
        reject(error);
      }
    });
  }

  const api: RemoteApi = {
    snapshot: async (target, preview) =>
      (await ask("snapshot", target, {}, preview)).snapshot,
    async command(command) {
      const { receipt } = await ask("command", command, { command });
      if (!receipt) throw new Error("receipt");
      return receipt;
    },
    lookup: async (target, command_id) =>
      (await ask("lookup", target, { command_id })).receipt,
    subscribe(target, snapshot, event, error) {
      const request_id = newId();
      const scope = { ...scopeOf(target), run_id: snapshot.run_id };
      requests.set(request_id, {
        resolve: (frame) => {
          if (frame.type === "event" && frame.run_id === scope.run_id)
            event(frame.event);
        },
        reject: error,
      });
      send({
        type: "subscribe",
        request_id,
        ...scope,
        after_seq: snapshot.through_seq,
        epoch: snapshot.epoch,
      });
      return () => {
        requests.delete(request_id);
        if (!closed && ws.readyState === 1)
          send({ type: "unsubscribe", request_id, ...scope });
      };
    },
  };

  ws.onclose = ws.onerror = () => finish({ type: "offline" });
  ws.onmessage = async (message: { data: string }) => {
    if (closed) return;
    try {
      const frame = JSON.parse(message.data) as Frame;
      if (frame.type === "challenge" && !challenged) {
        challenged = true;
        send(await prove(identity, frame.challenge));
        return;
      }
      if (frame.type === "error") {
        if (
          frame.code === "revoked" ||
          frame.code === "superseded" ||
          frame.code === "invalid_pairing"
        ) {
          finish({ type: frame.code });
        } else if (frame.request_id) {
          // An expired subscription may have a late error. It cannot revoke
          // the authenticated device or any unrelated target.
          requests.get(frame.request_id)?.reject(frame);
        } else if (frame.status === 403) finish({ type: "forbidden" });
        else if (frame.status === 413) finish({ type: "snapshotError" });
        else finish({ type: "offline" });
        return;
      }
      if (!challenged) return;
      if (frame.type === "claimed" && "keys" in identity) {
        finish({
          type: "claimed",
          identity: {
            device_id: frame.device_id,
            verification_code: frame.verification_code,
            privateKey: identity.keys.privateKey,
            ...(identity.route ? { route: identity.route } : {}),
          },
        });
        return;
      }
      if ("keys" in identity) return;
      if (frame.type === "pending") {
        finish({ type: "pending" });
        return;
      }
      if (frame.type === "ready" && !ready) {
        window.clearTimeout(deadline);
        ready = true;
        path = frame.path;
        heartbeat = window.setInterval(
          () => void ask("ping").catch(() => finish({ type: "offline" })),
          10000,
        );
        change({ type: "ready", api, targets: frame.targets, path });
      } else if (ready && frame.type === "targets") {
        change({ type: "ready", api, targets: frame.targets, path });
      } else if (ready) {
        requests.get(frame.request_id)?.resolve(frame);
      }
    } catch {
      finish({ type: "offline" });
    }
  };
  return () => finish();
}
