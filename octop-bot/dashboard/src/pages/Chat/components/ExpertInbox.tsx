import { useContext, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  ListChecks,
  RefreshCw,
  Search,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { useServerTimezone } from "../../../hooks/useServerTimezone";
import { formatMessageTime } from "../../../utils/formatMessageTime";
import { matchesNavQuery } from "../utils/navSessionSearch";
import { primaryExpertOfTask } from "../utils/miraTaskHelpers";
import {
  assignedSteps,
  conversationForThread,
  type TaskConversation,
} from "../utils/taskConversations";
import {
  useInboxLabels,
  type ExpertConversation,
  type OpenDetail,
} from "./ExpertConversationCard";
import { SelectedHandoff, useHandoffSelection } from "./HandoffSelection";
import { stepStatusTone } from "./personalStepHelpers";
import shared from "./ChatHandoffs.module.less";
import styles from "./ExpertInbox.module.less";

type Props = {
  groups: TaskConversation[];
  loading: boolean;
  error: boolean;
  onRefresh: () => void;
  onOpenDetail: OpenDetail;
  contact: ExpertConversation;
};

function excerpts(item: LinkedTaskMessage, expert: string) {
  const steps = assignedSteps(item).filter((step) => step.agent === expert);
  return [
    item.question_expired ? undefined : item.question_text,
    item.result_excerpt,
    item.guidance,
    ...steps.flatMap((step) => [step.feedback, step.assignment]),
    item.request_text,
  ];
}

/** A compact index within the expert's direct chat. Selection opens a separate detail pane. */
export function ExpertInbox({
  groups,
  loading,
  error,
  onRefresh,
  onOpenDetail,
  contact,
}: Props) {
  const { t } = useTranslation();
  const select = useHandoffSelection();
  const timezone = useServerTimezone();
  const [open, setOpen] = useState(true);
  const [query, setQuery] = useState("");
  const opened = useContext(SelectedHandoff);
  const selected = contact.assignment
    ? conversationForThread(groups, contact.id, contact.threadId)
    : groups.find((group) => group.root.group_id === opened);
  const visible = query.trim()
    ? groups.filter(({ rounds }) =>
        rounds.some((item) =>
          matchesNavQuery(
            [
              item.title,
              ...excerpts(item, contact.id),
              item.group_id,
              "#" + item.link_id,
            ].join(" "),
            query,
          ),
        ),
      )
    : groups;
  const Toggle = open ? ChevronDown : ChevronRight;
  const toggle = open
    ? t("chat.workspace.hideTaskCards", "收起任务卡片")
    : t("chat.workspace.showTaskCards", "展开任务卡片");
  const { heading, search, empty, unavailable } = useInboxLabels(
    groups,
    contact,
  );
  const refresh = t("chat.publishTask.refresh", "刷新状态");
  const progress = t("chat.workspace.handoffProgress", "查看进度");
  return (
    <section
      className={styles.inbox}
      aria-label={t("chat.workspace.taskCards", "任务卡片")}
      aria-busy={loading}
    >
      <header className={styles.header}>
        <button
          type="button"
          aria-expanded={open}
          aria-label={toggle}
          title={toggle}
          onClick={() => setOpen(!open)}
        >
          <Toggle size={15} aria-hidden />
          <strong>{heading}</strong>
          <span> · {groups.length}</span>
        </button>
        {open && groups.length > 0 && (
          <label className={styles.search}>
            <Search size={13} aria-hidden />
            <input
              type="search"
              aria-label={search}
              placeholder={search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        )}
        {open && !groups.length && !error && (
          <small>
            {loading
              ? t("common.loading", "加载中…")
              : t("chat.workspace.noCards", "暂无任务")}
          </small>
        )}
        <button
          type="button"
          title={refresh}
          aria-label={refresh}
          disabled={loading}
          onClick={onRefresh}
        >
          <RefreshCw size={14} aria-hidden />
        </button>
      </header>
      {open && error && <p role="alert">{unavailable}</p>}
      {open && groups.length > 0 && (
        <div className={styles.list}>
          {!visible.length && <p>{empty}</p>}
          {visible.map((group) => {
            const { root, latest, rounds } = group;
            const recipient =
              latest.source_id === contact.threadId &&
              latest.agent_id === contact.id
                ? primaryExpertOfTask(latest).agentId
                : contact.id;
            const title = root.title.trim() || latest.title;
            const preview = excerpts(latest, contact.id)
              .map((text) => text?.trim())
              .find((text) => text && text !== title);
            const stamp = latest.created_at * 1000;
            const current = selected === group;
            return (
              <article
                key={root.group_id}
                data-selected={current}
                data-task-origin={latest.group_id}
                data-testid={"published-task-card-" + latest.group_id}
              >
                <button
                  type="button"
                  className={styles.open}
                  aria-current={current || undefined}
                  onClick={() =>
                    select && recipient !== undefined
                      ? select(latest.group_id, recipient)
                      : onOpenDetail(latest.group_id)
                  }
                >
                  <span
                    className={shared.status}
                    data-tone={stepStatusTone(latest.status)}
                  >
                    {t("remote.status." + latest.status, latest.status)}
                  </span>
                  <span className={styles.body}>
                    <strong title={title}>{title}</strong>
                    {preview && <span title={preview}>{preview}</span>}
                  </span>
                  {rounds.length > 1 && (
                    <small>
                      {t("chat.workspace.taskRounds", {
                        total: rounds.length,
                        defaultValue: "共 {{total}} 轮",
                      })}
                    </small>
                  )}
                  {stamp > 0 && (
                    <time dateTime={new Date(stamp).toISOString()}>
                      {formatMessageTime(stamp, timezone)}
                    </time>
                  )}
                </button>
                <button
                  type="button"
                  aria-label={progress}
                  title={progress}
                  onClick={() => onOpenDetail(latest.group_id)}
                >
                  <ListChecks size={16} aria-hidden />
                </button>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
