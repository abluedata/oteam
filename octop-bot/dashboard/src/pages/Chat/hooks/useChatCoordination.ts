import { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { message as antMessage } from "@/utils/antdMessage";
import {
  organizationMessagesApi,
  type LinkedTaskMessage,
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

  return useCallback(
    (text: string, hasAttachments: boolean) => {
      if (!enabled) return false;
      const instruction = coordinationInstruction(text);
      if (instruction === null) return false;
      if (!sourceId) {
        antMessage.warning(t("chat.publishTask.coordinationNeedsChat"));
        return true;
      }
      if (
        !instruction ||
        Array.from(instruction).length > 4000 ||
        hasAttachments
      ) {
        antMessage.warning(t("chat.publishTask.coordinationTextOnly"));
        return true;
      }
      const key = JSON.stringify([sourceId, instruction]);
      if (pending.current.has(key)) return true;
      const commandId = retries.current.get(key) ?? newId();
      retries.current.set(key, commandId);
      pending.current.add(key);
      void organizationMessagesApi
        .coordinate({
          source_id: sourceId,
          instruction,
          command_id: commandId,
        })
        .then((task) => {
          retries.current.delete(key);
          onAccepted(task);
          antMessage.success(t("chat.publishTask.coordinationAccepted"));
        })
        .catch(() => {
          antMessage.error(t("chat.publishTask.coordinationUnconfirmed"));
        })
        .finally(() => pending.current.delete(key));
      return true;
    },
    [enabled, onAccepted, sourceId, t],
  );
}
