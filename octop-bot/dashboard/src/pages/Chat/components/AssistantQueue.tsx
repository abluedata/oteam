import { useState } from "react";
import { Archive, ArchiveRestore, Users } from "lucide-react";
import { useTranslation } from "react-i18next";
import { normalizeSearch, matchesTask } from "../utils/assistantSearch";
import { useAgent } from "../../../context/AgentContext";
import type { useTaskQueue } from "../hooks/useTaskQueue";
import {
  needsAnswer,
  primaryExpertOfTask,
  taskParticipants,
  terminal,
  TEAM_SUMMARY,
} from "../utils/miraTaskHelpers";
import ExpertAgentAvatar from "./ExpertAgentAvatar";
import styles from "./MiraChromeControls.module.less";

type Queue = ReturnType<typeof useTaskQueue>;

export function QueueCount({ queue }: { queue: Queue }) {
  const { t } = useTranslation();
  const { waiting, pending, running, queued, current } = queue;
  const counts = [
    waiting &&
      t("mira.queueWaiting", {
        count: waiting,
        defaultValue: `待回答 ${waiting}`,
      }),
    pending &&
      t("mira.queuePending", {
        count: pending,
        defaultValue: `待确认 ${pending}`,
      }),
    running &&
      t("mira.runningCount", {
        count: running,
        defaultValue: `运行中 ${running}`,
      }),
    queued &&
      t("mira.queueQueued", {
        count: queued,
        defaultValue: `排队中 ${queued}`,
      }),
  ].filter(Boolean);
  return (
    <span>
      {counts.length
        ? counts.join(" · ")
        : t("mira.tasksCount", {
            count: current.length,
            defaultValue: `任务 ${current.length}`,
          })}
    </span>
  );
}

export function AssistantQueue({
  queue,
  selected,
  onSelect,
  onDetail,
  close,
}: {
  queue: Queue;
  selected?: string;
  onSelect?: ((id: string, expert: string) => void) | null;
  onDetail: (id: string) => void;
  close: () => void;
}) {
  const { t } = useTranslation();
  const { agents } = useAgent();
  const [showArchive, setShowArchive] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [query, setQuery] = useState("");
  const q = normalizeSearch(query);
  const source = showArchive ? queue.history : queue.current;
  const groups = source.filter(({ rounds, latest }) =>
    !q
      ? showArchive || !collapsed || !terminal(latest)
      : rounds.some((item) => matchesTask(item, q)),
  );
  if (!queue.current.length && !queue.history.length)
    return (
      <div className={styles.queueEmpty}>
        {t("mira.taskQueueEmpty", "暂无任务")}
      </div>
    );
  const search = t("mira.queueSearch", "搜索事项、专家或结果");
  return (
    <div className={styles.queue}>
      <input
        type="search"
        value={query}
        placeholder={search}
        aria-label={search}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className={styles.queueFilters}>
        <button
          type="button"
          aria-pressed={!showArchive}
          onClick={() => setShowArchive(false)}
        >
          {t("mira.queueCurrent", "当前队列")} {queue.current.length}
        </button>
        <button
          type="button"
          aria-pressed={showArchive}
          onClick={() => setShowArchive(true)}
        >
          {t("mira.queueArchived", "归档记录")} {queue.history.length}
        </button>
        {!showArchive &&
          !q &&
          queue.current.some((g) => terminal(g.latest)) && (
            <button type="button" onClick={() => setCollapsed((v) => !v)}>
              {collapsed
                ? t("mira.queueShowHistory", "显示历史")
                : t("mira.queueHistory", "收起历史")}
            </button>
          )}
      </div>
      {queue.failed && (
        <span role="alert" className={styles.queueEmpty}>
          {t("mira.archiveFailed", "归档状态未能更新，请刷新后重试。")}
        </span>
      )}
      <div className={styles.popoverList}>
        {!groups.length && (
          <span className={styles.queueEmpty}>
            {q
              ? t("mira.queueEmptyMatch", "没有匹配的事项")
              : t("mira.taskQueueEmpty", "暂无任务")}
          </span>
        )}
        {groups.map(({ root, latest: item, rounds }) => {
          const { agentId, name: assigned } = primaryExpertOfTask(item);
          const team = agentId === TEAM_SUMMARY;
          const name =
            assigned ||
            (team && !terminal(item)
              ? t("mira.teamPlanning", "团队分工中")
              : t("mira.teamSummary", "团队汇总"));
          const person = agents.find((a) => a.agent_id === agentId);
          const count = taskParticipants(item).length;
          const archiveLabel =
            (showArchive
              ? t("mira.queueRestore", "恢复")
              : t("mira.queueArchive", "归档")) +
            " " +
            root.title;
          const status = needsAnswer(item)
            ? t("chat.workspace.waitingAnswer", "待回答")
            : item.question_expired
            ? t("privateHandoff.questionExpired", "提问已过期")
            : t("remote.status." + item.status, item.status);
          const detail = needsAnswer(item)
            ? item.question_text
            : item.result_excerpt;
          return (
            <div className={styles.queueRow} key={root.group_id}>
              <button
                type="button"
                className={styles.popoverItem}
                data-testid="queue-task"
                data-selected={
                  rounds.some((r) => r.group_id === selected) || undefined
                }
                data-waiting={needsAnswer(item) || undefined}
                onClick={() => {
                  if (agentId !== undefined && onSelect)
                    onSelect(item.group_id, agentId);
                  else onDetail(item.group_id);
                  close();
                }}
              >
                {team ? (
                  <Users size={24} />
                ) : (
                  <ExpertAgentAvatar
                    size={26}
                    iconSize={16}
                    color={person?.color}
                    iconName={person?.icon_name}
                    iconUrl={person?.icon_url}
                  />
                )}
                <span className={styles.popoverItemBody}>
                  <strong title={root.title}>{root.title}</strong>
                  <small title={name}>
                    {status} ·{" "}
                    {count > 1 &&
                      t("mira.queueParticipants", {
                        count,
                        defaultValue: `${count} 人`,
                      }) + " · "}
                    {name}
                    {rounds.length > 1 &&
                      " · " +
                        t("mira.queueRounds", {
                          count: rounds.length,
                          defaultValue: `${rounds.length} 轮`,
                        })}
                  </small>
                  {detail && (
                    <small title={detail}>{detail.slice(0, 90)}</small>
                  )}
                </span>
              </button>
              {queue.canArchive(item) && (
                <button
                  type="button"
                  aria-label={archiveLabel}
                  title={archiveLabel}
                  className={styles.iconBtn}
                  disabled={queue.pendingArchive}
                  onClick={() => void queue.archive?.(item, !showArchive)}
                >
                  {showArchive ? (
                    <ArchiveRestore size={15} />
                  ) : (
                    <Archive size={15} />
                  )}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
