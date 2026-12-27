import { useMemo, useState, type ReactNode } from "react";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import type { ChatMessage } from "../hooks/sseHelpers";
import {
  handoffMessageId,
  taskConversations,
} from "../utils/taskConversations";
import {
  queueGroups,
  isTeamTask,
  TEAM_SUMMARY,
} from "../utils/miraTaskHelpers";
import type { OpenDetail } from "./ExpertConversationCard";
import {
  HandoffReceipts,
  HandoffSelection,
  SelectedHandoff,
} from "./HandoffSelection";
import type { ChatAttachment } from "../hooks/useChat";
import { HandoffConversation } from "./HandoffConversation";
import {
  MiraRightUtilityRail,
  type MiraRailLaunchers,
} from "./MiraRightUtilityRail";
import styles from "./HandoffConversation.module.less";

type Selection = {
  scope: string;
  task: string;
  expert: string;
  historical?: boolean;
};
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
  onDelegateFollowUp?: (
    text: string,
    files?: ChatAttachment[],
  ) => void | boolean | Promise<boolean>;
  railLaunchers?: MiraRailLaunchers;
  showUtilityRail?: boolean;
  dockSlot?: ReactNode;
  children: ReactNode;
}

function restored(scope: string): Selection | null {
  if (!scope) return null;
  try {
    const value = JSON.parse(sessionStorage.getItem(scope) || "null");
    if (typeof value?.task === "string" && typeof value?.expert === "string")
      return {
        scope,
        task: value.task,
        expert: value.expert,
        historical: value.historical === true,
      };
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
  onDelegateFollowUp,
  railLaunchers,
  showUtilityRail = false,
  dockSlot,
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
    const roundNumbers = new Map<string, number>();
    for (const group of queueGroups(visible)) {
      group.rounds.forEach((round, index) =>
        roundNumbers.set(round.group_id, index + 1),
      );
    }
    return { byMessage, roundNumbers, openDetail: actions.openDetail };
  }, [visible, messages, scope, chief, expertBoard, actions.openDetail]);
  const conversation = useMemo(() => {
    if (!current || !scope || (expert && current.expert !== expert)) return;
    if (current.expert === TEAM_SUMMARY && !expert) {
      const team = visible.find(
        (item) =>
          item.group_id === current.task &&
          item.personal_chat &&
          !item.revoked &&
          isTeamTask(item),
      );
      return team ? { root: team, latest: team, rounds: [team] } : undefined;
    }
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
    // A live conversation advances as new rounds arrive. Pin a round only when
    // the user deliberately opens an older source message or delivery.
    const historical = taskConversations(visible, expert).some(
      (group) =>
        group.latest.group_id !== task &&
        group.rounds.some((round) => round.group_id === task),
    );
    change({ scope, task, expert, historical });
  };
  const split = !dockOpen && current && conversation;
  const focused = current?.historical
    ? conversation?.rounds.find((item) => item.group_id === current.task)
    : conversation?.latest;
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
      {split && focused && (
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
            previous={
              focused !== conversation.latest
                ? {
                    item: focused,
                    onLatest: () =>
                      open(conversation.latest.group_id, current.expert),
                  }
                : undefined
            }
            report={
              focused.status === "completed" &&
              receipts?.byMessage.get(handoffMessageId(focused))?.group_id ===
                focused.group_id
                ? messages?.find(
                    (message) =>
                      message.id === handoffMessageId(focused) &&
                      message.role === "assistant",
                  )?.content
                : undefined
            }
            expert={current.expert}
            onSelectParticipant={
              expert ? undefined : (target) => open(current.task, target)
            }
            expanded={expanded}
            onClose={() => change(null)}
            onExpand={() => setExpanded((value) => !value)}
            onDelegateFollowUp={onDelegateFollowUp}
            {...actions}
            refreshLinks={expertBoard?.refresh ?? actions.refreshLinks}
            rememberLinkedTask={
              expertBoard?.remember ?? actions.rememberLinkedTask
            }
          />
        </aside>
      )}
      {dockSlot}
      {showUtilityRail && (
        <MiraRightUtilityRail
          tasks={visible}
          selectedGroupId={split ? focused?.group_id : undefined}
          onSelectTask={open}
          onOpenDetail={actions.openDetail}
          launchers={railLaunchers}
        />
      )}
    </HandoffSelection.Provider>
  );
}
