import { Button, Spin } from "antd";
import { useTranslation } from "react-i18next";
import { Archive } from "lucide-react";
import { classifyChatStreamError } from "../../../utils/chatStreamError";
import { contextUsedPercent } from "../hooks/useChatContextWindow";
import type { CompactionProgress } from "../hooks/contextCompaction";
import styles from "./ContextNotice.module.less";

export function ContextNotice({
  progress,
  max: windowSize,
  error,
  disabled,
  onCompact,
}: {
  progress?: CompactionProgress;
  max: number;
  error?: string;
  disabled?: boolean;
  onCompact: () => void;
}) {
  const { t } = useTranslation();
  const overflow =
    error &&
    (error.includes(t("stream_errors.context_length")) ||
      classifyChatStreamError(error) === "stream_errors.context_length");
  if (!progress && !overflow) return null;
  const { before, after, max = windowSize } = progress ?? {};
  return (
    <div role="status" className={styles.notice}>
      {progress?.phase === "started" ? (
        <>
          <Spin size="small" />
          {t("chat.contextWindow.compacting")}
        </>
      ) : overflow ? (
        <>
          <span>{t("chat.contextWindow.overflow")}</span>
          <Button size="small" disabled={disabled} onClick={onCompact}>
            {t("chat.contextWindow.compact")}
          </Button>
        </>
      ) : (
        <>
          <Archive size={14} aria-hidden />
          {t("chat.contextWindow.compacted")}
          {before && after && max > 0 ? (
            <span>
              ≈ {contextUsedPercent(before, max)}% →{" "}
              {contextUsedPercent(after, max)}%
            </span>
          ) : null}
        </>
      )}
    </div>
  );
}
