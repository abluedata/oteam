import { useContext, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, CornerDownRight, ListChecks } from "lucide-react";
import {
  hasExpertThread,
  type LinkedTaskMessage,
  type PersonalStep,
} from "../../../api/modules/organizationMessages";
import { useAgent } from "../../../context/AgentContext";
import { SharedAgentAvatar } from "./SharedAgentAvatar";
import { useChatAgentProfile } from "../ChatAgentProfileContext";
import { useChatNavigate } from "../ChatRouteContext";
import { isTeamTask, TEAM_SUMMARY } from "../utils/miraTaskHelpers";
import { assignedSteps, handoffMessageId } from "../utils/taskConversations";
import { PublishedTaskMessagesBar } from "./PublishedTaskMessagesBar";
import {
  explainPersonalStepError,
  stepStatusTone,
} from "./personalStepHelpers";
import type { OpenDetail } from "./ExpertConversationCard";
import chatStyles from "../index.module.less";
import styles from "./ChatHandoffs.module.less";
import { HandoffReceipts, useHandoffSelection } from "./HandoffSelection";

function HandoffLine({
  item,
  step,
  compact = false,
  team,
  onOpenDetail,
}: {
  item: LinkedTaskMessage;
  step?: PersonalStep;
  compact?: boolean;
  team?: string;
  onOpenDetail: OpenDetail;
}) {
  const { t } = useTranslation();
  const navigate = useChatNavigate();
  const candidate =
    !team &&
    item.strategy !== "partition" &&
    item.strategy !== "explicit" &&
    item.selected_expert_ids?.length === 1 &&
    item.selected_experts?.length === 1
      ? item.selected_experts[0]
      : undefined;
  const unassignedTeam = !step && !team && isTeamTask(item);
  const expert = team || step?.expert_name || candidate;
  const actorId =
    step?.agent || (candidate ? item.selected_expert_ids?.[0] : undefined);
  const actor = useAgent().agents.find((agent) => agent.agent_id === actorId);
  const faces = useChatAgentProfile()?.appearanceBots;
  const status =
    item.status === "running"
      ? step?.status ?? item.status
      : item.status === "failed" && step?.status === "completed"
      ? step.status
      : item.status;
  const label =
    status === "accepted"
      ? t("chat.workspace.queuedHandoff", "排队中")
      : status === "running"
      ? t("chat.workspace.inProgress", "正在处理")
      : status === "waiting" && item.question_text
      ? item.question_expired
        ? t("privateHandoff.questionExpired")
        : t("chat.workspace.waitingAnswer", "待回答")
      : status === "completed" && step?.executor_ack === "responded"
      ? t("chat.workspace.replied", "已回复")
      : t("remote.status." + status, status);
  const assignment = step?.assignment?.trim();
  const detail =
    status === "waiting" && !item.question_expired
      ? item.question_text
      : status === "failed" && step?.error
      ? explainPersonalStepError(step.error, t)
      : item.delivery_error === "push_failed"
      ? t("privateHandoff.push_failed", "已写入会话，通知失败")
      : item.delivery_error === "append_failed"
      ? t("privateHandoff.append_failed", "结果回传失败")
      : assignment && assignment !== item.request_text?.trim()
      ? assignment
      : undefined;
  const thread = step && hasExpertThread(step) ? step.session_id : undefined;
  const select = useHandoffSelection();
  const failed = status === "failed" && step?.status === "failed";
  const progress = failed
    ? t("privateHandoff.failedStep", "查看失败步骤")
    : t("chat.workspace.handoffProgress", "查看进度");
  const open = () =>
    (team || unassignedTeam) && select
      ? select(item.group_id, TEAM_SUMMARY)
      : actorId && select
      ? select(item.group_id, actorId)
      : thread && step
      ? navigate(
          "/chat/" +
            encodeURIComponent(step.agent) +
            "/" +
            encodeURIComponent(thread),
        )
      : onOpenDetail(item.group_id, step?.node);
  return (
    <div
      className={styles.line}
      data-task-origin={item.group_id}
      data-compact={compact || undefined}
    >
      <button
        className={styles.open}
        type="button"
        title={item.title}
        onClick={open}
      >
        <CornerDownRight size={14} aria-hidden />
        {expert ? (
          <>
            <span>
              {item.parent_task_id
                ? t("chat.workspace.supplement", "补充给")
                : t("chat.workspace.givenTo", "交给")}
            </span>
            {actor && (
              <SharedAgentAvatar
                bot={faces?.get(actor.agent_id)}
                motion={status === "running" ? "working" : "idle"}
                iconName={actor.icon_name}
                iconUrl={actor.icon_url}
                color={actor.color}
                size={18}
                iconSize={12}
              />
            )}
            <strong>{expert}</strong>
          </>
        ) : (
          <strong>
            {(unassignedTeam &&
              (status === "running"
                ? t("mira.teamPlanning", "团队分工中")
                : t("mira.teamSummary", "团队汇总"))) ||
              (compact && item.title) ||
              t("chat.workspace.handoffTopic", "事项")}
          </strong>
        )}
        {!compact && (
          <span data-tone={stepStatusTone(status)} className={styles.status}>
            {label}
          </span>
        )}
        {!compact && detail && (
          <span className={styles.subject} title={detail}>
            {detail}
          </span>
        )}
        <ChevronRight size={14} aria-hidden />
      </button>
      {!compact && (thread || (failed && actorId && select)) && (
        <button
          className={styles.progress}
          type="button"
          onClick={() => onOpenDetail(item.group_id, step?.node)}
          aria-label={progress}
          title={progress}
        >
          <ListChecks size={16} aria-hidden />
          {failed && <span>{progress}</span>}
        </button>
      )}
    </div>
  );
}

type Props = ComponentProps<typeof PublishedTaskMessagesBar> & {
  chief: boolean;
};

export function ChatHandoffs({ chief, items, ...props }: Props) {
  const receipts = useContext(HandoffReceipts);
  if (!chief) return <PublishedTaskMessagesBar {...props} items={items} />;
  const other = items.filter((item) => !item.personal_chat);
  const personal = items.filter((item) => item.personal_chat && !item.revoked);
  return (
    <>
      {other.length > 0 && (
        <PublishedTaskMessagesBar {...props} items={other} />
      )}
      {personal.length > 0 && (
        <div className={chatStyles.turnInset}>
          <div className={styles.rows} aria-live="polite">
            {personal.map((item) => {
              const steps = assignedSteps(item);
              if (
                receipts?.byMessage.get(handoffMessageId(item))?.group_id ===
                item.group_id
              ) {
                const experts = new Map(
                  steps.map((step) => [step.agent, step.expert_name]),
                );
                return (
                  <HandoffLine
                    key={item.group_id}
                    item={item}
                    compact
                    step={experts.size === 1 ? steps[0] : undefined}
                    team={
                      experts.size > 1
                        ? [...experts.values()].filter(Boolean).join(" · ")
                        : undefined
                    }
                    onOpenDetail={props.onOpenDetail}
                  />
                );
              }
              return (steps.length ? steps : [undefined]).map((step) => (
                <HandoffLine
                  key={item.group_id + ":" + step?.node}
                  item={item}
                  step={step}
                  onOpenDetail={props.onOpenDetail}
                />
              ));
            })}
          </div>
        </div>
      )}
    </>
  );
}
