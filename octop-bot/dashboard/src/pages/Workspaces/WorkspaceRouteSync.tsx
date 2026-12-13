import { useEffect } from "react";
import { useInRouterContext, useLocation } from "react-router-dom";

export function parseWorkspaceIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/workspaces\/([^/]+)\/?$/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function RouterWorkspaceWatcher({
  onMatch,
}: {
  onMatch: (workspaceId: string) => void;
}) {
  const { pathname } = useLocation();
  useEffect(() => {
    const id = parseWorkspaceIdFromPath(pathname);
    if (id) onMatch(id);
  }, [onMatch, pathname]);
  return null;
}

export function WorkspaceRouteSync({
  onMatch,
}: {
  onMatch: (workspaceId: string) => void;
}) {
  return useInRouterContext() ? (
    <RouterWorkspaceWatcher onMatch={onMatch} />
  ) : null;
}
