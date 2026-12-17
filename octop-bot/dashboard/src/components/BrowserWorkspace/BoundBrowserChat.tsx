import { useEffect, useState } from "react";
import { Button, Input } from "antd";
import { useTranslation } from "react-i18next";
import { useChat } from "../../pages/Chat/hooks/useChat";
import MessageList from "../../pages/Chat/components/MessageList";
import styles from "../BrowserAiPanel.module.less";
import chatStyles from "../../pages/Chat/index.module.less";

export function BoundBrowserChat({
  agent,
  thread,
}: {
  agent: string;
  thread: string;
}) {
  const { t } = useTranslation();
  const [draft, set] = useState("");
  const { messages, isStreaming, loadHistory, sendMessage } = useChat(
    thread,
    agent,
  );
  useEffect(() => {
    void loadHistory(thread);
  }, [thread, loadHistory]);
  return (
    <div className={styles.panel}>
      <strong>
        {t("ego.chat")} · {agent}
      </strong>
      <div className={styles.messages + " " + chatStyles.messageListWrapper}>
        <MessageList
          messages={messages}
          isStreaming={isStreaming}
          sessionKey={thread}
        />
      </div>
      <Input.TextArea
        autoSize={{ minRows: 2, maxRows: 5 }}
        value={draft}
        onChange={(e) => set(e.target.value)}
      />
      <Button
        type="primary"
        disabled={!draft.trim() || isStreaming}
        onClick={() => {
          sendMessage(draft.trim(), "", agent, undefined, thread);
          set("");
        }}
      >
        {t("ego.send")}
      </Button>
    </div>
  );
}
