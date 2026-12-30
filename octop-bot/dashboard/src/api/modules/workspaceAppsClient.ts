import { routerBasename } from "../../utils/publicUrl";
import { request } from "../request";
import { appTimeoutMs, createWorkspaceAppsApi } from "./workspaceApps";

export const workspaceAppsApi = createWorkspaceAppsApi(
  (path, method, body) =>
    request(path, {
      method,
      body: JSON.stringify(body),
      signal: /\/(runtime|feedback|ask|sync|document)(?:\?|$)/.test(path)
        ? AbortSignal.timeout?.(appTimeoutMs(path))
        : undefined,
    }),
  (window.location.protocol.startsWith("http") ? window.location.origin : "") +
    (routerBasename() ?? ""),
);
