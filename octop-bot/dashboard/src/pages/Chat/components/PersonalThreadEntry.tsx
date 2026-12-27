import { useEffect, useState } from "react";
import { Button, Result, Spin } from "antd";
import { useTranslation } from "react-i18next";
import { octopThreadsApi } from "../../../api/modules/octopThreads";
import { useChatNavigate } from "../ChatRouteContext";

/** Resolve the stable thread before mounting a composer or consuming a pending send. */
export default function PersonalThreadEntry({ agentId }: { agentId: string }) {
  const navigate = useChatNavigate();
  const { t } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setFailed(false);
    void octopThreadsApi
      .personal(agentId)
      .then(({ thread_id }) => {
        if (!active) return;
        if (!thread_id) return setFailed(true);
        navigate(
          `/chat/${encodeURIComponent(agentId)}/${encodeURIComponent(
            thread_id,
          )}`,
          { replace: true },
        );
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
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
    <Spin style={{ margin: "auto" }} />
  );
}
