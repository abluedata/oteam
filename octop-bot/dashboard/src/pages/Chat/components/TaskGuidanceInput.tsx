import { useRef, useState } from "react";
import { Button, Input, Space } from "antd";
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
      message.success(
        t("chat.publishTask.guideReceived", "已收到引导，将按新要求继续执行。"),
      );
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
    <Space.Compact block>
      <Input
        aria-label={t("chat.publishTask.guide", "引导任务方向")}
        placeholder={t(
          "chat.publishTask.guideHint",
          "引导任务方向，例如只列今天的事项",
        )}
        value={draft}
        maxLength={4000}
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
        type="primary"
        loading={sending}
        disabled={!draft.trim()}
        onClick={() => void send()}
      >
        {t("chat.publishTask.sendGuide", "发送引导")}
      </Button>
    </Space.Compact>
  );
}
