import type { ReactElement } from "react";
import { useInRouterContext, useLocation, useNavigate } from "react-router-dom";

export function parseWorkspaceIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/workspaces\/([^/]+)\/?$/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export interface WorkspaceRoute {
  id: string | null;
  select: (id: string, replace?: boolean) => void;
}

interface Props {
  children: (route?: WorkspaceRoute) => ReactElement;
}

function RoutedWorkspace({ children }: Props) {
  const { pathname, search, hash } = useLocation();
  const navigate = useNavigate();
  if (!/^\/workspaces(?:\/|$)/.test(pathname)) return children();
  return children({
    id: parseWorkspaceIdFromPath(pathname),
    select: (id, replace = false) =>
      navigate(
        { pathname: "/workspaces/" + encodeURIComponent(id), search, hash },
        { replace },
      ),
  });
}

export function WorkspaceRouteSync({ children }: Props) {
  return useInRouterContext() ? (
    <RoutedWorkspace>{children}</RoutedWorkspace>
  ) : (
    children()
  );
}
