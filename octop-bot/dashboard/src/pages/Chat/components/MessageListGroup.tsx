import type { ReactNode } from "react";
import type { HitlDecisionHandler } from "../../../api/types/hitl";
import type { EmbeddedMessageSlotMeta } from "../ChatRouteContext";
import type { MessageGroup } from "../utils/messageGrouping";
import type { ComposerTagLookups } from "./UserMessageComposerTags";
import type { DispatchProposalConfirmPayload } from "./DispatchProposalCard";
import AssistantTurnView from "./AssistantTurnView";
import MessageBubble from "./MessageBubble";
import { isLiveAssistantTurn } from "./liveAssistantTurn";

export interface GroupRenderContext {
  agentId?: string | null;
  composerLookups?: ComposerTagLookups;
  isStreaming?: boolean;
  liveSpeakers?: ReadonlyArray<string>;
  lastBrowserGroupIndex: number;
  lastAssistantGroupIndex: number;
  lastUserGroupIndex: number;
  onRegenerate?: (messageId: string) => void;
  onDisableStreamUsage?: () => Promise<boolean>;
  onEditUserMessage?: (messageId: string, newText: string) => void;
  onWithdrawSteer?: (messageId: string) => void;
  onForkAssistantMessage?: (messageId: string) => void;
  forkDisabled?: boolean;
  forkDisabledHint?: string;
  onAcpPermissionSelect?: (message: string) => void;
  onHitlDecision?: HitlDecisionHandler;
  onConfirmDispatchProposal?: (
    payload: DispatchProposalConfirmPayload,
  ) => Promise<boolean>;
  onOpenBrowser?: () => void;
  onEditFile?: () => void;
  onRunShellCommand?: (code: string) => void;
  shellCommandDisabled?: boolean;
  shellCommandDisabledTitle?: string;
  compactProcess?: boolean;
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

  if (!group.isGroup || group.messages.length === 1) {
    const msg = group.messages[0];
    if (msg.role === "assistant") {
      const slotMeta: EmbeddedMessageSlotMeta = {
        id: msg.id,
        role: msg.role,
        content: msg.content,
        msgPk: msg.msgPk,
      };
      return (
        <div
          data-message-id={msg.id}
          data-role="assistant"
          ref={(el) => {
            ctx.registerBubbleRef(msg.id, el);
          }}
        >
          {ctx.renderMessageBadge?.(slotMeta)}
          <AssistantTurnView
            messages={[msg]}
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
            onOpenBrowser={openBrowserHandler}
            onEditFile={ctx.onEditFile}
            onRunShellCommand={ctx.onRunShellCommand}
            shellCommandDisabled={ctx.shellCommandDisabled}
            shellCommandDisabledTitle={ctx.shellCommandDisabledTitle}
            compactProcess={ctx.compactProcess}
            isLatestAssistantTurn={groupIndex === ctx.lastAssistantGroupIndex}
          />
          {ctx.renderMessageFooter?.(slotMeta)}
          {ctx.renderAfterGroup?.(groupIndex)}
        </div>
      );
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

  const groupKey = group.messages[0]?.id ?? "assistant-turn";
  const lastGroupMsg = group.messages[group.messages.length - 1];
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
      key={groupKey}
      data-message-id={group.messages[0]?.id}
      data-role="assistant"
      ref={(el) => {
        for (const msg of group.messages) {
          ctx.registerBubbleRef(msg.id, el);
        }
      }}
    >
      {groupSlotMeta && ctx.renderMessageBadge?.(groupSlotMeta)}
      <AssistantTurnView
        messages={group.messages}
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
