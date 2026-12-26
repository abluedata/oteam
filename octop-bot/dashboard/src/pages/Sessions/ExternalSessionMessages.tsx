import { memo, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Collapse, Space, Spin, Typography } from "antd";
import { Check, ChevronRight, Wrench } from "lucide-react";
import type {
  LocalSessionActivity,
  LocalSessionMessage,
  LocalSessionProvider,
} from "../../api/modules/localSessions";
import LazyMarkdown from "../../components/Markdown/LazyMarkdown";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { formatMessageTime } from "../../utils/formatMessageTime";
import {
  SESSION_SCROLL_EVENT,
  type SessionScrollDetail,
} from "./SessionMoreActionsPopover";
import { SessionExecutionTimeline } from "./SessionExecutionTimeline";
import { SessionImagePreviews } from "./SessionImageAttachments";
import {
  TurnIdentityRow,
  formatContextTokens,
  formatDurationCompact,
  formatProcessSummary,
} from "./SessionTurnIdentityRow";
import { groupSessionMessages } from "./sessionActivities";
import { useSessionFileLinks } from "./useSessionFileLinks";
import { stripThinkTags } from "../Chat/utils/messageContent";

interface Props {
  sessionKey?: string | null;
  provider: LocalSessionProvider;
  liveProvider?: LocalSessionProvider;
  providerLabel?: string;
  workspaceId?: string;
  workspacePath?: string;
  terminalMode?: boolean;
  sessionModel?: string;
  sessionEffort?: string;
  activeModel?: string;
  activeEffort?: string;
  messages: LocalSessionMessage[];
  turnActive: boolean;
  liveDelta: string;
  liveThinking: string;
  liveTool: string;
  liveActivities?: LocalSessionActivity[];
}

const INITIAL_VISIBLE_MESSAGES = 40;
const LOAD_MORE_STEP = 40;

