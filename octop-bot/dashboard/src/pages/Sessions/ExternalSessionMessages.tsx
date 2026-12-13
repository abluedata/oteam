import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Collapse, Space, Spin, Typography } from "antd";
import { Wrench } from "lucide-react";
import type {
  LocalSessionMessage,
  LocalSessionProvider,
} from "../../api/modules/localSessions";
import LazyMarkdown from "../../components/Markdown/LazyMarkdown";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { formatMessageTime } from "../../utils/formatMessageTime";
import { formatTurnIdentity, ProviderIcon } from "./SessionProviderBadge";

interface Props {
  provider: LocalSessionProvider;
  providerLabel?: string;
  sessionModel?: string;
  sessionEffort?: string;
  activeModel?: string;
  activeEffort?: string;
  messages: LocalSessionMessage[];
  turnActive: boolean;
  liveDelta: string;
  liveThinking: string;
  liveTool: string;
}

function TurnIdentityRow({
  provider,
  providerLabel,
  model,
  effort,
}: {
  provider: LocalSessionProvider;
  providerLabel?: string;
  model?: string;
  effort?: string;
}) {
  return (
    <div
      data-testid="assistant-turn-identity"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        marginBottom: 4,
        color: "var(--fn-text-tertiary)",
        fontSize: 12,
      }}
    >
      <ProviderIcon provider={provider} size={13} />
      <span>{formatTurnIdentity(provider, providerLabel, model, effort)}</span>
    </div>
  );
}

const INITIAL_VISIBLE_MESSAGES = 40;
const LOAD_MORE_STEP = 40;

export function ExternalSessionMessages({
  provider,
  providerLabel,
  sessionModel,
  sessionEffort,
  activeModel,
  activeEffort,
  messages,
  turnActive,
  liveDelta,
  liveThinking,
  liveTool,
}: Props) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_MESSAGES);
  const firstId = messages[0]?.message_id ?? "";
  useEffect(() => {
    setVisibleCount(INITIAL_VISIBLE_MESSAGES);
  }, [firstId]);

  const hiddenCount = Math.max(0, messages.length - visibleCount);
  const displayedMessages =
    hiddenCount > 0 ? messages.slice(hiddenCount) : messages;

  return (
    <>
      {hiddenCount > 0 && (
        <div
          style={{
            display: "flex",
            justifyContent: "center",
            padding: "4px 0",
          }}
        >
          <Button
            size="small"
            type="default"
            data-testid="load-older-session-messages"
            onClick={() => setVisibleCount((prev) => prev + LOAD_MORE_STEP)}
          >
            {t("workspaceSessions.loadOlderMessages", {
              count: hiddenCount,
              defaultValue: `查看更早的 ${hiddenCount} 条消息`,
            })}
          </Button>
        </div>
      )}
      {displayedMessages.map((msg) => {
        const isUser = msg.role === "user";
        const timeText = msg.created_at
          ? formatMessageTime(msg.created_at * 1000, timeZone)
          : "";
        return (
          <div
            key={msg.message_id}
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: isUser ? "flex-end" : "flex-start",
              gap: 4,
            }}
          >
            {msg.role === "assistant" && (
              <TurnIdentityRow
                provider={provider}
                providerLabel={providerLabel}
                model={msg.model || sessionModel}
                effort={msg.effort || sessionEffort}
              />
            )}
            <div
              style={{
                maxWidth: isUser ? "76%" : "100%",
                padding: isUser ? "9px 14px" : "2px 0 4px",
                borderRadius: isUser ? 12 : 0,
                background: isUser ? "var(--fn-bg-subtle)" : "transparent",
                color: "var(--fn-text-primary)",
                fontSize: 13.5,
                lineHeight: 1.65,
                overflowWrap: "anywhere",
              }}
            >
              {msg.thinking && (
                <Collapse
                  ghost
                  size="small"
                  style={{ marginBottom: 4 }}
                  items={[
                    {
                      key: "thinking",
                      label: (
                        <span
                          style={{
                            fontSize: 12,
                            color: "var(--fn-text-tertiary)",
                          }}
                        >
                          {t("workspaceSessions.thinkingBlock", "思考过程")}
                        </span>
                      ),
                      children: (
                        <Typography.Text
                          type="secondary"
                          style={{ whiteSpace: "pre-wrap", fontSize: 12 }}
                        >
                          {msg.thinking}
                        </Typography.Text>
                      ),
                    },
                  ]}
                />
              )}
              {msg.tool_summary && (
                <div
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    fontSize: 12,
                    color: "var(--fn-text-tertiary)",
                    marginBottom: 6,
                  }}
                >
                  <Wrench size={12} />
                  <span>{msg.tool_summary}</span>
                </div>
              )}
              <LazyMarkdown content={msg.content} />
            </div>
            {msg.role === "assistant" && timeText && (
              <div
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "flex-end",
                  fontSize: 11.5,
                  color: "var(--fn-text-tertiary)",
                  opacity: 0.85,
                }}
              >
                <span style={{ fontVariantNumeric: "tabular-nums" }}>
                  {timeText}
                </span>
              </div>
            )}
          </div>
        );
      })}

      {(turnActive || liveDelta || liveThinking) && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <TurnIdentityRow
            provider={provider}
            providerLabel={providerLabel}
            model={activeModel || sessionModel}
            effort={activeEffort || sessionEffort}
          />
          <Space size={6}>
            <Spin size="small" />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {liveTool || t("workspaceSessions.generating", "正在输出…")}
            </Typography.Text>
          </Space>
          {liveThinking && (
            <Typography.Text
              type="secondary"
              style={{ whiteSpace: "pre-wrap", fontSize: 12 }}
            >
              {liveThinking}
            </Typography.Text>
          )}
          {liveDelta && <LazyMarkdown content={liveDelta} />}
        </div>
      )}
    </>
  );
}
