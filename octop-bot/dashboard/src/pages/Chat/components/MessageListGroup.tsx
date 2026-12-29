import type { ComponentProps, ReactNode } from "react";
import type { EmbeddedMessageSlotMeta } from "../ChatRouteContext";
import type { MessageGroup } from "../utils/messageGrouping";
import {
  formatChatDateDivider,
  formatServerYmd,
} from "../../../utils/formatMessageTime";
import type { ComposerTagLookups } from "./UserMessageComposerTags";
import AssistantTurnView from "./AssistantTurnView";
import MessageBubble from "./MessageBubble";
import { isLiveAssistantTurn } from "./liveAssistantTurn";
import styles from "../index.module.less";

const MIN_REAL_TIMESTAMP_MS = 86_400_000;

function groupTimestampMs(group: MessageGroup | undefined): number {
  if (!group) return 0;
  for (const m of group.messages) {
    if (
      typeof m.timestamp === "number" &&
      m.timestamp > MIN_REAL_TIMESTAMP_MS
    ) {
      return m.timestamp;
    }
  }
  return 0;
}

function resolveDateDivider(
  groups: readonly MessageGroup[] | undefined,
  groupIndex: number,
  timeZone: string | undefined,
  todayLabel: string | undefined,
  yesterdayLabel: string | undefined,
): { label: string; iso: string } | null {
  if (!groups) return null;
  const ts = groupTimestampMs(groups[groupIndex]);
  if (!ts) return null;
  const ymd = formatServerYmd(ts, timeZone);
  if (!ymd) return null;
  for (let i = groupIndex - 1; i >= 0; i--) {
    const prevTs = groupTimestampMs(groups[i]);
    if (prevTs) {
      if (formatServerYmd(prevTs, timeZone) === ymd) return null;
      break;
    }
  }
  const label = formatChatDateDivider(ts, timeZone, {
    today: todayLabel || ymd,
    yesterday: yesterdayLabel || ymd,
  });
  return label ? { label, iso: new Date(ts).toISOString() } : null;
}

export interface MessageDisplayProps
  extends Omit<
    ComponentProps<typeof AssistantTurnView>,
    | "messages"
    | "isTurnInProgress"
    | "afterLatestUser"
    | "isLatestAssistantTurn"
    | "readAloud"
  > {
  composerLookups?: ComposerTagLookups;
  onWithdrawSteer?: (messageId: string) => void;
  assignmentBrief?: ReactNode;
}

export interface GroupRenderContext extends MessageDisplayProps {
  messageGroups?: readonly MessageGroup[];
  serverTimezone?: string;
  todayLabel?: string;
  yesterdayLabel?: string;
  lastBrowserGroupIndex: number;
  lastAssistantGroupIndex: number;
  lastUserGroupIndex: number;
  registerBubbleRef: (messageId: string, el: HTMLDivElement | null) => void;
  renderMessageBadge?: (msg: EmbeddedMessageSlotMeta) => ReactNode;
  renderMessageFooter?: (msg: EmbeddedMessageSlotMeta) => ReactNode;
  renderAfterGroup?: (groupIndex: number) => ReactNode;
}

