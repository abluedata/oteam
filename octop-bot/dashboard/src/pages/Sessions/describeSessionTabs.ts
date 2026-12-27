import type { LocalSessionSummary } from "../../api/modules/localSessions";
import type { SessionTabDescriptor } from "./SessionTabStrip";
import type { SessionPane } from "./useSessionPanes";

export function describeSessionTabs(
  panes: SessionPane[],
  resolve: (
    pane: SessionPane,
    isPrimary: boolean,
  ) => LocalSessionSummary | null,
  newTitle: string,
  untitled: string,
) {
  const openSessionKeys: string[] = [];
  const tabDescriptors = panes.map<SessionTabDescriptor>((pane, index) => {
    const session = resolve(pane, index === 0);
    if (session) openSessionKeys.push(session.session_key);
    const isNew = pane.mode === "new";
    return {
      paneId: pane.id,
      sessionKey: session?.session_key ?? pane.sessionKey,
      title: pane.app?.title || (isNew ? newTitle : session?.title || untitled),
      isNew,
      isRunning: !isNew && Boolean(session?.is_turn_active),
    };
  });
  return { openSessionKeys, tabDescriptors };
}
