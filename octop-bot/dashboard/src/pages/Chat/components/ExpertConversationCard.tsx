import { useTranslation } from "react-i18next";
import { Dropdown } from "antd";
import {
  MessagesSquare,
  MoreHorizontal,
  CornerDownRight,
  Check,
  ArrowLeft,
} from "lucide-react";
import { useServerTimezone } from "../../../hooks/useServerTimezone";
import { formatMessageTime } from "../../../utils/formatMessageTime";
import { hasExpertThread } from "../../../api/modules/organizationMessages";
import {
  assignedSteps,
  isExpertSource,
  type TaskConversation,
} from "../utils/taskConversations";
import { useChatNavigate } from "../ChatRouteContext";
import { stepStatusTone } from "./personalStepHelpers";
import styles from "./ConversationTasks.module.less";

export type ExpertContact = {
  name: string;
  assignment?: boolean;
  chiefId?: string;
};
export type ExpertConversation = ExpertContact & {
  id: string;
  threadId: string;
};
export type OpenDetail = (
  group: string,
  step?: string,
  result?: boolean,
  governance?: boolean,
) => void;

export function useInboxLabels(
  groups: TaskConversation[],
  contact: ExpertConversation,
) {
  const { t } = useTranslation();
  const related =
    (!groups.length && !contact.assignment && Boolean(contact.chiefId)) ||
    groups.some(
      ({ root }) =>
        root.agent_id === contact.id || isExpertSource(root, contact.chiefId),
    );
  return {
    heading: related
      ? t("chat.workspace.relatedTasks", "相关任务")
      : t("chat.workspace.fromChief", "小o 移交"),
    search: related
      ? t("chat.workspace.searchRelated", "搜索相关任务")
      : t("chat.workspace.searchHandoffs", "搜索移交任务"),
    empty: related
      ? t("chat.workspace.noMatchingTasks", "没有匹配的任务")
      : t("chat.workspace.noMatchingHandoffs", "没有匹配的移交任务"),
    unavailable:
      contact.chiefId || related
        ? t("chat.workspace.tasksUnavailable", "暂时无法读取任务")
        : t("chat.publishTask.spaceError", "暂时无法读取小o 任务"),
  };
}

export function DirectConversationCard({
  contact,
}: {
  contact: ExpertConversation;
}) {
  const { t } = useTranslation();
  const navigate = useChatNavigate();
  return (
    <button
      type="button"
      className={styles.direct}
      aria-current={!contact.assignment || undefined}
      onClick={() => navigate("/chat/" + encodeURIComponent(contact.id))}
    >
      <span className={styles.icon}>
        <MessagesSquare size={18} aria-hidden />
      </span>
      <span>
        <strong>{t("chat.workspace.directConversation", "单独对话")}</strong>
        <small>{contact.name}</small>
      </span>
      {!contact.assignment && <Check size={15} aria-hidden />}
    </button>
  );
}

export function ExpertConversationCard({
  conversation,
  selected,
  contact,
  onOpenDetail,
}: {
  conversation: TaskConversation;
  selected: boolean;
  contact: ExpertConversation;
  onOpenDetail: OpenDetail;
}) {
  const { t } = useTranslation();
  const navigate = useChatNavigate();
  const { root, latest: item, rounds } = conversation;
  const steps = assignedSteps(item).filter((step) => step.agent === contact.id);
  const threads = steps.filter(hasExpertThread);
  const single = threads.length === 1 ? threads[0] : null;
  const open = (id: string) =>
    navigate(
      "/chat/" + encodeURIComponent(contact.id) + "/" + encodeURIComponent(id),
    );
  const progress = t("chat.publishTask.openDetail", "查看进度");
  const timeZone = useServerTimezone();
  const stamp = formatMessageTime(item.created_at * 1000, timeZone);
  const more = t("chat.workspace.handoffOptions", {
    title: root.title,
    defaultValue: "{{title}} 的更多操作",
  });
  const actions = [
    ...(single
      ? [
          {
            key: "thread",
            label: t("chat.publishTask.execution.openThread", "查看会话"),
            onClick: () => open(single.session_id),
          },
        ]
      : []),
    {
      key: "progress",
      label: progress,
      onClick: () => onOpenDetail(item.group_id),
    },
    ...(item.result_excerpt
      ? [
          {
            key: "result",
            label: t("chat.publishTask.resultLabel", "交付结果"),
            onClick: () => onOpenDetail(item.group_id, undefined, true),
          },
        ]
      : []),
    ...(item.agent_id
      ? [
          {
            key: "origin",
            label: t("chat.publishTask.origin", "回原对话"),
            icon: <ArrowLeft size={13} />,
            onClick: () =>
              navigate(
                "/chat/" +
                  encodeURIComponent(item.agent_id ?? "") +
                  "/" +
                  encodeURIComponent(item.source_id),
              ),
          },
        ]
      : []),
  ];
  const status =
    rounds.length === 1 && steps.length === 1 ? steps[0].status : item.status;
  const preview = [
    item.question_expired ? undefined : item.question_text,
    item.result_excerpt,
    item.guidance,
    steps.length === 1 ? steps[0].feedback : undefined,
    item.request_text,
    steps.length === 1 ? steps[0].assignment : undefined,
  ]
    .map((text) => text?.trim())
    .find(
      (text) =>
        text && text !== root.title.trim() && text !== item.title.trim(),
    );
  const source = isExpertSource(item, contact.chiefId)
    ? t("chat.workspace.expertTask", "专家任务")
    : t("chat.workspace.handoffSource", "小o 替你交过来的");
  return (
    <article
      className={styles.assignment}
      data-selected={selected}
      data-task-origin={item.group_id}
      data-testid={"published-task-card-" + item.group_id}
    >
      <button
        type="button"
        className={styles.taskLink}
        aria-current={selected || undefined}
        onClick={() =>
          single ? open(single.session_id) : onOpenDetail(item.group_id)
        }
      >
        <span className={styles.rowBody}>
          <span className={styles.topLine}>
            <strong title={root.title}>{root.title}</strong>
            <time>{stamp}</time>
          </span>
          <span className={styles.meta}>
            <span data-tone={stepStatusTone(status)}>
              {t("remote.status." + status, status)}
            </span>
            <span className={styles.source} title={source}>
              <CornerDownRight size={12} aria-hidden />
              <span>{source}</span>
            </span>
            <span>#{root.link_id}</span>
          </span>
          {(preview || rounds.length > 1) && (
            <span className={styles.preview}>
              <span>{preview}</span>
              {rounds.length > 1 && (
                <small>
                  {t("chat.workspace.taskRounds", {
                    total: rounds.length,
                    defaultValue: "共 {{total}} 轮",
                  })}
                </small>
              )}
            </span>
          )}
        </span>
      </button>
      {threads.length > 1 &&
        threads.map((step, i) => (
          <button
            type="button"
            className={styles.step}
            key={step.node}
            aria-current={step.session_id === contact.threadId || undefined}
            onClick={() => open(step.session_id)}
          >
            {i + 1} ·{" "}
            {step.assignment ||
              t("chat.publishTask.execution.openThread", "查看会话")}
          </button>
        ))}
      <Dropdown
        trigger={["click"]}
        placement="bottomRight"
        menu={{ items: actions }}
      >
        <button
          type="button"
          className={styles.more}
          aria-label={more}
          title={more}
          aria-haspopup="menu"
        >
          <MoreHorizontal size={15} />
        </button>
      </Dropdown>
    </article>
  );
}