export function renderMessageGroup(
  group: MessageGroup,
  groupIndex: number,
  ctx: GroupRenderContext,
) {
  const dateDivider = resolveDateDivider(
    ctx.messageGroups,
    groupIndex,
    ctx.serverTimezone,
    ctx.todayLabel,
    ctx.yesterdayLabel,
  );
  const datePill = dateDivider ? (
    <div className={styles.dateDivider}>
      <time className={styles.datePill} dateTime={dateDivider.iso}>
        {dateDivider.label}
      </time>
    </div>
  ) : null;
  const openBrowserHandler =
    ctx.onOpenBrowser && groupIndex === ctx.lastBrowserGroupIndex
      ? ctx.onOpenBrowser
      : undefined;
  const afterLatestUser = groupIndex > ctx.lastUserGroupIndex;
  const isTurnInProgress = isLiveAssistantTurn({
    isStreaming: Boolean(ctx.isStreaming),
    groupIndex,
    lastAssistantGroupIndex: ctx.lastAssistantGroupIndex,
    lastUserGroupIndex: ctx.lastUserGroupIndex,
  });

  const msg = group.messages[0];
  const single = !group.isGroup || group.messages.length === 1;
  if (single && msg.role !== "assistant") {
    if (groupIndex === 0 && msg.role === "user" && ctx.assignmentBrief) {
      return <div data-message-id={msg.id}>{ctx.assignmentBrief}</div>;
    }
    const userSlotMeta: EmbeddedMessageSlotMeta = {
      id: msg.id,
      role: msg.role,
      content: msg.content,
      msgPk: msg.msgPk,
    };
    return (
      <div
        data-message-id={msg.id}
        data-role={msg.role}
        ref={(el) => {
          ctx.registerBubbleRef(msg.id, el);
        }}
      >
        {datePill}
        <MessageBubble
          message={msg}
          agentId={ctx.agentId}
          composerLookups={ctx.composerLookups}
          onRegenerate={ctx.onRegenerate}
          onDisableStreamUsage={ctx.onDisableStreamUsage}
          onEditUserMessage={ctx.onEditUserMessage}
          onWithdrawSteer={ctx.onWithdrawSteer}
        />
        {ctx.renderMessageFooter?.(userSlotMeta)}
        {ctx.renderAfterGroup?.(groupIndex)}
      </div>
    );
  }

  const messages = single ? [msg] : group.messages;
  const lastGroupMsg = messages[messages.length - 1];
  const groupSlotMeta: EmbeddedMessageSlotMeta | null = lastGroupMsg
    ? {
        id: lastGroupMsg.id,
        role: lastGroupMsg.role,
        content: lastGroupMsg.content,
        msgPk: lastGroupMsg.msgPk,
      }
    : null;
  return (
    <div
      key={single ? undefined : msg?.id ?? "assistant-turn"}
      data-message-id={msg?.id}
      data-role="assistant"
      ref={(el) => {
        for (const msg of messages) {
          ctx.registerBubbleRef(msg.id, el);
        }
      }}
    >
      {datePill}
      {groupSlotMeta && ctx.renderMessageBadge?.(groupSlotMeta)}
      <AssistantTurnView
        messages={messages}
        agentId={ctx.agentId}
        isTurnInProgress={isTurnInProgress}
        afterLatestUser={afterLatestUser}
        liveSpeakers={ctx.liveSpeakers}
        onRegenerate={ctx.onRegenerate}
        onDisableStreamUsage={ctx.onDisableStreamUsage}
        onEditUserMessage={ctx.onEditUserMessage}
        onForkAssistantMessage={ctx.onForkAssistantMessage}
        forkDisabled={ctx.forkDisabled}
        forkDisabledHint={ctx.forkDisabledHint}
        onAcpPermissionSelect={ctx.onAcpPermissionSelect}
        onHitlDecision={ctx.onHitlDecision}
        onConfirmDispatchProposal={ctx.onConfirmDispatchProposal}
        dispatchSourceId={ctx.dispatchSourceId}
        onOpenBrowser={openBrowserHandler}
        onEditFile={ctx.onEditFile}
        onRunShellCommand={ctx.onRunShellCommand}
        shellCommandDisabled={ctx.shellCommandDisabled}
        shellCommandDisabledTitle={ctx.shellCommandDisabledTitle}
        compactProcess={ctx.compactProcess}
        isLatestAssistantTurn={groupIndex === ctx.lastAssistantGroupIndex}
      />
      {groupSlotMeta && ctx.renderMessageFooter?.(groupSlotMeta)}
      {ctx.renderAfterGroup?.(groupIndex)}
    </div>
  );
}
