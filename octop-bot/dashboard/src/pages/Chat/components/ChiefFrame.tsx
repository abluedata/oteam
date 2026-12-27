import { useMemo, useState, type ReactNode } from "react";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import type { ChatMessage } from "../hooks/sseHelpers";
import {
  handoffMessageId,
  taskConversations,
} from "../utils/taskConversations";
import type { OpenDetail } from "./ExpertConversationCard";
import {
  HandoffReceipts,
  HandoffSelection,
  SelectedHandoff,
} from "./HandoffSelection";
import { HandoffConversation } from "./HandoffConversation";
import styles from "./HandoffConversation.module.less";

type Selection = { scope: string; task: string; expert: string };
interface Props {
  chief?: string | null;
  messages?: readonly ChatMessage[];
  compactChat?: boolean;
  expertBoard?: {
    expert?: string;
    items: LinkedTaskMessage[];
    refresh: () => Promise<void>;
    remember: (item: LinkedTaskMessage) => void;
  };
  bots?: import("../../../api/modules/octopBot/botWorkspace").WorkspaceBot[];
  threadId?: string | null;
  items?: LinkedTaskMessage[];
  className: string;
  dockOpen: boolean;
  onCloseDock: () => void;
  openDetail: OpenDetail;
  refreshLinks: () => Promise<void>;
  rememberLinkedTask: (item: LinkedTaskMessage) => void;
  children: ReactNode;
}

function restored(scope: string): Selection | null {
  if (!scope) return null;
  try {
    const value = JSON.parse(sessionStorage.getItem(scope) || "null");
    if (typeof value?.task === "string" && typeof value?.expert === "string")
      return { scope, task: value.task, expert: value.expert };
  } catch {
    // The panel can still be used without session storage.
  }
  return null;
}

export function ChiefFrame({
  chief,
  messages,
  compactChat,
  expertBoard,
  threadId,
  items,
  children,
  className,
  dockOpen,
  onCloseDock,
  ...actions
}: Props) {
  const user = useCurrentUser();
  const expert = expertBoard?.expert;
  const scope =
    (chief || expert) && threadId && user
      ? "oteam.handoff:" + JSON.stringify([user.id, chief || expert, threadId])
      : "";
  const [selection, setSelection] = useState<{
    scope: string;
    active: Selection | null;
  }>();
  const [expanded, setExpanded] = useState(false);
  const current = useMemo(
    () => (selection?.scope === scope ? selection.active : restored(scope)),
    [selection, scope],
  );
  const visible = useMemo(
    () =>
      expertBoard?.items ??
      (items ?? []).filter(
        (item) =>
          item.agent_id === chief &&
          item.source_id === threadId &&
          item.source_kind === "chat_thread",
      ),
    [items, chief, threadId, expertBoard?.items],
  );
  const receipts = useMemo(() => {
    if (!scope || !chief || expertBoard || !visible.length) return null;
    // A terminal task can precede its reply, or the reply may never arrive.
    const delivered = new Set<string>();
    for (const message of messages ?? []) {
      if (
        message.role === "assistant" &&
        message.id.startsWith("handoff:") &&
        (!message.status || message.status === "done") &&
        message.content.trim()
      )
        delivered.add(message.id);
    }
    if (!delivered.size) return null;
    const byMessage = new Map<string, LinkedTaskMessage>();
    for (const item of visible) {
      const id = handoffMessageId(item);
      if (
        item.personal_chat &&
        !item.revoked &&
        item.run_id &&
        (item.status === "completed" || item.status === "failed") &&
        delivered.has(id)
      )
        byMessage.set(id, item);
    }
    return { byMessage, openDetail: actions.openDetail };
  }, [visible, messages, scope, chief, expertBoard, actions.openDetail]);
  const conversation = useMemo(() => {
    if (!current || !scope || (expert && current.expert !== expert)) return;
    return taskConversations(visible, current.expert).find((group) =>
      group.rounds.some((item) => item.group_id === current.task),
    );
  }, [visible, scope, current, expert]);

  const change = (next: Selection | null) => {
    setExpanded(false);
    setSelection({ scope, active: next });
    try {
      if (next) sessionStorage.setItem(scope, JSON.stringify(next));
      else sessionStorage.removeItem(scope);
    } catch {
      /* Storage is optional. */
    }
  };
  const open = (task: string, expert: string) => {
    if (dockOpen) onCloseDock();
    change({ scope, task, expert });
  };
  const split = !dockOpen && current && conversation;
  return (
    <HandoffSelection.Provider value={scope ? open : null}>
      <div
        data-chief-chat={Boolean(compactChat || chief || expert) || undefined}
        data-chief-split={Boolean(split) || undefined}
        className={className}
        hidden={Boolean(split && expanded)}
      >
        <SelectedHandoff.Provider
          value={split ? conversation.root.group_id : undefined}
        >
          <HandoffReceipts.Provider value={receipts}>
            {children}
          </HandoffReceipts.Provider>
        </SelectedHandoff.Provider>
      </div>
      {split && (
        <aside
          className={styles.panel}
          data-expanded={expanded || undefined}
          data-testid="handoff-pane"
        >
          <HandoffConversation
            key={JSON.stringify([
              scope,
              current.expert,
              conversation.root.group_id,
            ])}
            conversation={conversation}
            expert={current.expert}
            expanded={expanded}
            onClose={() => change(null)}
            onExpand={() => setExpanded((value) => !value)}
            {...actions}
            refreshLinks={expertBoard?.refresh ?? actions.refreshLinks}
            rememberLinkedTask={
              expertBoard?.remember ?? actions.rememberLinkedTask
            }
          />
        </aside>
      )}
    </HandoffSelection.Provider>
  );
}
