import { useLayoutEffect, useRef, useState } from "react";
import { Button, Tooltip } from "antd";
import { Wand2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { textAssistApi } from "../api/modules/textAssist";
import { message } from "../utils/antdMessage";
import { apiErrorMessage } from "../utils/apiError";
import { stripThinkingTags } from "../pages/Chat/utils/chatAttachments";

interface Edit {
  scope: string;
  draft: string;
  disabled?: boolean;
  agentId?: string | null;
  model?: string | null;
  apply: (text: string) => void;
}

export function usePromptPolish({
  scope,
  draft,
  disabled,
  agentId,
  model,
  apply,
}: Edit) {
  const { t } = useTranslation();
  const [polishing, setPolishing] = useState(false);
  const current = useRef<symbol | null>(null);
  // A reply belongs to one revision of one draft. Never restore an edit
  // after a send, a tab change, another keystroke or unmount.
  useLayoutEffect(() => {
    setPolishing(false);
    return () => {
      current.current = null;
    };
  }, [scope, draft, disabled, model]);
  async function polish() {
    if (!draft.trim() || current.current || disabled) return;
    const ticket = Symbol();
    current.current = ticket;
    setPolishing(true);
    try {
      const result = await textAssistApi.assist({
        kind: "chat.prompt",
        text: draft.trim(),
        allow_external: true,
        ...(agentId ? { agent_id: agentId } : {}),
        ...(model ? { default_model: model } : {}),
      });
      if (current.current !== ticket) return;
      const next = stripThinkingTags(result.text?.trim() ?? "").trim();
      if (!next) {
        message.error(t("chat.polish.emptyResult"));
        return;
      }
      apply(next);
    } catch (error) {
      if (current.current === ticket)
        message.error(apiErrorMessage(error, t("chat.polish.failed"), t));
    } finally {
      if (current.current === ticket) {
        current.current = null;
        setPolishing(false);
      }
    }
  }
  return { polish, polishing };
}

export function PromptPolish(props: Edit) {
  const { t } = useTranslation();
  const { polish, polishing } = usePromptPolish(props);
  const label = t("chat.polish.tooltip");
  return (
    <Tooltip title={label}>
      <Button
        type="text"
        htmlType="button"
        aria-label={label}
        icon={<Wand2 size={16} />}
        loading={polishing}
        disabled={props.disabled || !props.draft.trim() || polishing}
        onClick={() => void polish()}
      />
    </Tooltip>
  );
}
