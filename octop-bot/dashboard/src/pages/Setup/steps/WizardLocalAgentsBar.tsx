import { useEffect, useState } from "react";
import { Alert, Button, Space, Tag, Typography } from "antd";
import { Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { request } from "../../../api/request";
import type {
  ExecutionEnginePayload,
  ExternalAgentStatus,
} from "../../../api/modules/executionEngine";
import { message } from "../../../utils/antdMessage";
import { wizardSession } from "../wizardClient";

interface Props {
  onActivated: () => void;
}

export function WizardLocalAgentsBar({ onActivated }: Props) {
  const { t } = useTranslation();
  const [agents, setAgents] = useState<ExternalAgentStatus[]>([]);
  const [activating, setActivating] = useState<string | null>(null);

  useEffect(() => {
    const jwt = wizardSession.loadSetupJwt();
    if (!jwt) return;
    let cancelled = false;
    request<ExecutionEnginePayload>("/execution-engine", {
      headers: { Authorization: `Bearer ${jwt}` },
    })
      .then((res) => {
        if (cancelled) return;
        const healthy = (res.external_agents ?? []).filter(
          (a) => a.status === "ready" || a.status === "installed",
        );
        setAgents(healthy);
      })
      .catch(() => {
        /* ignore during wizard if unavailable */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (agents.length === 0) return null;

  const handleActivate = async (agent: ExternalAgentStatus) => {
    const jwt = wizardSession.loadSetupJwt();
    if (!jwt) return;
    setActivating(agent.runner);
    try {
      await request<ExecutionEnginePayload>("/execution-engine", {
        method: "PUT",
        headers: { Authorization: `Bearer ${jwt}` },
        body: JSON.stringify({
          kind: "external_agent",
          runner: agent.runner,
          verify_account: false,
        }),
      });
      message.success(
        t("wizard.localAgentActivated", {
          name: agent.label,
          defaultValue: `已启用本机智能体 ${agent.label}`,
        }),
      );
      onActivated();
    } catch (err) {
      message.error(
        err instanceof Error
          ? err.message
          : t(
              "wizard.localAgentActivateFailed",
              "启用失败，请稍后在模型页重试",
            ),
      );
    } finally {
      setActivating(null);
    }
  };

  return (
    <div style={{ padding: "12px 24px 0" }}>
      <Alert
        type="info"
        showIcon
        icon={<Sparkles size={16} />}
        message={
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 10,
            }}
          >
            <div>
              <Typography.Text strong style={{ fontSize: 13 }}>
                {t(
                  "wizard.localAgentsFoundTitle",
                  "检测到本机已安装的智能体，无需填写密钥即可直接使用",
                )}
              </Typography.Text>
            </div>
            <Space wrap size={8}>
              {agents.map((agent) => (
                <Button
                  key={agent.runner}
                  size="small"
                  type="primary"
                  loading={activating === agent.runner}
                  disabled={Boolean(activating && activating !== agent.runner)}
                  onClick={() => void handleActivate(agent)}
                >
                  {t("wizard.useLocalAgentBtn", {
                    name: agent.label,
                    defaultValue: `使用 ${agent.label} 并继续`,
                  })}
                  {agent.status === "ready" && (
                    <Tag
                      color="success"
                      style={{ marginInlineStart: 6, marginInlineEnd: 0 }}
                    >
                      {t("models.externalAgents.statusReady", "已就绪")}
                    </Tag>
                  )}
                </Button>
              ))}
            </Space>
          </div>
        }
      />
    </div>
  );
}
