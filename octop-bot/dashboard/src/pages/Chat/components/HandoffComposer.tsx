import { useLayoutEffect, useRef, useState } from "react";
import { MAX_PRIVATE_TEXT } from "../utils/coordinationCommands";
import { useTranslation } from "react-i18next";
import {
  externalAgentLabels,
  isExternalAgentId,
} from "../../../api/modules/externalAgents";
import {
  organizationMessagesApi,
  type LinkedTaskMessage,
  type ReceiptQuote,
} from "../../../api/modules/organizationMessages";
import { newId } from "../../../api/modules/remote/types";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import { parseApiError } from "../../../utils/apiError";
import type { ChatAttachment } from "../hooks/useChat";
import {
  assignedSteps,
  type TaskConversation,
} from "../utils/taskConversations";
import { TEAM_SUMMARY } from "../utils/miraTaskHelpers";
import ChatInput, { type ChatInputHandle } from "./ChatInput";
import styles from "./HandoffConversation.module.less";

type Continue = Parameters<typeof organizationMessagesApi.continueTask>[0];

export interface HandoffComposerProps {
  hidden?: boolean;
  coordinator?: string;
  reply?: { quote: ReceiptQuote; valid: boolean; clear: () => void };
  report?: string;
  expert: string;
  conversation: TaskConversation;
  refreshLinks: () => Promise<void>;
  rememberLinkedTask: (item: LinkedTaskMessage) => void;
  onDelegateFollowUp?: (
    text: string,
    files?: ChatAttachment[],
  ) => void | boolean | Promise<boolean>;
}

