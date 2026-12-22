import { useSessionVisible } from "./sessionVisibility";
import { useEffect, useState } from "react";
import type {
  LocalSessionSummary,
  LocalSessionWorkspaceGroup,
} from "../../api/modules/localSessions";
import { parseSessionFileLink } from "./sessionFileLink";

export const SESSION_WORKSPACE_LINK_EVENT = "octop:session-workspace-link";
export type SessionFileLink = NonNullable<
  ReturnType<typeof parseSessionFileLink>
>;
export interface SessionWorkspaceLink {
  sessionKey: string;
  workspaceId: string;
  path: string;
  highlightRange: SessionFileLink["highlightRange"];
}
interface LinkEvent {
  sessionKey: string;
  file: SessionFileLink;
}

export function openSessionWorkspaceLink(
  sessionKey: string,
  file: SessionFileLink,
) {
  return !window.dispatchEvent(
    new CustomEvent<LinkEvent>(SESSION_WORKSPACE_LINK_EVENT, {
      cancelable: true,
      detail: { sessionKey, file },
    }),
  );
}

export function resolveWorkspaceLink(
  session: LocalSessionSummary,
  group: LocalSessionWorkspaceGroup | undefined,
  file: SessionFileLink,
): SessionWorkspaceLink | null {
  if (!session.workspace_id) return null;
  const local = session.workspace_id.startsWith("local-");
  const cwd = (session.cwd || session.workspace_path).replace(/\\/g, "/");
  const root = (group?.workspace_path || session.workspace_path || cwd)
    .replace(/\\/g, "/")
    .replace(/\/+$/, "");
  const absolute = /^(?:\/|[a-z]:\/)/i.test(file.path);
  const full = absolute
    ? file.path
    : cwd
    ? cwd.replace(/\/+$/, "") + "/" + file.path
    : file.path;
  let relative: string | null = file.relativePath;
  if (!local) {
    if (root) {
      const windows = /^[a-z]:\//i.test(root);
      const comparable = (s: string) => (windows ? s.toLowerCase() : s);
      if (!comparable(full).startsWith(comparable(root + "/"))) return null;
      relative = full.slice(root.length + 1);
    } else if (absolute) {
      return null;
    }
  }
  const parts = relative?.split("/").filter((part) => part && part !== ".");
  if (
    !parts?.length ||
    parts.some((part) => part === ".." || part.includes("\0"))
  )
    return null;
  return {
    sessionKey: session.session_key,
    workspaceId: session.workspace_id,
    path: parts.join("/"),
    highlightRange: file.highlightRange,
  };
}

export function useSessionWorkspaceLinkNavigation(
  activeKey: string | undefined,
  candidates: () => { paneId: string; session: LocalSessionSummary | null }[],
  workspaces: LocalSessionWorkspaceGroup[],
  open: (paneId: string) => void,
) {
  const visible = useSessionVisible();
  const [target, setTarget] = useState<SessionWorkspaceLink | null>(null);
  useEffect(() => {
    if (!visible) return;
    function onLink(event: Event) {
      const { sessionKey, file } = (event as CustomEvent<LinkEvent>).detail;
      const match = candidates().find(
        ({ session }) => session?.session_key === sessionKey,
      );
      if (!match?.session) return;
      const group = workspaces.find(
        (workspace) => workspace.workspace_id === match.session?.workspace_id,
      );
      const link = resolveWorkspaceLink(match.session, group, file);
      if (!link) return;
      event.preventDefault();
      open(match.paneId);
      setTarget(link);
    }
    window.addEventListener(SESSION_WORKSPACE_LINK_EVENT, onLink);
    return () =>
      window.removeEventListener(SESSION_WORKSPACE_LINK_EVENT, onLink);
  }, [visible, candidates, open, workspaces]);
  return target?.sessionKey === activeKey ? target : null;
}
