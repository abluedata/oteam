import { useTranslation } from "react-i18next";
import { Collapse, Space, Spin, Tag, Typography } from "antd";
import type {
  LocalSessionMessage,
  LocalSessionProvider,
} from "../../api/modules/localSessions";
import LazyMarkdown from "../../components/Markdown/LazyMarkdown";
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
        opacity: 0.78,
      }}
    >
      <ProviderIcon provider={provider} size={13} />
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {formatTurnIdentity(provider, providerLabel, model, effort)}
      </Typography.Text>
    </div>
  );
}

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

  return (
    <>
      {messages.map((msg) => (
        <div
          key={msg.message_id}
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: msg.role === "user" ? "flex-end" : "flex-start",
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
              maxWidth: msg.role === "user" ? "78%" : "100%",
              padding: msg.role === "user" ? "10px 14px" : "2px 2px 6px",
              borderRadius: 12,
              background:
                msg.role === "user"
                  ? "var(--fn-bg-secondary, rgba(127,127,127,0.12))"
                  : "transparent",
              overflowWrap: "anywhere",
            }}
          >
            {msg.thinking && (
              <Collapse
                ghost
                size="small"
                items={[
                  {
                    key: "thinking",
                    label: t("workspaceSessions.thinkingBlock", "思考过程"),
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
              <Tag style={{ marginBottom: 6 }}>{msg.tool_summary}</Tag>
            )}
            <LazyMarkdown content={msg.content} />
          </div>
        </div>
      ))}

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
