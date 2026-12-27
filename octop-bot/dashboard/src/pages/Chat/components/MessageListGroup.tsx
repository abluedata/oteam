import type { ComponentProps, ReactNode } from "react";
import type { EmbeddedMessageSlotMeta } from "../ChatRouteContext";
import type { MessageGroup } from "../utils/messageGrouping";
import type { ComposerTagLookups } from "./UserMessageComposerTags";
import AssistantTurnView from "./AssistantTurnView";
import MessageBubble from "./MessageBubble";
import { isLiveAssistantTurn } from "./liveAssistantTurn";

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
