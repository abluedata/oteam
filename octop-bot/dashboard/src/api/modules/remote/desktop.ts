import { request } from "../../request";
import {
  scopeOf,
  type Receipt,
  type RemoteApi,
  type RemoteEvent,
  type Scope,
  type Target,
} from "./types";

export interface Invitation {
  code: string;
  pairing_id: string;
  device_id?: string;
  phone_origin?: string;
  phone_route?: string;
  expires_at: number;
}
export interface Device {
  device_id: string;
  name: string;
  verification_code: string;
  status: "pending" | "approved" | "revoked";
  last_seen_at: number | null;
  targets: Scope[];
}

async function call<T>(
  path: string,
  method = "GET",
  data?: unknown,
): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 10000);
  try {
    return await request<T>("/remote" + path, {
      method,
      signal: controller.signal,
      cache: "no-store",
      body: JSON.stringify(data),
    });
  } finally {
    window.clearTimeout(timer);
  }
}
const id = encodeURIComponent;
const run = (target: Target) => "/runs/" + id(target.run_id ?? "");

export const desktopApi: RemoteApi = {
  snapshot: (target) =>
    call(run(target) + "?" + new URLSearchParams(scopeOf(target))),
  subscribe(target, snapshot, event, error) {
    let active = true;
    let timer: number;
    let after = snapshot.through_seq;
    async function poll() {
      const query = new URLSearchParams({
        ...scopeOf(target),
        after_seq: String(after),
        epoch: String(snapshot.epoch),
      });
      const result = await call<{ events: RemoteEvent[] }>(
        run(target) + "/events?" + query,
      );
      for (const item of result.events) {
        if (!active) return;
        event(item);
        after = item.seq;
      }
      if (active)
        timer = window.setTimeout(
          () => void poll().catch(fail),
          result.events.length ? 100 : 800,
        );
    }
    const fail = (reason: unknown) => {
      if (active) error(reason);
    };
    void poll().catch(fail);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  },
  command: (command) => call("/commands", "POST", command),
  async lookup(target, commandId) {
    const query = new URLSearchParams({
      ...scopeOf(target),
      run_id: target.run_id ?? "",
    });
    const result = await call<{ receipt: Receipt | null }>(
      "/commands/" + id(commandId) + "?" + query,
    );
    return result.receipt;
  },
};

export interface CloudStatus {
  available: boolean;
  enabled: boolean;
  online: boolean;
}
export const devicesApi = {
  cloud: (enabled?: boolean) =>
    enabled === undefined
      ? call<CloudStatus>("/cloud")
      : call<CloudStatus>("/cloud", "POST", { enabled }),
  targets: () => call<{ items: Target[] }>("/targets"),
  list: () => call<{ devices: Device[] }>("/devices"),
  invite: (targets: Scope[]) =>
    call<Invitation>("/pairings", "POST", { targets: targets.map(scopeOf) }),
  cancel: (pairingId: string) => call("/pairings/" + id(pairingId), "DELETE"),
  approve: (device: Device) =>
    call("/devices/" + id(device.device_id) + "/approve", "POST", {
      verification_code: device.verification_code,
    }),
  revoke: (deviceId: string) => call("/devices/" + id(deviceId), "DELETE"),
};
