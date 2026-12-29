import { lazy, Suspense, useMemo, useState } from "react";
import { Spin } from "antd";
import { ArrowUpRight } from "lucide-react";
import { ChatRouteContext, useChatNavigate } from "../ChatRouteContext";
import { useTranslation } from "react-i18next";
import { hasExpertThread } from "../../../api/modules/organizationMessages";
import { useChatToolDock } from "../ChatToolDockContext";
import type { ExpertTarget } from "../hooks/useChatDockPanel";
import { describePersonalStep } from "./personalStepHelpers";
import styles from "./ExpertTaskPanel.module.less";

const ChatPage = lazy(() => import("../index"));

export default function ExpertTaskPanel({ target }: { target: ExpertTarget }) {
  const { t } = useTranslation();
  const navigate = useChatNavigate();
  const [missing, setMissing] = useState(false);
  const { agentId, sessionId, name } = target;
  const host = useMemo(
    () => ({
      basePath: "/chat",
      recipient: { id: agentId, name },
      // Keep this tab pinned to the delegated thread and leave the main route alone.
      onThreadChange: () => {},
      onBoundThreadMissing: () => setMissing(true),
    }),
    [agentId, name],
  );
  const task = useChatToolDock()?.expertTasks?.find(
    (item) => item.link_id === target.linkId && !item.revoked,
  );
  const step = task?.execution_steps?.find(
    (s) =>
      s.node === target.node &&
      s.agent === agentId &&
      hasExpertThread(s) &&
      s.session_id === target.sessionId,
  );
  if (missing || !agentId || !task || !step)
    return (
      <p className={styles.notice}>
        {t("chat.publishTask.execution.expertUnavailable")}
      </p>
    );
  return (
    <section className={styles.panel} aria-label={target.name}>
      <header>
        <div className={styles.headerText}>
          <strong>{task.title}</strong>
          <div>
            #{task.link_id} · {step.expert_name} ·{" "}
            {t("remote.status." + step.status, step.status)}
          </div>
        </div>
        <button
          type="button"
          className={styles.openStandaloneBtn}
          onClick={() =>
            navigate(
              `/chat/${encodeURIComponent(agentId)}/${encodeURIComponent(
                sessionId,
              )}`,
            )
          }
        >
          <span>{t("handoffPane.openStandalone", "独立页打开")}</span>
          <ArrowUpRight size={13} aria-hidden />
        </button>
      </header>
      <details className={styles.summary}>
        <summary>
          {t("chat.publishTask.execution.expertAssignment")} ·{" "}
          {describePersonalStep(step, task.strategy, t)}
        </summary>
        <b>{t("chat.publishTask.execution.expertAssignment")}</b>
        <p>{step.assignment || describePersonalStep(step, task.strategy, t)}</p>
        {step.feedback && (
          <>
            <b>{t("chat.publishTask.execution.expertFeedback")}</b>
            <p>{step.feedback}</p>
          </>
        )}
        {task.result_excerpt && (
          <>
            <b>{t("chat.publishTask.resultLabel")}</b>
            <p>{task.result_excerpt}</p>
          </>
        )}
      </details>
      <div className={styles.chat}>
        <ChatRouteContext.Provider value={host}>
          <Suspense fallback={<Spin />}>
            <ChatPage routeParams={{ agentId, threadId: sessionId }} />
          </Suspense>
        </ChatRouteContext.Provider>
      </div>
    </section>
  );
}
