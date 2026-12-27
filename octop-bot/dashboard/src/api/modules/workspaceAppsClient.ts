import { routerBasename } from "../../utils/publicUrl";
import { request } from "../request";
import { createWorkspaceAppsApi } from "./workspaceApps";

export const workspaceAppsApi = createWorkspaceAppsApi(
  (path, method, body) => request(path, { method, body: JSON.stringify(body) }),
  (window.location.protocol.startsWith("http") ? window.location.origin : "") +
    (routerBasename() ?? ""),
);
