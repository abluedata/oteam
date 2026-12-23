import { useTranslation } from "react-i18next";
import { Alert, Button, Flex } from "antd";
import type { TurnOutcome } from "../../../api/modules/octopThreads";
import type { TokenUsage } from "../../../api/types";
import type { OctopAgent } from "../../../context/AgentContext";
import { message } from "@/utils/antdMessage";
import { sendTurn } from "../hooks/chatStore";
import { formatRunUsage } from "../utils/chatMessages";
import styles from "../index.module.less";

interface ChatComposerChromeProps {
  sessionUsage: TokenUsage | null;
  outcome?: TurnOutcome | null;
  agent?: Pick<OctopAgent, "agent_id" | "bridge"> | null;
  threadId?: string | null;
  canResume?: boolean;
  refresh?: () => void;
}

export default function ChatComposerChrome({
  sessionUsage,
  outcome,
  agent,
  threadId,
  canResume,
  refresh,
}: ChatComposerChromeProps) {
  const { t } = useTranslation();
  const sessionUsageLabel = formatRunUsage(sessionUsage, {
    input: t("chatUsage.input"),
    output: t("chatUsage.output"),
    total: t("chatUsage.total"),
    cacheHit: t("chatUsage.cacheHit"),
    decisionSaved: t("chatUsage.decisionSaved"),
  });
  const agentId = agent?.bridge ? null : agent?.agent_id;

  const running = outcome?.status === "running";
  const show =
    outcome &&
    outcome.status !== "done" &&
    (!running ||
      ["waiting", "resuming", "unconfirmed"].includes(outcome.phase));
  const resume =
    canResume && !running && outcome?.can_resume && threadId && agentId
      ? () =>
          sendTurn(
            threadId,
            {
              resumeTurnId: outcome.id,
              onRejected: () => message.warning(t("chat.turn.rejected")),
            },
            agentId,
            "",
            undefined,
            refresh,
            null,
            threadId,
          )
      : undefined;
  return (
    <>
      {sessionUsageLabel && (
        <div className={styles.runUsageBar}>
          {t("chatUsage.sessionTotal")}: {sessionUsageLabel}
        </div>
      )}
      {show && (
        <Alert
          showIcon
          type={
            running ? "info" : outcome.status === "failed" ? "error" : "warning"
          }
          message={
            <Flex align="center" justify="space-between" wrap gap={8}>
              <span>
                {running
                  ? t("chat.turn." + outcome.phase, {
                      current:
                        outcome.resume_count +
                        (outcome.phase === "waiting" ? 1 : 0),
                      max: outcome.max_attempts,
                      seconds: Math.ceil(outcome.retry_after || 0),
                    })
                  : t("chat.turn." + outcome.status) +
                    (outcome.provider_status
                      ? " (HTTP " + outcome.provider_status + ")"
                      : outcome.recursion_limit
                      ? " (" + outcome.recursion_limit + ")"
                      : "")}
              </span>
              {resume && (
                <Button size="small" onClick={resume}>
                  {t(
                    outcome.status === "limit_reached"
                      ? "chat.turn.newBudget"
                      : "chat.turn.resume",
                  )}
                </Button>
              )}
            </Flex>
          }
          description={
            outcome.status === "limit_reached" && !outcome.can_resume
              ? t("chat.turn.limitHint")
              : undefined
          }
        />
      )}
    </>
  );
}
