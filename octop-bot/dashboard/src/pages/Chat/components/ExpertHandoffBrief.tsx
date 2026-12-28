import { useTranslation } from "react-i18next";
import { ArrowUpRight } from "lucide-react";
import {
  hasExpertThread,
  type LinkedTaskMessage,
} from "../../../api/modules/organizationMessages";
import { useChatNavigate } from "../ChatRouteContext";
import {
  taskConversations,
  type TaskConversation,
} from "../utils/taskConversations";
import type { OpenDetail } from "./ExpertConversationCard";
import { TaskMarkdown } from "./TaskMarkdown";
import chatStyles from "../index.module.less";
import styles from "./ExpertHandoffBrief.module.less";

interface Props {
  conversation?: TaskConversation;
  expertOrigin?: boolean;
  threadId: string;
  expertId: string;
  onOpenDetail: OpenDetail;
}

function boundRound(
  conversation: TaskConversation | undefined,
  expertId: string,
  threadId: string,
) {
  if (
    !conversation ||
    !expertId ||
    !threadId ||
    conversation.root.revoked ||
    conversation.latest.revoked
  )
    return;
  // The route and the task snapshot may update independently. Match the step,
  // including its expert, before rendering any request, link or earlier result.
  const [chain] = taskConversations(conversation.rounds, expertId);
  if (
    !chain ||
    chain.rounds.length !== conversation.rounds.length ||
    chain.root.group_id !== conversation.root.group_id ||
    chain.latest.group_id !== conversation.latest.group_id
  )
    return;
  const matches = chain.rounds.flatMap((item, index) =>
    (item.execution_steps ?? [])
      .filter(
        (step) =>
          step.agent === expertId &&
          hasExpertThread(step) &&
          step.session_id === threadId,
      )
      .map((step) => ({ item, step, index, chain })),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

function uniqueThread(item: LinkedTaskMessage, expertId: string) {
  const steps = (item.execution_steps ?? [])
    .filter((step) => step.agent === expertId)
    .filter(hasExpertThread);
  return steps.length === 1 ? steps[0].session_id : undefined;
}

export function ExpertHandoffBrief({
  conversation,
  expertOrigin,
  threadId,
  expertId,
  onOpenDetail,
}: Props) {
  const { t } = useTranslation();
  const navigate = useChatNavigate();
  const source = expertOrigin
    ? t("chat.workspace.expertTask", "专家任务")
    : t("chat.workspace.handoffSource", "小o 替你交过来的");
  const match = boundRound(conversation, expertId, threadId);
  if (!match || !match.item.agent_id || !match.item.source_id)
    return (
      <div className={chatStyles.turnInset}>
        <span className={styles.source}>{source}</span>
      </div>
    );
  const { item: current, chain } = match;
  const sourcePath =
    "/chat/" +
    encodeURIComponent(match.item.agent_id) +
    "/" +
    encodeURIComponent(current.source_id);
  const openRound = (round: LinkedTaskMessage) => {
    const id = uniqueThread(round, expertId);
    if (id)
      navigate(
        "/chat/" + encodeURIComponent(expertId) + "/" + encodeURIComponent(id),
      );
    else onOpenDetail(round.group_id);
  };
  return (
    <div className={chatStyles.turnInset}>
      <div className={styles.brief}>
        <div className={styles.links}>
          <button
            type="button"
            className={styles.source}
            onClick={() =>
              navigate(sourcePath, { state: { focusTask: current.group_id } })
            }
          >
            {source} ·{" "}
            {expertOrigin
              ? t("chat.workspace.sourceChat", "返回原对话")
              : t("chat.workspace.handoffChat", "来自与小o 的对话")}{" "}
            <ArrowUpRight size={13} aria-hidden />
          </button>
          {match.index < chain.rounds.length - 1 && (
            <button type="button" onClick={() => openRound(chain.latest)}>
              {t("chat.workspace.latestTaskRound", "转到最新一轮")}
            </button>
          )}
        </div>
        {chain.rounds.slice(0, match.index + 1).map((round, n) => {
          const selected = n === match.index;
          const steps =
            round.execution_steps?.filter((step) => step.agent === expertId) ??
            [];
          const step = selected
            ? match.step
            : steps.length === 1
            ? steps[0]
            : undefined;
          const request = round.request_text?.trim();
          const assignment = step?.assignment?.trim();
          const guidance = round.guidance?.trim();
          const report = selected ? null : round.result_excerpt?.trim();
          const label = t("chat.workspace.taskRound", {
            round: n + 1,
            defaultValue: "第 {{round}} 轮",
          });
          const showDetail =
            !selected &&
            (!report || report.endsWith("…") || report.length >= 600);
          return (
            <div key={round.group_id} className={styles.round}>
              {chain.rounds.length > 1 && (
                <div className={styles.divider}>{label}</div>
              )}
              {request && (
                <div className={chatStyles.userText + " " + styles.request}>
                  {round.request_text}
                </div>
              )}
              {assignment && assignment !== request && (
                <div className={styles.note}>
                  <span>
                    {t(
                      "chat.publishTask.execution.expertAssignment",
                      "专家分工",
                    )}
                  </span>
                  {assignment}
                </div>
              )}
              {guidance && guidance !== request && guidance !== assignment && (
                <div className={styles.note}>
                  <span>
                    {t("dispatchProposal.followUpRequest", "本轮补充")}
                  </span>
                  {guidance}
                </div>
              )}
              {report && (
                <div className={chatStyles.assistantText}>
                  <TaskMarkdown>{report}</TaskMarkdown>
                </div>
              )}
              {showDetail && (
                <button type="button" onClick={() => openRound(round)}>
                  {uniqueThread(round, expertId)
                    ? t("chat.workspace.fullRoundResult", "查看完整结果")
                    : t("chat.publishTask.openDetail", "查看进度")}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
