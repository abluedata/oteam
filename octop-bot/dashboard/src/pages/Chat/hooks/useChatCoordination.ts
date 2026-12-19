import { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { message as antMessage } from "@/utils/antdMessage";
import {
  organizationMessagesApi,
  type LinkedTaskMessage,
  type PersonalExecution,
} from "../../../api/modules/organizationMessages";
import { newId } from "../../../api/modules/remote/types";

const HANDOFF =
  /^(?:(?:小\s*[OoＯｏ][，,：:\s]+)?(?:派活|交给团队)[：:]\s*|\/delegate(?:\s+|$))/i;

export function coordinationInstruction(text: string): string | null {
  const normalized = text.trim();
  const prefix = normalized.match(HANDOFF);
  return prefix ? normalized.slice(prefix[0].length).trim() : null;
}

type Props = {
  enabled: boolean;
  sourceId: string | null;
  onAccepted: (task: LinkedTaskMessage) => void;
};

export function useChatCoordination({ enabled, sourceId, onAccepted }: Props) {
  const { t } = useTranslation();
  const retries = useRef(new Map<string, string>());
  const pending = useRef(new Set<string>());

  const submit = useCallback(
    async (
      source: string | null,
      instruction: string,
      hasAttachments = false,
      execution?: PersonalExecution,
    ) => {
      if (!enabled) return false;
      if (!source) {
        antMessage.warning(t("chat.publishTask.coordinationNeedsChat"));
        return false;
      }
      if (
        !instruction ||
        Array.from(instruction).length > 4000 ||
        hasAttachments
      ) {
        antMessage.warning(t("chat.publishTask.coordinationTextOnly"));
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
          ...(execution && { execution }),
        });
        retries.current.delete(key);
        onAccepted(task);
        antMessage.success(t("chat.publishTask.coordinationAccepted"));
        return true;
      } catch (error) {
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
    [enabled, onAccepted, t],
  );

  const tryCoordinate = useCallback(
    (text: string, hasAttachments: boolean) => {
      if (!enabled) return false;
      const instruction = coordinationInstruction(text);
      if (instruction === null) return false;
      void submit(sourceId, instruction, hasAttachments);
      return true;
    },
    [enabled, sourceId, submit],
  );
  return { tryCoordinate, submit };
}
