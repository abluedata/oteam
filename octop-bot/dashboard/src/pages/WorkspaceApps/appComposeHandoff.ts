import type { AppReference } from "../../api/modules/workspaceApps";

export interface WorkspaceAppComposeRequest {
  token: string;
  workspaceId: string;
  draft: string;
  app: AppReference;
  openPreview?: boolean;
}

export interface WorkspaceAppComposeState {
  workspaceAppCompose?: WorkspaceAppComposeRequest;
}

const consumedTokens = new Set<string>();

export function createWorkspaceAppComposeState(
  workspaceId: string,
  draft: string,
  app: AppReference,
  openPreview = false,
): WorkspaceAppComposeState {
  const token =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return {
    workspaceAppCompose: {
      token,
      workspaceId,
      draft,
      app,
      openPreview,
    },
  };
}

export function consumeWorkspaceAppComposeToken(token: string): boolean {
  if (!token || consumedTokens.has(token)) return false;
  if (consumedTokens.size > 64) consumedTokens.clear();
  consumedTokens.add(token);
  return true;
}

export function clearConsumedWorkspaceAppComposeTokens(): void {
  consumedTokens.clear();
}
