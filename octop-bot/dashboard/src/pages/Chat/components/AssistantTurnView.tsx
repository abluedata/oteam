import { useMemo } from "react";
import { ChevronRight, Globe } from "lucide-react";
import { useTranslation } from "react-i18next";
import cx from "classnames";
import type { HitlDecisionHandler } from "../../../api/types/hitl";
import type { ChatMessage } from "../hooks/useChat";
import {
  splitAssistantTurn,
  toAnswerOnlyMessage,
  turnUsedBrowserTool,
} from "../utils/messageContent";
import { layoutAssistantTurnHitl } from "../utils/layoutAssistantTurnHitl";
import { useAgent } from "../../../context/AgentContext";
import { TodoProgressPanel } from "../../../components/TodoProgressPanel";
import {
  collectWriteTodosFromMessages,
  isWriteTodosToolName,
} from "../../../utils/parseWriteTodos";
import MessageBubble from "./MessageBubble";
import { ToolMediaStrip } from "./ToolMediaStrip";
import {
  TurnProcessBlocks,
  turnHasProcessSummary,
  turnHasVisibleProcess,
} from "./TurnProcessBlocks";
import { collectTurnToolMedia } from "../../../utils/collectTurnToolMedia";
import { collectTurnKnowledgeCitations } from "../../../utils/collectTurnKnowledgeCitations";
import { KnowledgeCitationsStrip } from "./KnowledgeCitationsStrip";
import { messageSpeakerId } from "../utils/messageGrouping";
import { isAssistantProcessLive } from "./liveAssistantTurn";
import TurnFileChangeCard from "./TurnFileChangeCard";
import styles from "../index.module.less";
import BotCreationEvents from "../../OctopBot/BotCreationEvents";
import DispatchProposalCard, {
  type DispatchProposalConfirmPayload,
} from "./DispatchProposalCard";
import { separateDispatchProposals } from "../utils/dispatchProposal";
import { separateCreations } from "../../OctopBot/creationEvents";

interface AssistantTurnViewProps {
  messages: ChatMessage[];
  agentId?: string | null;
  isStreaming?: boolean;
  /** True while this assistant turn is still being generated (incl. between tool calls). */
  isTurnInProgress?: boolean;
  /** This group sits after the latest user message, even if the session flag is idle. */
  afterLatestUser?: boolean;
  /**
   * Speakers still generating in the session store (survives tool gaps after
   * the composer unlocks). Empty string = unlabeled host.
   */
  liveSpeakers?: ReadonlyArray<string>;
  onRegenerate?: (messageId: string) => void;
  onDisableStreamUsage?: () => Promise<boolean>;
  onEditUserMessage?: (messageId: string, newText: string) => void;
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
  /** True when this turn is the latest assistant turn in the transcript. */
  isLatestAssistantTurn?: boolean;
  /** Public transcripts hide read-aloud. It calls the signed-in voice API. */
  readAloud?: boolean;
}

function hasProcessContent(
  split: ReturnType<typeof splitAssistantTurn>,
  deferLoneDecision = false,
): boolean {
  return turnHasVisibleProcess(split, { deferLoneDecision });
}

function TurnErrorBubbles({
  messages,
  agentId,
  showAvatar,
  onRegenerate,
  onDisableStreamUsage,
  onEditUserMessage,
  onForkAssistantMessage,
  forkDisabled,
  forkDisabledHint,
  onRunShellCommand,
  shellCommandDisabled,
  shellCommandDisabledTitle,
  readAloud = true,
}: {
  messages: ChatMessage[] | undefined;
  agentId?: string | null;
  showAvatar: boolean;
  onRegenerate?: (messageId: string) => void;
  onDisableStreamUsage?: () => Promise<boolean>;
  onEditUserMessage?: (messageId: string, newText: string) => void;
  onForkAssistantMessage?: (messageId: string) => void;
  forkDisabled?: boolean;
  forkDisabledHint?: string;
  onRunShellCommand?: (code: string) => void;
  shellCommandDisabled?: boolean;
  shellCommandDisabledTitle?: string;
  readAloud?: boolean;
}) {
  if (!messages?.length) return null;
  return (
    <>
      {messages.map((message, index) => (
        <div key={message.id} className={styles.assistantTurnAnswer}>
          <MessageBubble
            message={message}
            agentId={agentId}
            showAvatar={showAvatar && index === 0}
            groupPosition="only"
            onRegenerate={onRegenerate}
            onDisableStreamUsage={onDisableStreamUsage}
            onEditUserMessage={onEditUserMessage}
            onForkAssistantMessage={onForkAssistantMessage}
            forkDisabled={forkDisabled}
            forkDisabledHint={forkDisabledHint}
            onRunShellCommand={onRunShellCommand}
            shellCommandDisabled={shellCommandDisabled}
            shellCommandDisabledTitle={shellCommandDisabledTitle}
            readAloud={readAloud}
          />
        </div>
      ))}
    </>
  );
}

