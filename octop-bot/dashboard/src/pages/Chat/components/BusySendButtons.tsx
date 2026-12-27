import { Tooltip } from "antd";
import { Clock, Send } from "lucide-react";
import { useTranslation } from "react-i18next";
import styles from "../index.module.less";

export function BusySendButtons({
  onSubmit,
  onDefer,
  shortcut,
}: {
  onSubmit: () => void;
  onDefer?: () => void;
  shortcut?: boolean;
}) {
  const { t } = useTranslation();
  const title = t(
    onDefer
      ? "chat.parallel.action"
      : shortcut
      ? "chat.send"
      : "chat.queue.action",
  );
  return (
    <>
      {onDefer && (
        <Tooltip title={t("chat.parallel.defer")} mouseEnterDelay={0.4}>
          <button
            className={styles.secondaryBtn}
            type="button"
            onClick={onDefer}
            aria-label={t("chat.queue.action")}
          >
            <Clock size={16} />
          </button>
        </Tooltip>
      )}
      <Tooltip title={title} mouseEnterDelay={0.4}>
        <button
          className={styles.sendBtn}
          type="button"
          onClick={onSubmit}
          title={title}
          aria-label={title}
        >
          <Send size={18} />
        </button>
      </Tooltip>
    </>
  );
}
