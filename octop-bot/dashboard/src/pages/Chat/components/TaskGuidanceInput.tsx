import { useRef, useState } from "react";
import { Button, Input } from "antd";
import { Send } from "lucide-react";
import styles from "./TaskMessages.module.less";
import { MAX_PRIVATE_TEXT } from "../utils/coordinationCommands";
import { useTranslation } from "react-i18next";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { desktopApi } from "../../../api/modules/remote/desktop";
import { newId, type Command } from "../../../api/modules/remote/types";
import { message } from "../../../utils/antdMessage";
import { apiErrorMessage } from "../../../utils/apiError";

export function TaskGuidanceInput({
  item,
  onRefresh,
}: {
  item: LinkedTaskMessage;
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const retry = useRef<Command | null>(null);

  async function send() {
    const text = draft.trim();
    if (!text || sending) return;
    // Keep the original receipt key when retrying after a lost connection.
    const command: Command =
      retry.current?.text === text
        ? retry.current
        : {
            target_type: "team_task",
            target_id: item.group_id,
            run_id: item.run_id,
            generation: item.generation,
            requirements_version: item.requirements_version,
            kind: "append",
            command_id: newId(),
            text,
          };
    retry.current = command;
    setSending(true);
    try {
      await desktopApi.command(command);
      retry.current = null;
      setDraft("");
      message.success(t("chat.publishTask.guideReceived", "追加要求已受理。"));
      onRefresh();
    } catch (error) {
      message.error(
        apiErrorMessage(
          error,
          t("chat.publishTask.actionFailed", "任务操作失败"),
          t,
        ),
      );
    } finally {
      setSending(false);
    }
  }

  return (
    <div className={styles.guidance}>
      <Input
        variant="borderless"
        aria-label={t("chat.publishTask.guide", "引导任务方向")}
        placeholder={t(
          "chat.publishTask.guideHint",
          "引导任务方向，例如只列今天的事项",
        )}
        value={draft}
        maxLength={MAX_PRIVATE_TEXT}
        disabled={sending}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (
            event.key !== "Enter" ||
            event.nativeEvent.isComposing ||
            event.keyCode === 229
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          void send();
        }}
      />
      <Button
        type="text"
        icon={<Send size={14} aria-hidden />}
        aria-label={t("chat.publishTask.sendGuide", "发送引导")}
        title={t("chat.publishTask.sendGuide", "发送引导")}
        loading={sending}
        disabled={!draft.trim()}
        onClick={() => void send()}
      >
        <span className={styles.actionLabel}>
          {t("chat.publishTask.sendGuide", "发送引导")}
        </span>
      </Button>
    </div>
  );
}
