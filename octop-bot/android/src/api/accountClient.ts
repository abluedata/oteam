import {
  scopeOf,
  type Command,
  type Receipt,
  type RemoteApi,
  type RemoteEvent,
  type Snapshot,
  type Target,
} from "@dashboard/api/modules/remote/types";
import type { AccountUser } from "../storage/accountSession";
import { normalizeServerUrl } from "../storage/serverConfig";

export interface RemoteSpace {
  space_id: string;
  name: string;
  hostname: string;
  platform: string;
  kind: "desktop" | "server";
  online: boolean;
  remote_ws_enabled: boolean;
  target_count: number;
  pending_count: number;
  ws_path: string;
}

export interface LoginResult {
  access_token: string;
  user: AccountUser;
}

async function apiJson<T>(
  serverUrl: string,
  path: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
    timeoutMs?: number;
  } = {},
): Promise<T> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) {
    throw new Error("请先填写 Oteam 服务地址");
  }
  const controller = new AbortController();
  const timer = window.setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? 12000,
  );
  try {
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (options.token) {
      headers.Authorization = `Bearer ${options.token}`;
    }
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const resp = await fetch(`${base}/api${path}`, {
      method: options.method ?? "GET",
      headers,
      cache: "no-store",
      signal: controller.signal,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const text = await resp.text();
    let payload: unknown = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    if (!resp.ok) {
      const detail =
        (payload as { detail?: string; message?: string } | null)?.detail ||
        (payload as { message?: string } | null)?.message ||
        `HTTP ${resp.status}`;
      const err = new Error(detail) as Error & { status?: number };
      err.status = resp.status;
      throw err;
    }
    return payload as T;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function loginWithAccount(
  serverUrl: string,
  username: string,
  password: string,
): Promise<LoginResult> {
  const data = await apiJson<LoginResult & { mfa_required?: boolean }>(
    serverUrl,
    "/auth/login",
    {
      method: "POST",
      body: { username: username.trim(), password },
    },
  );
  if (data.mfa_required) {
    throw new Error("当前账号开启了 MFA 二步验证，请先在桌面端关闭或改用配对码直连");
  }
  if (!data.access_token || !data.user) {
    throw new Error("登录响应缺少访问令牌");
  }
  return { access_token: data.access_token, user: data.user };
}

export async function fetchSpaces(
  serverUrl: string,
  token: string,
): Promise<RemoteSpace[]> {
  const data = await apiJson<{ spaces: RemoteSpace[] }>(
    serverUrl,
    "/remote/spaces",
    { token },
  );
  return data.spaces ?? [];
}

export async function fetchAccountTargets(
  serverUrl: string,
  token: string,
): Promise<Target[]> {
  const data = await apiJson<{ items: Target[] }>(
    serverUrl,
    "/remote/targets",
    { token },
  );
  return data.items ?? [];
}

export async function registerSelfDevice(
  serverUrl: string,
  token: string,
  name: string,
  publicKey: string,
): Promise<{ device_id: string; name: string; space_id: string }> {
  return await apiJson(serverUrl, "/remote/devices/register-self", {
    method: "POST",
    token,
    body: { name: name.trim() || "Android 手机", public_key: publicKey },
  });
}

const enc = encodeURIComponent;
const runPath = (target: Target) => `/remote/runs/${enc(target.run_id ?? "")}`;

export function createAccountRemoteApi(
  serverUrl: string,
  token: string,
): RemoteApi {
  return {
    snapshot: (target) =>
      apiJson<Snapshot>(
        serverUrl,
        `${runPath(target)}?${new URLSearchParams(scopeOf(target))}`,
        { token },
      ),
    subscribe(target, snapshot, onEvent, onError) {
      let active = true;
      let timer: number | undefined;
      let after = snapshot.through_seq;

      async function poll() {
        const query = new URLSearchParams({
          ...scopeOf(target),
          after_seq: String(after),
          epoch: String(snapshot.epoch),
        });
        const result = await apiJson<{ events: RemoteEvent[] }>(
          serverUrl,
          `${runPath(target)}/events?${query}`,
          { token },
        );
        for (const item of result.events) {
          if (!active) return;
          onEvent(item);
          after = item.seq;
        }
        if (active) {
          timer = window.setTimeout(
            () => void poll().catch(fail),
            result.events.length ? 120 : 850,
          );
        }
      }

      const fail = (reason: unknown) => {
        if (active) onError(reason);
      };

      void poll().catch(fail);
      return () => {
        active = false;
        window.clearTimeout(timer);
      };
    },
    command: (cmd: Command) =>
      apiJson<Receipt>(serverUrl, "/remote/commands", {
        method: "POST",
        token,
        body: cmd,
      }),
    async lookup(target, commandId) {
      const query = new URLSearchParams({
        ...scopeOf(target),
        run_id: target.run_id ?? "",
      });
      const result = await apiJson<{ receipt: Receipt | null }>(
        serverUrl,
        `/remote/commands/${enc(commandId)}?${query}`,
        { token },
      );
      return result.receipt;
    },
  };
}
