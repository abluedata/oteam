import { request } from "../request";

export interface NetworkDraft {
  mode: "system" | "manual" | "direct";
  proxy: string;
  ca_pem?: string;
}
export interface NetworkView extends Omit<NetworkDraft, "ca_pem"> {
  effective_proxy: string;
  has_ca: boolean;
  ca_fingerprint: string;
}
export interface NetworkTest {
  ok: boolean;
  error: "" | "tls" | "proxy" | "timeout" | "dns" | "unavailable";
  elapsed_ms: number;
  effective_proxy: string;
}

const path = "/settings/network";

export const networkApi = {
  load: () => request<NetworkView>(path, { cache: "no-store" }),
  test: (draft: NetworkDraft) =>
    request<NetworkTest>(path + "/test", {
      method: "POST",
      body: JSON.stringify(draft),
    }),
  save: (draft: NetworkDraft) =>
    request<NetworkView>(path, {
      method: "PUT",
      body: JSON.stringify(draft),
    }),
};
