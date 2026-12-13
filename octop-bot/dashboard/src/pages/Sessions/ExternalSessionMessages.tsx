import { useTranslation } from "react-i18next";
import { Collapse, Space, Spin, Tag, Typography } from "antd";
import type { LocalSessionMessage } from "../../api/modules/localSessions";
import LazyMarkdown from "../../components/Markdown/LazyMarkdown";

interface Props {
  messages: LocalSessionMessage[];
  turnActive: boolean;
  liveDelta: string;
  liveThinking: string;
  liveTool: string;
}

export function ExternalSessionMessages({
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
          <div
            style={{
              maxWidth: msg.role === "user" ? "78%" : "100%",
              padding: msg.role === "user" ? "10px 14px" : "6px 2px",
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