export function HandoffComposer({
  coordinator: origin,
  hidden,
  reply,
  report,
  expert,
  conversation,
  rememberLinkedTask,
  refreshLinks,
  onDelegateFollowUp,
}: HandoffComposerProps) {
  const { t } = useTranslation();
  const { latest: item, root } = conversation;
  const step = assignedSteps(item).find((s) => s.agent === expert);
  const model = step?.model;
  const runner = step?.runner;
  const user = useCurrentUser();
  const summary = expert === TEAM_SUMMARY;
  const coordinator = origin || t("handoffPane.chief", "小o");
  const name = summary
    ? coordinator
    : step?.expert_name || item.selected_experts?.[0] || expert;
  const input = useRef<ChatInputHandle>(null);
  useLayoutEffect(() => {
    if (reply?.valid && !hidden) input.current?.focusComposer();
  }, [reply?.quote, reply?.valid, hidden]);

  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [choice, setChoice] = useState<{
    task: string;
    value: Continue["round_model"];
  }>();
  const roundModel = choice?.task === item.group_id ? choice.value : undefined;
  const retry = useRef<Continue | null>(null);
  const busy = useRef(false);
  const question =
    item.status === "waiting" && !item.question_expired && item.question_id;
  const allowed =
    item.strategy === "single" &&
    !item.revoked &&
    !item.archived_at &&
    !item.workspace_name &&
    !item.workspace_mounts?.length &&
    item.selected_expert_ids?.length === 1 &&
    item.selected_expert_ids[0] === expert &&
    (item.status === "completed" ||
      Boolean(question) ||
      (item.can_guide && ["running", "accepted"].includes(item.status)));
  const canBridgeViaChief = Boolean(
    !allowed &&
      !reply &&
      !item.revoked &&
      !item.archived_at &&
      onDelegateFollowUp,
  );
  const canSendAny = allowed || canBridgeViaChief;
  const allowImages = Boolean(allowed && item.status === "completed");

  async function confirm(text: string, files: ChatAttachment[] = []) {
    if (busy.current || !onDelegateFollowUp || confirmation !== item.group_id)
      return false;
    if (files.length) {
      setError(t("handoffPane.reattach"));
      return false;
    }
    busy.current = true;
    try {
      const ok = await onDelegateFollowUp(
        `@${name} #${item.link_id} ${t(
          "handoffPane.reconfirmRequest",
        )}\n${text}`,
      );
      if (ok === false) return false;
      setError("");
      setConfirmation("");
      setChoice(undefined);
      retry.current = null;
      return true;
    } catch {
      setError(t("handoffPane.failed"));
      return false;
    } finally {
      busy.current = false;
      void refreshLinks();
    }
  }

  async function send(text: string, files: ChatAttachment[] = []) {
    const body = text.trim();
    if (!canSendAny || busy.current || hidden || (reply && !reply.valid))
      return false;
    if (!body || Array.from(body).length > MAX_PRIVATE_TEXT) {
      setError(t(body ? "handoffPane.tooLong" : "handoffPane.imageText"));
      return false;
    }
    if (!allowed && canBridgeViaChief && onDelegateFollowUp) {
      const topic = (root.title || item.title || "").trim();
      const recipient = summary
        ? t("mira.teamRequest", {
            coordinator,
            defaultValue: `请${coordinator}汇总回复`,
          })
        : `@${name}`;
      const bridged = `${recipient}（${t("mira.relatedTask", "续接")} #${
        item.link_id
      }${topic ? `「${topic}」` : ""}）\n${body}`;
      const res = await onDelegateFollowUp(bridged, files);
      void refreshLinks();
      return res !== false;
    }
    const attachments = files.flatMap((file) =>
      file.kind === "image" &&
      file.workspacePath &&
      file.mediaType &&
      file.uploadId &&
      file.uploadTaskId === item.group_id
        ? [
            {
              workspace_path: file.workspacePath,
              media_type: file.mediaType,
              upload_id: file.uploadId,
            },
          ]
        : [],
    );
    if (
      files.length &&
      (!allowImages || attachments.length !== files.length || files.length > 4)
    ) {
      setError(
        t(
          !allowImages
            ? "handoffPane.imagesUnavailable"
            : "handoffPane.staleImage",
        ),
      );
      return false;
    }
    const previous = retry.current;
    const command: Continue =
      previous &&
      previous.text === body &&
      previous.quote?.message_id === reply?.quote.message_id &&
      previous.quote?.link_id === reply?.quote.link_id &&
      JSON.stringify(previous.round_model) === JSON.stringify(roundModel) &&
      JSON.stringify(previous.attachments ?? []) ===
        JSON.stringify(attachments) &&
      previous.task_id === item.group_id &&
      previous.requirements_version === item.requirements_version &&
      previous.run_id === item.run_id &&
      previous.generation === item.generation
        ? previous
        : {
            source_id: item.source_id,
            task_id: item.group_id,
            expert_id: expert,
            run_id: item.run_id,
            generation: item.generation,
            requirements_version: item.requirements_version,
            command_id: newId(),
            text: body,
            ...(reply ? { quote: reply.quote } : {}),
            ...(roundModel ? { round_model: roundModel } : {}),
            ...(attachments.length ? { attachments } : {}),
            ...(question ? { question_id: question } : {}),
          };
    retry.current = command;
    busy.current = true;
    setError("");
    setConfirmation("");
    try {
      const accepted = await organizationMessagesApi.continueTask(command);
      if (
        accepted.source_id !== item.source_id ||
        accepted.agent_id !== item.agent_id ||
        (reply &&
          (accepted.source_kind !== item.source_kind ||
            accepted.decider_id !== item.decider_id ||
            !accepted.personal_chat ||
            accepted.revoked ||
            accepted.archived_at ||
            accepted.parent_task_id !== item.group_id ||
            accepted.group_id === item.group_id ||
            accepted.selected_expert_ids?.length !== 1)) ||
        !(
          accepted.group_id === item.group_id ||
          accepted.parent_task_id === item.group_id
        ) ||
        !accepted.selected_expert_ids?.includes(expert)
      )
        throw new Error("stale");
      rememberLinkedTask(accepted);
      reply?.clear();
      retry.current = null;
      setChoice(undefined);
      return true;
    } catch (cause) {
      const parsed = parseApiError(cause);
      if (
        parsed?.code === "PRIVATE_TASK_CONFIRMATION_REQUIRED" ||
        parsed?.details?.reason === "confirmation_required"
      ) {
        setConfirmation(item.group_id);
        setError(t("apiErrors.PRIVATE_TASK_CONFIRMATION_REQUIRED"));
      } else if (parsed?.code === "PRIVATE_TASK_MODEL_UNAVAILABLE") {
        setError(t("apiErrors.PRIVATE_TASK_MODEL_UNAVAILABLE"));
      } else setError(t("handoffPane.failed"));
      return false;
    } finally {
      busy.current = false;
      void refreshLinks();
    }
  }

  return (
    <footer className={styles.footer} data-handoff-input="" hidden={hidden}>
      {reply && (
        <div className={styles.originBar} data-testid="quoted-receipt">
          <span className={styles.originText}>
            #{item.link_id} · {item.title} ·{" "}
            {t("handoffPane.roundNumber", {
              count: conversation.rounds.length,
              defaultValue: "第 {{count}} 轮",
            })}{" "}
            · {(report || item.result_excerpt || "").slice(0, 120)}
          </span>
          <button type="button" className={styles.detail} onClick={reply.clear}>
            {t("mira.cancelQuote", "取消引用")}
          </button>
        </div>
      )}
      <ChatInput
        ref={input}
        chiefChat
        managed
        botName={name}
        workspaceModel={
          canBridgeViaChief
            ? {
                name: coordinator,
                title: t("handoffPane.scope"),
              }
            : {
                name: isExternalAgentId(runner)
                  ? externalAgentLabels[runner]
                  : model || t("handoffPane.engine"),
                model: isExternalAgentId(runner) ? model : undefined,
                effort: step?.effort,
                title: t("handoffPane.bound"),
                round:
                  allowed && item.status === "completed" && runner
                    ? {
                        runner,
                        expert,
                        value: roundModel,
                        change: (value) =>
                          setChoice({ task: item.group_id, value }),
                      }
                    : undefined,
              }
        }
        handoff={{
          source_id: item.source_id,
          task_id: item.group_id,
          allowImages,
          placeholder: !canSendAny
            ? t("handoffPane.readOnly")
            : question
            ? t("handoffPane.answer")
            : canBridgeViaChief
            ? summary
              ? t("mira.teamSend", {
                  coordinator,
                  defaultValue: `向${coordinator}追问团队汇总`,
                })
              : t("mira.teamAskMember", {
                  name,
                  coordinator,
                  defaultValue: `请${coordinator}转交给 ${name}`,
                })
            : t("handoffPane.sendTo", { name }),
        }}
        agentId={summary ? item.agent_id || undefined : expert}
        threadId={JSON.stringify([
          "handoff",
          user?.id,
          item.source_id,
          root.group_id,
          expert,
        ])}
        isStreaming={false}
        disabled={!canSendAny}
        leading={
          error
            ? (submit) => (
                <div role="alert" className={styles.error}>
                  {error}
                  {!reply &&
                    confirmation === item.group_id &&
                    onDelegateFollowUp && (
                      <button type="button" onClick={() => submit(confirm)}>
                        {t("handoffPane.reconfirm", {
                          coordinator,
                          defaultValue: `交给${coordinator}重新确认`,
                        })}
                      </button>
                    )}
                </div>
              )
            : null
        }
        onCancel={() => {}}
        onSend={send}
      />
    </footer>
  );
}
