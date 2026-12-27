import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronRight } from "lucide-react";
import {
  hasExpertThread,
  type LinkedTaskMessage,
  type PersonalStep,
} from "../../../api/modules/organizationMessages";
import { octopThreadsApi } from "../../../api/modules/octopThreads";
import { TaskMarkdown } from "./TaskMarkdown";
import type { OpenDetail } from "./ExpertConversationCard";
import {
  explainPersonalStepError,
  stepStatusTone,
} from "./personalStepHelpers";
import styles from "./HandoffConversation.module.less";

function textContent(blocks: unknown) {
  if (typeof blocks === "string") return blocks;
  if (!Array.isArray(blocks)) return "";
  return blocks
    .filter((b) => b?.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
}

// The assignment thread also contains the internal execution prompt. Only
// display the expert's actual reply, and use the linked original for the user.
export function RoundAnswer({
  item,
  step,
  openDetail,
}: {
  item: LinkedTaskMessage;
  step?: PersonalStep;
  openDetail: OpenDetail;
}) {
  const { t } = useTranslation();
  const thread = step && hasExpertThread(step) ? step.session_id : undefined;
  const agent = step?.agent;
  const excerpt =
    item.strategy === "single" || !step ? item.result_excerpt : undefined;
  const [answer, setAnswer] = useState("");
  const [toolSteps, setToolSteps] = useState<string[]>([]);
  const [processOpen, setProcessOpen] = useState(false);
  const needsFull = !excerpt || excerpt.endsWith("…") || excerpt.length >= 600;
  // A completed executor step can carry a structured question, not a delivery.
  const asking = Boolean(item.question_text || item.question_expired);
  const ready =
    !asking &&
    step?.status === "completed" &&
    step.executor_ack === "responded";
  useEffect(() => {
    if (!ready || !agent || !thread) return;
    let current = true;
    void octopThreadsApi
      .history(agent, thread, { limit: 25 })
      .then((history) => {
        if (!current || history.thread_id !== thread) return;
        const tools = history.messages.flatMap((m) => {
          if (Array.isArray(m.content)) {
            const fromBlocks = m.content
              .filter(
                (b): b is { type?: string; name?: string } =>
                  typeof b === "object" &&
                  b !== null &&
                  ("name" in b || (b as { type?: string }).type === "tool_use"),
              )
              .map((b) => (typeof b.name === "string" ? b.name : ""))
              .filter(Boolean);
            if (fromBlocks.length) return fromBlocks;
          }
          return m.role === "tool" ? ["tool"] : [];
        });
        setToolSteps(tools);
        if (needsFull) {
          const last = [...history.messages]
            .reverse()
            .find(
              (m) =>
                m.role === "assistant" && (!m.agent_id || m.agent_id === agent),
            );
          if (last) setAnswer(textContent(last.content));
        }
      })
      .catch(() => {
        /* Retain the verified excerpt and detail link. */
      });
    return () => {
      current = false;
    };
  }, [ready, agent, thread, needsFull]);
  const result = !asking && ((ready && answer) || excerpt);
  const status =
    item.status === "running" ? step?.status ?? item.status : item.status;
  const failed = step?.error || status === "failed";
  const activity = status === "running" ? step?.workspace_activity : undefined;
  return (
    <>
      {ready && toolSteps.length > 0 && (
        <>
          <button
            type="button"
            className={styles.processPill}
            aria-expanded={processOpen}
            onClick={() => setProcessOpen((v) => !v)}
          >
            <Check
              size={13}
              style={{ color: "var(--fn-color-success, #16a34a)" }}
            />
            <span>
              {t("mira.processDone", {
                count: toolSteps.length,
                defaultValue: `已处理 · 调用 ${toolSteps.length} 次工具`,
              })}
            </span>
            <ChevronRight size={13} />
          </button>
          {processOpen && (
            <div className={styles.processList}>{toolSteps.join(" → ")}</div>
          )}
        </>
      )}
      {result && <TaskMarkdown>{result}</TaskMarkdown>}
      {failed ? (
        <span className={styles.error}>
          {explainPersonalStepError(step?.error, t)}
        </span>
      ) : item.question_expired ? (
        <span className={styles.progress}>
          {t("privateHandoff.questionExpired", "提问已过期")}
        </span>
      ) : item.question_text ? (
        <div>{item.question_text}</div>
      ) : (
        !result && (
          <span className={styles.progress} data-tone={stepStatusTone(status)}>
            {t("remote.status." + status, status)}
            {activity && (
              <>
                {" "}
                ·{" "}
                {t("chat.processSummaryToolsOnly", {
                  tools: activity.count,
                  defaultValue: "已调用 {{tools}} 次工具",
                })}{" "}
                · {t("tools." + activity.last_tool, activity.last_tool)}
              </>
            )}
          </span>
        )
      )}
      {(failed ||
        (needsFull && !answer && (ready || (!step && !!excerpt))) ||
        item.delivery_error) && (
        <button
          type="button"
          className={styles.detail}
          onClick={() => openDetail(item.group_id, step?.node)}
        >
          {t("chat.workspace.handoffProgress")}
        </button>
      )}
    </>
  );
}
