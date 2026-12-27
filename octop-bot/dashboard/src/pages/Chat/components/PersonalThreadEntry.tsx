import { useEffect, useState } from "react";
import { Button, Result, Spin } from "antd";
import { useTranslation } from "react-i18next";
import { octopThreadsApi } from "../../../api/modules/octopThreads";
import { preparePersonalChat } from "../hooks/chatStore";
import { useChatNavigate } from "../ChatRouteContext";

/** Resolve the stable thread before mounting a composer or consuming a pending send. */
export default function PersonalThreadEntry({
  agentId,
  agentName,
}: {
  agentId: string | null | undefined;
  agentName?: string;
}) {
  const navigate = useChatNavigate();
  const { t } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (!agentId) return;
    let active = true;
    let resolved = false;
    const bind = preparePersonalChat(agentId);
    void octopThreadsApi
      .personal(agentId)
      .then(({ thread_id }) => {
        if (!active) return;
        bind(thread_id);
        if (!thread_id) return setFailed(true);
        resolved = true;
        navigate(
          `/chat/${encodeURIComponent(agentId)}/${encodeURIComponent(
            thread_id,
          )}`,
          { replace: true },
        );
      })
      .catch(() => {
        bind();
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (!resolved) bind();
    };
  }, [agentId, attempt, navigate]);

  return failed ? (
    <Result
      status="warning"
      title={t("chat.workspace.assistantOpenFailed", "无法打开对话")}
      extra={
        <Button onClick={() => setAttempt((n) => n + 1)}>
          {t("common.retry", "重试")}
        </Button>
      }
    />
  ) : (
    <div
      role="status"
      style={{
        margin: "auto",
        textAlign: "center",
        maxWidth: "90%",
        overflowWrap: "anywhere",
      }}
    >
      <Spin />
      <div>
        {agentName && <strong>{agentName} </strong>}
        {t("chat.workspace.assistantOpening", "正在打开对话…")}
      </div>
    </div>
  );
}