/** True when any message in this turn belongs to a still-live speaker. */
function turnHasLiveSpeaker(
  messages: ChatMessage[],
  liveSpeakers: ReadonlyArray<string>,
): boolean {
  if (liveSpeakers.length === 0) return false;
  const live = new Set(liveSpeakers);
  for (const message of messages) {
    if (live.has(messageSpeakerId(message))) return true;
  }
  return false;
}

export default function AssistantTurnView({
  messages,
  agentId: agentIdProp,
  isTurnInProgress = false,
  afterLatestUser = false,
  liveSpeakers = [],
  onRegenerate,
  onDisableStreamUsage,
  onEditUserMessage,
  onForkAssistantMessage,
  forkDisabled,
  forkDisabledHint,
  onAcpPermissionSelect,
  onHitlDecision,
  onConfirmDispatchProposal,
  onOpenBrowser,
  onEditFile,
  onRunShellCommand,
  shellCommandDisabled,
  shellCommandDisabledTitle,
  compactProcess = false,
  isLatestAssistantTurn = false,
  readAloud = true,
}: AssistantTurnViewProps) {
  const { t } = useTranslation();
  const { activeAgentId } = useAgent();
  const agentId = agentIdProp ?? activeAgentId;
  const speakerAgentId =
    messages.map((item) => messageSpeakerId(item)).find(Boolean) || agentId;

  const speakerLive = turnHasLiveSpeaker(messages, liveSpeakers);
  const hasStreamingMsg = messages.some((m) => m.status === "streaming");
  const turnStreaming = isAssistantProcessLive({
    isTurnInProgress,
    afterLatestUser,
    hasStreamingMessage: hasStreamingMsg,
    speakerLive,
  });

  const hitlLayout = useMemo(
    () => layoutAssistantTurnHitl(messages),
    [messages],
  );
  const hasPendingHitl = messages.some((m) => m.hitlData?.status === "pending");

  const splitOpts = useMemo(
    () => ({ joinAnswerFragments: turnStreaming }),
    [turnStreaming],
  );

  const segmentProcess = useMemo(
    () =>
      hitlLayout.segments.map((seg) => {
        const { remaining: withoutCreations, created } = separateCreations(
          seg.processMessages,
          false,
        );
        const { remaining, proposals } =
          separateDispatchProposals(withoutCreations);
        return {
          split: splitAssistantTurn(remaining, splitOpts),
          hitl: seg.hitlMessage,
          created,
          proposals,
        };
      }),
    [hitlLayout, splitOpts],
  );
  const { trailingSplit, trailingCreations, trailingProposals } =
    useMemo(() => {
      const { remaining: withoutCreations, created } = separateCreations(
        hitlLayout.trailingMessages,
        false,
      );
      const { remaining, proposals } =
        separateDispatchProposals(withoutCreations);
      return {
        trailingSplit: splitAssistantTurn(remaining, splitOpts),
        trailingCreations: created,
        trailingProposals: proposals,
      };
    }, [hitlLayout, splitOpts]);

  const fullSplit = useMemo(
    () => splitAssistantTurn(messages, splitOpts),
    [messages, splitOpts],
  );

  const toolMedia = useMemo(
    () => collectTurnToolMedia(fullSplit, speakerAgentId),
    [fullSplit, speakerAgentId],
  );
  const knowledgeCitations = useMemo(
    () => collectTurnKnowledgeCitations(fullSplit),
    [fullSplit],
  );

  const usedBrowser = turnUsedBrowserTool(fullSplit);
  const showOpenBrowser = usedBrowser && !!onOpenBrowser;
  // The change card mounts whenever the dock handler exists — turns whose
  // files were written by a subagent are invisible to the client-side tool
  // scan, and only the server summary knows about them. The card itself
  // renders nothing when neither source has files. Turn *visibility* keeps
  // the cheap client gate so empty placeholder turns stay unrendered.
  const showEditFile = !!onEditFile;
  // The card alone makes a turn visible: server-only file changes
  // (subagent writes) must keep an otherwise quiet turn rendered, and a
  // streaming write-tool turn stays visible in compact-process mode.
  // Empty placeholders collapse via the .turnInset:empty rule.
  const editFileVisible = showEditFile;
  const hasToolMedia =
    toolMedia.images.length > 0 ||
    toolMedia.videos.length > 0 ||
    toolMedia.files.length > 0;

  const todoItems = useMemo(
    () => collectWriteTodosFromMessages(messages),
    [messages],
  );
  const todoStreaming =
    turnStreaming &&
    messages.some(
      (m) => m.status === "streaming" && isWriteTodosToolName(m.toolData?.name),
    );

  // A decision stamp often lands before the first tool. Showing it on its
  // own, then folding it in, flashes a one-line row. Hold that row until the
  // reply has tools or the turn settles.
  const deferLoneDecision = turnStreaming && !hasPendingHitl;
  const firstProcessSegmentIdx = compactProcess
    ? -1
    : segmentProcess.findIndex(({ split }) =>
        hasProcessContent(split, deferLoneDecision),
      );
  const firstSummaryIdx = compactProcess
    ? -1
    : segmentProcess.findIndex(({ split }) =>
        turnHasProcessSummary(split, { deferLoneDecision }),
      );
  const showTrailingProcess =
    !compactProcess && hasProcessContent(trailingSplit, deferLoneDecision);
  const trailingHasSummary =
    !compactProcess &&
    turnHasProcessSummary(trailingSplit, { deferLoneDecision });
  const anyProcessShown = firstProcessSegmentIdx >= 0 || showTrailingProcess;
  const errors = [...(trailingSplit.errorMessages ?? [])];
  const last = messages.at(-1);
  if (
    last &&
    !turnStreaming &&
    !hasPendingHitl &&
    !fullSplit.answerMessage &&
    !fullSplit.errorMessages?.length &&
    !hasToolMedia &&
    !knowledgeCitations.length &&
    !todoItems.length &&
    !trailingCreations.length &&
    !trailingProposals.length &&
    !segmentProcess.some((segment) => segment.created.length) &&
    !segmentProcess.some((segment) => segment.proposals.length) &&
    !messages.some((message) => message.attachments?.length)
  ) {
    const failed = fullSplit.tools.findLast(
      (tool) => tool.status === "error" || tool.toolData?.errorCode,
    );
    if (failed || (fullSplit.thinkings.length && !fullSplit.tools.length)) {
      const denied =
        /permission check failed|permission denied|user denied permission/i.test(
          failed?.toolData?.output ?? "",
        );
      errors.push({
        id: last.id,
        timestamp: last.timestamp,
        role: "assistant",
        status: "error",
        content: denied
          ? t("chat.toolDeniedNoReply", "工具请求未获授权，未收到最终回复。")
          : t(
              "chat.noFinalReply",
              "本轮已结束，未收到最终回复。请核对执行记录后再试。",
            ),
      });
    }
  }

  const todoPanel =
    todoItems.length > 0 ? (
      <TodoProgressPanel
        items={todoItems}
        isStreaming={todoStreaming}
        followingProcessSummary={anyProcessShown}
      />
    ) : null;
  const todoAtTop = todoPanel && !anyProcessShown ? todoPanel : null;

  const isWrapupTurn = messages.some((item) => item.teamWrapup);
  const hasVisibleTurn =
    Boolean(todoAtTop) ||
    trailingCreations.length > 0 ||
    anyProcessShown ||
    segmentProcess.some(
      ({ split }) =>
        split.answerMessage || (split.errorMessages?.length ?? 0) > 0,
    ) ||
    hitlLayout.segments.length > 0 ||
    Boolean(trailingSplit.answerMessage) ||
    errors.length > 0 ||
    hasToolMedia ||
    knowledgeCitations.length > 0 ||
    showOpenBrowser ||
    editFileVisible;
  // A decision-only placeholder has no row yet. Rendering an empty turn
  // would shift the layout before the avatar and the first status settle.
  if (!hasVisibleTurn) return null;

  const trailingBody = (
    <>
      {showTrailingProcess ? (
        <>
          <TurnProcessBlocks
            split={trailingSplit}
            isStreaming={turnStreaming && !hasPendingHitl}
            onAcpPermissionSelect={onAcpPermissionSelect}
            hideToolMedia={hasToolMedia}
            agentId={speakerAgentId}
            showAvatar={firstSummaryIdx < 0 && trailingHasSummary}
          />
          {todoPanel && firstProcessSegmentIdx < 0 ? (
            <div className={styles.turnInset}>{todoPanel}</div>
          ) : null}
        </>
      ) : null}
      {hasToolMedia && (
        <div className={styles.turnInset}>
          <ToolMediaStrip
            images={toolMedia.images}
            videos={toolMedia.videos}
            files={toolMedia.files}
            agentId={speakerAgentId}
          />
        </div>
      )}
      {trailingCreations.length > 0 && (
        <BotCreationEvents items={trailingCreations} />
      )}
      {trailingProposals.map((proposal) => (
        <DispatchProposalCard
          key={proposal.proposal_id}
          proposal={proposal}
          onConfirm={onConfirmDispatchProposal}
        />
      ))}
      {trailingSplit.answerMessage ? (
        <div className={styles.assistantTurnAnswer}>
          <MessageBubble
            message={toAnswerOnlyMessage(trailingSplit.answerMessage)}
            agentId={agentId}
            showAvatar={firstSummaryIdx < 0 && !trailingHasSummary}
            onRegenerate={onRegenerate}
            onDisableStreamUsage={onDisableStreamUsage}
            onEditUserMessage={onEditUserMessage}
            onForkAssistantMessage={onForkAssistantMessage}
            forkDisabled={forkDisabled}
            forkDisabledHint={forkDisabledHint}
            groupPosition="only"
            isLatestAssistant={isLatestAssistantTurn && !turnStreaming}
            onRunShellCommand={onRunShellCommand}
            shellCommandDisabled={shellCommandDisabled}
            shellCommandDisabledTitle={shellCommandDisabledTitle}
            readAloud={readAloud}
          />
        </div>
      ) : null}
      <TurnErrorBubbles
        messages={errors}
        agentId={agentId}
        showAvatar={
          firstSummaryIdx < 0 &&
          !trailingHasSummary &&
          !trailingSplit.answerMessage
        }
        onRegenerate={onRegenerate}
        onDisableStreamUsage={onDisableStreamUsage}
        onEditUserMessage={onEditUserMessage}
        onForkAssistantMessage={onForkAssistantMessage}
        forkDisabled={forkDisabled}
        forkDisabledHint={forkDisabledHint}
        onRunShellCommand={onRunShellCommand}
        shellCommandDisabled={shellCommandDisabled}
        shellCommandDisabledTitle={shellCommandDisabledTitle}
        readAloud={readAloud}
      />
      {knowledgeCitations.length > 0 ? (
        <div className={styles.turnInset}>
          <KnowledgeCitationsStrip citations={knowledgeCitations} />
        </div>
      ) : null}
      {showOpenBrowser && (
        <div className={styles.turnInset}>
          <button
            type="button"
            className={cx(
              styles.openBrowserPrompt,
              turnStreaming && styles.openBrowserPromptActive,
            )}
            onClick={onOpenBrowser}
            aria-label={t("chat.openBrowser")}
          >
            <Globe
              size={16}
              strokeWidth={2}
              className={styles.openBrowserPromptIcon}
              aria-hidden="true"
            />
            <span>{t("chat.openBrowser")}</span>
            <ChevronRight
              size={14}
              className={styles.openBrowserPromptArrow}
              aria-hidden="true"
            />
          </button>
        </div>
      )}
      {showEditFile && (
        <div className={styles.turnInset}>
          <TurnFileChangeCard
            messages={messages}
            // Team dispatch writes into the room host workspace, so open I/O
            // with the host id — not the speaking member.
            agentId={agentId}
            streaming={turnStreaming}
            isLatestTurn={afterLatestUser}
            onOpenList={onEditFile}
          />
        </div>
      )}
    </>
  );

  return (
    <div className={styles.assistantTurn}>
      {todoAtTop ? <div className={styles.turnInset}>{todoAtTop}</div> : null}
      {segmentProcess.map(({ split, hitl, created, proposals }, idx) => {
        const showProcess =
          !compactProcess && hasProcessContent(split, deferLoneDecision);
        // Freeze process spinner while a pending approval card is open.
        const processStreaming =
          turnStreaming &&
          !hasPendingHitl &&
          idx === segmentProcess.length - 1 &&
          hitlLayout.trailingMessages.length === 0;
        return (
          <div key={hitl.id} className={styles.hitlSegment}>
            {showProcess ? (
              <>
                <TurnProcessBlocks
                  split={split}
                  isStreaming={processStreaming}
                  onAcpPermissionSelect={onAcpPermissionSelect}
                  hideToolMedia={hasToolMedia}
                  agentId={speakerAgentId}
                  showAvatar={idx === firstSummaryIdx}
                />
                {todoPanel && idx === firstProcessSegmentIdx ? (
                  <div className={styles.turnInset}>{todoPanel}</div>
                ) : null}
              </>
            ) : null}
            {created.length > 0 && <BotCreationEvents items={created} />}
            {proposals.map((proposal) => (
              <DispatchProposalCard
                key={proposal.proposal_id}
                proposal={proposal}
                onConfirm={onConfirmDispatchProposal}
              />
            ))}
            {split.answerMessage ? (
              <div className={styles.assistantTurnAnswer}>
                <MessageBubble
                  message={toAnswerOnlyMessage(split.answerMessage)}
                  agentId={agentId}
                  showAvatar={!showProcess}
                  groupPosition="only"
                  onRegenerate={onRegenerate}
                  onDisableStreamUsage={onDisableStreamUsage}
                  onEditUserMessage={onEditUserMessage}
                  onForkAssistantMessage={onForkAssistantMessage}
                  forkDisabled={forkDisabled}
                  forkDisabledHint={forkDisabledHint}
                  onRunShellCommand={onRunShellCommand}
                  shellCommandDisabled={shellCommandDisabled}
                  shellCommandDisabledTitle={shellCommandDisabledTitle}
                  readAloud={readAloud}
                />
              </div>
            ) : null}
            <TurnErrorBubbles
              messages={split.errorMessages}
              agentId={agentId}
              showAvatar={!showProcess && !split.answerMessage}
              onRegenerate={onRegenerate}
              onDisableStreamUsage={onDisableStreamUsage}
              onEditUserMessage={onEditUserMessage}
              onForkAssistantMessage={onForkAssistantMessage}
              forkDisabled={forkDisabled}
              forkDisabledHint={forkDisabledHint}
              onRunShellCommand={onRunShellCommand}
              shellCommandDisabled={shellCommandDisabled}
              shellCommandDisabledTitle={shellCommandDisabledTitle}
              readAloud={readAloud}
            />
            <MessageBubble
              message={hitl}
              agentId={agentId}
              onHitlDecision={onHitlDecision}
              groupPosition="only"
              readAloud={readAloud}
            />
          </div>
        );
      })}
      {isWrapupTurn ? (
        <div className={styles.teamWrapupTurn}>
          <span className={styles.teamWrapupBadge}>
            {t("chat.teamWrapupBadge", { defaultValue: "主持人总结" })}
          </span>
          {trailingBody}
        </div>
      ) : (
        trailingBody
      )}
    </div>
  );
}
