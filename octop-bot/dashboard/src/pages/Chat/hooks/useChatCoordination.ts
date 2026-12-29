import { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { message as antMessage } from "@/utils/antdMessage";
import {
  organizationMessagesApi,
  type LinkedTaskMessage,
  type DispatchProposalConfirmPayload,
  type PersonalExecution,
} from "../../../api/modules/organizationMessages";
import { parseApiError } from "../../../utils/apiError";
import { explainPersonalStepError } from "../components/personalStepHelpers";
import { newId } from "../../../api/modules/remote/types";
import { coordinationCommand } from "../utils/coordinationCommands";

export function coordinationInstruction(text: string): string | null {
  const command = coordinationCommand(text);
  return command?.kind === "delegate" ? command.instruction : null;
}

type Props = {
  enabled: boolean;
  canConfirm?: boolean;
  sourceId: string | null;
  latestMessageId?: string | null;
  resolveSource?: () => Promise<string | null>;
  onConfigure: () => void;
  onAccepted: (task: LinkedTaskMessage) => void;
};

export function useChatCoordination({
  enabled,
  canConfirm = enabled,
  sourceId,
  latestMessageId,
  resolveSource,
  onConfigure,
  onAccepted,
}: Props) {
  const { t } = useTranslation();
  const retries = useRef(new Map<string, string>());
  const pending = useRef(new Set<string>());

  const submit = useCallback(
    async (
      instruction: string,
      hasAttachments = false,
      execution?: PersonalExecution,
    ) => {
      if (!enabled) return false;
      if (
        !instruction ||
        Array.from(instruction).length > 4000 ||
        hasAttachments
      ) {
        antMessage.warning(t("chat.publishTask.coordinationTextOnly"));
        return false;
      }
      const source = sourceId || (await resolveSource?.());
      if (!source) {
        antMessage.warning(t("chat.publishTask.coordinationNeedsChat"));
        return false;
      }
      const key = JSON.stringify([source, instruction, execution]);
      if (pending.current.has(key)) return false;
      const commandId = retries.current.get(key) ?? newId();
      retries.current.set(key, commandId);
      pending.current.add(key);
      try {
        const task = await organizationMessagesApi.coordinate({
          source_id: source,
          instruction,
          command_id: commandId,
          ...(latestMessageId ? { source_message_id: latestMessageId } : {}),
          ...(execution && { execution }),
        });
        retries.current.delete(key);
        onAccepted(task);
        antMessage.success(t("chat.publishTask.coordinationAccepted"));
        return true;
      } catch (error) {
        const reason = parseApiError(error)?.details?.reason;
        const clarification =
          reason === "dispatch_declined"
            ? t("chat.publishTask.manualDeclined")
            : reason === "clarify_missing_material"
            ? t("chat.publishTask.manualMissingMaterial")
            : reason === "assistant_required"
            ? t("chat.publishTask.manualNeedsExpert")
            : reason === "clarification_required"
            ? t("chat.publishTask.manualNeedsTask")
            : "";
        if (clarification) {
          retries.current.delete(key);
          antMessage.warning(clarification);
          return false;
        }
        if (
          typeof reason === "string" &&
          /^(external_|workspace_|model_unavailable$|expert_unavailable$|expert_not_running$)/.test(
            reason,
          )
        ) {
          antMessage.error(explainPersonalStepError(reason, t));
          return false;
        }
        const forbidden =
          (error as { status?: number } | undefined)?.status === 403;
        antMessage.error(
          forbidden
            ? t(
                "chat.publishTask.execution.denied",
                "请检查当前私聊的权限和外接智能体授权。",
              )
            : t("chat.publishTask.coordinationUnconfirmed"),
        );
        return false;
      } finally {
        pending.current.delete(key);
      }
    },
    [enabled, sourceId, latestMessageId, resolveSource, onAccepted, t],
  );

  const tryCoordinate = useCallback(
    (text: string, hasAttachments: boolean) => {
      if (!enabled) return null;
      const command = coordinationCommand(text);
      if (!command) return null;
      if (command.kind === "team") {
        antMessage.info(t("chat.publishTask.useTeamButton"));
        return Promise.resolve(false);
      }
      const { instruction } = command;
      if (!instruction && !hasAttachments) {
        onConfigure();
        return Promise.resolve(false);
      }
      return submit(instruction, hasAttachments);
    },
    [enabled, onConfigure, submit, t],
  );
  const confirmDispatchProposal = useCallback(
    async (payload: DispatchProposalConfirmPayload) => {
      if (!canConfirm || !sourceId) return false;
      const key = payload.proposal_id;
      if (pending.current.has(key)) return false;
      pending.current.add(key);
      try {
        const task = await organizationMessagesApi.confirmProposal({
          source_id: sourceId,
          proposal_id: payload.proposal_id,
          version: payload.version,
          answers: payload.answers,
          workspace_modes: payload.workspace_modes,
          ...(payload.task_workspace_ids?.length
            ? { task_workspace_ids: payload.task_workspace_ids }
            : {}),
        });
        onAccepted(task);
        return true;
      } catch (error) {
        const reason = parseApiError(error)?.details?.reason;
        const status = (error as { status?: number } | undefined)?.status;
        antMessage.error(
          typeof reason === "string" &&
            /^(external_|workspace_|model_unavailable$|expert_unavailable$|expert_not_running$)/.test(
              reason,
            )
            ? explainPersonalStepError(reason, t)
            : reason === "dispatch_declined"
            ? t("chat.publishTask.manualDeclined")
            : reason === "assistant_required"
            ? t("dispatchProposal.needTarget")
            : reason === "task_completed"
            ? t("dispatchProposal.taskCompleted")
            : status && status < 500
            ? t("dispatchProposal.stale")
            : t("chat.publishTask.coordinationUnconfirmed"),
        );
        return false;
      } finally {
        pending.current.delete(key);
      }
    },
    [canConfirm, sourceId, onAccepted, t],
  );
  return { tryCoordinate, submit, confirmDispatchProposal };
}
