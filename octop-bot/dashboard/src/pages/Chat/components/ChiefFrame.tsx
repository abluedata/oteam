import { useEffect, useMemo, useState, type ReactNode } from "react";
import type {
  LinkedTaskMessage,
  ReceiptQuote,
} from "../../../api/modules/organizationMessages";
import { TaskArchiveContext, useTaskArchive } from "../hooks/useTaskQueue";
import { TaskChoiceContext, type TaskChoiceActions } from "./TaskChoiceCard";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import type { ChatMessage } from "../hooks/sseHelpers";
import {
  handoffMessageId,
  isExpertSource,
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
  quote?: ReceiptQuote;
};
interface Props {
  choice?: TaskChoiceActions | null;
  chief?: string | null;
  messages?: readonly ChatMessage[];
  compactChat?: boolean;
  expertBoard?: {
    expert?: string;
    chiefId?: string;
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
  choice,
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
  useEffect(() => {
    setSelection((previous) =>
      previous?.active?.quote && previous.scope !== scope
        ? undefined
        : previous,
    );
  }, [scope]);
  const [expanded, setExpanded] = useState(false);
  const current = useMemo(
    () => (selection?.scope === scope ? selection.active : restored(scope)),
    [selection, scope],
  );
  const available = useMemo(
    () =>
      (expertBoard?.items ?? items ?? []).filter(
        (item) =>
          (!item.personal_chat || item.decider_id === user?.id) &&
          (expertBoard ||
            (item.agent_id === chief &&
              item.source_id === threadId &&
              item.source_kind === "chat_thread")),
      ),
    [items, chief, threadId, expertBoard, user?.id],
  );
  const archive = useTaskArchive(
    available,
    scope,
    user?.id,
    expertBoard?.remember ?? actions.rememberLinkedTask,
    expertBoard?.refresh ?? actions.refreshLinks,
  );
  const visible = archive.items;
  const receipts = useMemo(() => {
    if (!scope || !visible.length) return null;
    // A terminal task can precede its reply, or the reply may never arrive.
    const delivered = new Set<string>();
    const duplicates = new Set<string>();
    for (const message of messages ?? []) {
      if (
        message.role === "assistant" &&
        message.id.startsWith("handoff:") &&
        (!message.status || message.status === "done") &&
        !message.errorInfo &&
        message.content.trim()
      ) {
        if (delivered.has(message.id)) duplicates.add(message.id);
        delivered.add(message.id);
      }
    }
    if (!delivered.size) return null;
    const byMessage = new Map<string, LinkedTaskMessage>();
    for (const item of visible) {
      const id = handoffMessageId(item);
      if (
        item.personal_chat &&
        item.agent_id === (chief || expert) &&
        item.source_id === threadId &&
        item.source_kind === "chat_thread" &&
        !item.revoked &&
        item.run_id &&
        (item.status === "completed" || item.status === "failed") &&
        delivered.has(id)
      ) {
        if (byMessage.has(id)) duplicates.add(id);
        byMessage.set(id, item);
      }
    }
    for (const id of duplicates) byMessage.delete(id);
    const replyable = new Set<string>();
    const superseded = new Set(visible.map((item) => item.parent_task_id));
    for (const [id, item] of byMessage) {
      if (
        item.decider_id === user?.id &&
        item.status === "completed" &&
        item.strategy === "single" &&
        !item.archived_at &&
        !item.workspace_name &&
        !item.workspace_mounts?.length &&
        item.selected_expert_ids?.length === 1 &&
        !superseded.has(item.group_id)
      )
        replyable.add(id);
    }
    const roundNumbers = new Map<string, number>();
    for (const group of queueGroups(visible)) {
      group.rounds.forEach((round, index) =>
        roundNumbers.set(round.group_id, index + 1),
      );
    }
    return {
      byMessage,
      expert,
      roundNumbers,
      replyable,
      openDetail: actions.openDetail,
    };
  }, [
    visible,
    messages,
    scope,
    chief,
    user?.id,
    expert,
    threadId,
    actions.openDetail,
  ]);
  const conversation = useMemo(() => {
    if (!current || !scope) return;
    if (
      expert &&
      current.expert !== expert &&
      !visible.some(
        (item) =>
          item.group_id === current.task &&
          item.agent_id === expert &&
          item.source_id === threadId,
      )
    )
      return;
    if (current.expert === TEAM_SUMMARY) {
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
  }, [visible, scope, current, expert, threadId]);

  const change = (next: Selection | null) => {
    setExpanded(false);
    setSelection({ scope, active: next });
    try {
      if (next && !next.quote)
        sessionStorage.setItem(scope, JSON.stringify(next));
      else sessionStorage.removeItem(scope);
    } catch {
      /* Storage is optional. */
    }
  };
  const open = (task: string, expert: string, quote?: ReceiptQuote) => {
    if (dockOpen) onCloseDock();
    // A live conversation advances as new rounds arrive. Pin a round only when
    // the user deliberately opens an older source message or delivery.
    const historical = taskConversations(visible, expert).some(
      (group) =>
        group.latest.group_id !== task &&
        group.rounds.some((round) => round.group_id === task),
    );
    change({ scope, task, expert, historical, quote });
  };
  const split = !dockOpen && current && conversation;
  const focused =
    current?.historical || current?.quote
      ? conversation?.rounds.find((item) => item.group_id === current.task)
      : conversation?.latest;
  const ownTopic =
    !!expert &&
    focused?.agent_id === expert &&
    focused.source_kind === "chat_thread" &&
    focused.source_id === threadId;
  return (
    <TaskArchiveContext.Provider value={archive}>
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
              <TaskChoiceContext.Provider value={choice ?? null}>
                {children}
              </TaskChoiceContext.Provider>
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
              reply={
                current.quote && {
                  quote: current.quote,
                  valid: Boolean(
                    receipts?.replyable.has(current.quote.message_id) &&
                      receipts.byMessage.get(current.quote.message_id) ===
                        focused &&
                      current.quote.link_id === focused.link_id &&
                      focused.selected_expert_ids?.[0] === current.expert,
                  ),
                  clear: () =>
                    setSelection((prev) =>
                      prev?.active === current
                        ? {
                            scope,
                            active: { ...current, quote: undefined },
                          }
                        : prev,
                    ),
                }
              }
              expert={current.expert}
              expertOrigin={
                ownTopic || isExpertSource(focused, expertBoard?.chiefId)
              }
              onSelectParticipant={
                expert && !ownTopic
                  ? undefined
                  : (target) => open(current.task, target)
              }
              expanded={expanded}
              onClose={() => change(null)}
              onExpand={() => setExpanded((value) => !value)}
              onDelegateFollowUp={onDelegateFollowUp}
              {...actions}
              refreshLinks={archive.refresh}
              rememberLinkedTask={archive.remember}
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
    </TaskArchiveContext.Provider>
  );
}
