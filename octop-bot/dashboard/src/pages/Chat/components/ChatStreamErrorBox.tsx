import { RotateCcw, Settings } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import type { ChatMessage } from "../hooks/useChat";
import {
  chatStreamErrorAction,
  formatChatStreamError,
} from "../../../utils/chatStreamError";
import {
  ConnectorAuthAction,
  isConnectorAuthError,
} from "./ConnectorAuthAction";
import styles from "../index.module.less";
import detailStyles from "./ChatStreamErrorBox.module.less";

interface Props {
  source: string;
  errorInfo: ChatMessage["errorInfo"];
  onRetry?: () => void;
  onDisableStreamUsage?: () => Promise<boolean>;
}

function formatErrorDebugTags(errorInfo: ChatMessage["errorInfo"]): string[] {
  if (!errorInfo) return [];
  const parts: string[] = [];
  if (errorInfo.code) parts.push(`code: ${errorInfo.code}`);
  if (errorInfo.source) parts.push(`source: ${errorInfo.source}`);
  if (typeof errorInfo.status_code === "number") {
    parts.push(`HTTP ${errorInfo.status_code}`);
  }
  if (errorInfo.retryable) parts.push("retryable");
  return parts;
}

export default function ChatStreamErrorBox({
  source,
  errorInfo,
  onRetry,
  onDisableStreamUsage,
}: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const body = formatChatStreamError(source, t);
  const action = chatStreamErrorAction(source);
  const connectorAuthError = isConnectorAuthError(errorInfo?.code, source);
  const tags = formatErrorDebugTags(errorInfo);

  return (
    <div className={styles.errorMessageBox} role="alert">
      <div className={styles.errorMessageHeader}>
        <span className={styles.errorMessageIcon}>⚠</span>
        <span className={styles.errorMessageTitle}>
          {t("chat.errorOccurred", "出现错误")}
        </span>
      </div>
      {body && <div className={styles.errorMessageBody}>{body}</div>}
      {(tags.length > 0 || (source.trim() && body !== source.trim())) && (
        <details className={detailStyles.details}>
          <summary>{t("errors.details")}</summary>
          <pre>{source}</pre>
          {tags.length > 0 && (
            <div className={styles.errorDebugRow}>
              {tags.map((tag) => (
                <span key={tag} className={styles.errorDebugTag}>
                  {tag}
                </span>
              ))}
            </div>
          )}
        </details>
      )}
      {(action || onRetry || connectorAuthError) && (
        <div className={styles.errorActionRow}>
          {connectorAuthError && (
            <ConnectorAuthAction
              details={errorInfo?.details}
              onAuthorized={onRetry}
            />
          )}
          {action?.fix === "disable_stream_usage" && onDisableStreamUsage ? (
            <button
              className={styles.errorRetryBtn}
              onClick={() => {
                void onDisableStreamUsage().then((ok) => {
                  if (ok) onRetry?.();
                });
              }}
              type="button"
            >
              <RotateCcw size={13} />
              {t(action.labelKey)}
            </button>
          ) : action ? (
            <button
              className={styles.errorConfigBtn}
              onClick={() => navigate(action.path)}
              type="button"
            >
              <Settings size={13} />
              {t(action.labelKey)}
            </button>
          ) : null}
          {onRetry && (
            <button
              className={styles.errorRetryBtn}
              onClick={onRetry}
              type="button"
            >
              <RotateCcw size={13} />
              {t("chat.retry", "重试")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