export const ExternalSessionMessages = memo(function ExternalSessionMessages({
  sessionKey,
  provider,
  liveProvider,
  providerLabel,
  workspaceId,
  workspacePath,
  terminalMode = false,
  sessionModel,
  sessionEffort,
  activeModel,
  activeEffort,
  messages,
  turnActive,
  liveDelta,
  liveThinking,
  liveTool,
  liveActivities = [],
}: Props) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_MESSAGES);
  const firstId = messages[0]?.message_id ?? "";
  useEffect(() => {
    setVisibleCount(INITIAL_VISIBLE_MESSAGES);
  }, [firstId]);

  useEffect(() => {
    if (!sessionKey) return;
    const onScrollToMsg = (ev: Event) => {
      const detail = (ev as CustomEvent<SessionScrollDetail>).detail;
      if (!detail || detail.sessionKey !== sessionKey) return;
      const targetIdx = messages.findIndex(
        (m) => m.message_id === detail.messageId,
      );
      if (targetIdx >= 0 && messages.length - targetIdx > visibleCount) {
        setVisibleCount(messages.length - targetIdx + 4);
      }
      window.requestAnimationFrame(() => {
        const attr = `${sessionKey}:${detail.messageId}`.replace(/"/g, '\\"');
        const el = document.querySelector<HTMLElement>(
          `[data-session-msg-id="${attr}"]`,
        );
        el?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    };
    window.addEventListener(SESSION_SCROLL_EVENT, onScrollToMsg);
    return () =>
      window.removeEventListener(SESSION_SCROLL_EVENT, onScrollToMsg);
  }, [messages, sessionKey, visibleCount]);

  const { renderLink, preview } = useSessionFileLinks(
    sessionKey,
    workspacePath,
  );

  const hiddenCount = Math.max(0, messages.length - visibleCount);
  const displayedMessages = groupSessionMessages(
    hiddenCount > 0 ? messages.slice(hiddenCount) : messages,
  );
  const cleanedLiveDelta = liveDelta ? stripThinkTags(liveDelta) : "";

  return (
    <>
      {preview}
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
        const displayContent = isUser
          ? msg.content
          : stripThinkTags(msg.content);
        const hasProcessDetails = Boolean(
          msg.activities?.length ||
            msg.thinking ||
            msg.tool_summary ||
            (msg.step_count ?? 0) > 0 ||
            (msg.command_count ?? 0) > 0 ||
            (msg.tool_count ?? 0) > 0,
        );
        if (!isUser && !displayContent && !hasProcessDetails) {
          return null;
        }
        const timeText = msg.created_at
          ? formatMessageTime(msg.created_at * 1000, timeZone)
          : "";
        const durationText = formatDurationCompact(msg.duration_ms);
        const tokensText = formatContextTokens(msg.context_tokens);
        const contextPct =
          msg.context_tokens && msg.context_window && msg.context_window > 0
            ? `${((msg.context_tokens / msg.context_window) * 100).toFixed(1)}%`
            : "";
        const processLabel = formatProcessSummary(msg, t);
        return (
          <div
            key={msg.message_id}
            data-session-msg-id={
              sessionKey ? `${sessionKey}:${msg.message_id}` : msg.message_id
            }
            style={{
              position: "relative",
              display: "flex",
              flexDirection: "column",
              alignItems: isUser && !terminalMode ? "flex-end" : "flex-start",
              gap: 4,
              ...(terminalMode ? { fontFamily: "var(--fn-font-mono)" } : {}),
            }}
          >
            {msg.messageIds.slice(1).map((id) => (
              <span
                key={id}
                style={{ position: "absolute", top: 0 }}
                data-session-msg-id={sessionKey ? `${sessionKey}:${id}` : id}
              />
            ))}
            {msg.role === "assistant" && (
              <TurnIdentityRow
                provider={msg.provider || provider}
                providerLabel={
                  !msg.provider || msg.provider === provider
                    ? providerLabel
                    : undefined
                }
                model={
                  msg.model ||
                  (!msg.provider || msg.provider === provider
                    ? sessionModel
                    : undefined)
                }
                effort={
                  msg.effort ||
                  (!msg.provider || msg.provider === provider
                    ? sessionEffort
                    : undefined)
                }
                timeText={timeText}
              />
            )}
            <div
              style={{
                maxWidth: isUser && !terminalMode ? "76%" : "100%",
                padding: isUser && !terminalMode ? "9px 14px" : "2px 0 4px",
                borderRadius: isUser && !terminalMode ? 12 : 0,
                background:
                  isUser && !terminalMode
                    ? "var(--fn-bg-subtle)"
                    : "transparent",
                color: "var(--fn-text-primary)",
                fontSize: terminalMode ? 12.5 : 13.5,
                lineHeight: terminalMode ? 1.55 : 1.65,
                overflowWrap: "anywhere",
              }}
            >
              {msg.images?.length ? (
                <SessionImagePreviews images={msg.images} />
              ) : null}
              {isUser && terminalMode && (
                <span
                  style={{
                    color: "var(--fn-color-brand, #4f46e5)",
                    fontWeight: 600,
                    marginRight: 6,
                  }}
                >
                  $
                </span>
              )}
              {!isUser && msg.activities?.length ? (
                <SessionExecutionTimeline
                  activities={msg.activities}
                  markdownProps={{
                    renderCustomLink: renderLink,
                    workspaceId,
                    workspacePath,
                    sessionKey: sessionKey || undefined,
                  }}
                />
              ) : (
                <>
                  {processLabel ? (
                    <Collapse
                      ghost
                      size="small"
                      style={{ marginBottom: 4 }}
                      expandIcon={({ isActive }) => (
                        <ChevronRight
                          size={13}
                          style={{
                            transform: isActive ? "rotate(90deg)" : undefined,
                            transition: "transform 0.15s ease",
                            color: "var(--fn-text-tertiary)",
                          }}
                        />
                      )}
                      items={[
                        {
                          key: "process",
                          label: (
                            <span
                              style={{
                                fontSize: 12.5,
                                color: "var(--fn-text-tertiary)",
                              }}
                            >
                              {processLabel}
                            </span>
                          ),
                          children: (
                            <div
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                gap: 6,
                              }}
                            >
                              {msg.tool_summary && (
                                <div
                                  style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 5,
                                    fontSize: 12,
                                    color: "var(--fn-text-tertiary)",
                                  }}
                                >
                                  <Wrench size={12} />
                                  <span>{msg.tool_summary}</span>
                                </div>
                              )}
                              {msg.thinking && (
                                <Typography.Text
                                  type="secondary"
                                  style={{
                                    whiteSpace: "pre-wrap",
                                    fontSize: 12,
                                  }}
                                >
                                  {msg.thinking}
                                </Typography.Text>
                              )}
                            </div>
                          ),
                        },
                      ]}
                    />
                  ) : (
                    msg.tool_summary && (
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
                    )
                  )}
                  <LazyMarkdown
                    content={displayContent}
                    renderCustomLink={renderLink}
                    workspaceId={workspaceId}
                    workspacePath={workspacePath}
                    sessionKey={sessionKey || undefined}
                  />
                </>
              )}
            </div>
            {msg.role === "assistant" &&
              (durationText || contextPct || tokensText) && (
                <div
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    fontSize: 11.5,
                    color: "var(--fn-text-tertiary)",
                    opacity: 0.88,
                  }}
                >
                  <div
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {durationText && (
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 3,
                        }}
                      >
                        <Check size={12} />
                        <span>{durationText}</span>
                      </span>
                    )}
                    {(contextPct || tokensText) && (
                      <>
                        {durationText && <span>·</span>}
                        <span style={{ color: "#b45309" }}>
                          {[contextPct, tokensText].filter(Boolean).join(" · ")}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              )}
          </div>
        );
      })}

      {(turnActive ||
        cleanedLiveDelta ||
        liveThinking ||
        liveActivities.length > 0) && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <TurnIdentityRow
            provider={liveProvider || provider}
            providerLabel={
              !liveProvider || liveProvider === provider
                ? providerLabel
                : undefined
            }
            model={
              activeModel ||
              (!liveProvider || liveProvider === provider
                ? sessionModel
                : undefined)
            }
            effort={
              activeEffort ||
              (!liveProvider || liveProvider === provider
                ? sessionEffort
                : undefined)
            }
          />
          {turnActive && (
            <Space size={6}>
              <Spin size="small" />
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {liveTool || t("workspaceSessions.generating", "正在输出…")}
              </Typography.Text>
            </Space>
          )}
          {liveActivities.length > 0 ? (
            <SessionExecutionTimeline
              activities={liveActivities}
              markdownProps={{
                renderCustomLink: renderLink,
                workspaceId,
                workspacePath,
                sessionKey: sessionKey || undefined,
              }}
            />
          ) : (
            <>
              {liveThinking && (
                <Typography.Text
                  type="secondary"
                  style={{ whiteSpace: "pre-wrap", fontSize: 12 }}
                >
                  {liveThinking}
                </Typography.Text>
              )}
              {cleanedLiveDelta && (
                <LazyMarkdown
                  content={cleanedLiveDelta}
                  renderCustomLink={renderLink}
                  workspaceId={workspaceId}
                  workspacePath={workspacePath}
                  sessionKey={sessionKey || undefined}
                />
              )}
            </>
          )}
        </div>
      )}
    </>
  );
});
