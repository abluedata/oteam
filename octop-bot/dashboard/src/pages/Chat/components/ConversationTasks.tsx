import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSize } from "ahooks";
import { useTranslation } from "react-i18next";
import { Spin } from "antd";
import {
  ChevronDown,
  ChevronUp,
  Layers3,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
} from "lucide-react";
import {
  organizationMessagesApi,
  type LinkedTaskMessage,
} from "../../../api/modules/organizationMessages";
import {
  DirectConversationCard,
  useInboxLabels,
  ExpertConversationCard,
  type ExpertConversation,
  type OpenDetail,
} from "./ExpertConversationCard";
import {
  taskConversations,
  isExpertSource,
  conversationForThread,
  type TaskConversation,
} from "../utils/taskConversations";
import { matchesNavQuery } from "../utils/navSessionSearch";
import { queueGroups } from "../utils/miraTaskHelpers";
import { onSessionEvent } from "../hooks/chatStore";
import { ExpertHandoffBrief } from "./ExpertHandoffBrief";
import { ExpertInbox } from "./ExpertInbox";
import styles from "./ConversationTasks.module.less";

function active(task: LinkedTaskMessage) {
  return (
    !task.revoked &&
    [
      "accepted",
      "running",
      "waiting",
      "paused",
      "stopping",
      "stop_unconfirmed",
    ].includes(task.status)
  );
}

function inboxGroups(
  items: LinkedTaskMessage[],
  expert: string,
  source?: string,
) {
  const assigned = taskConversations(items, expert);
  if (!source) return assigned;
  const seen = new Set(
    assigned.flatMap((g) => g.rounds.map((r) => r.group_id)),
  );
  const outbound = items.filter(
    (item) =>
      item.personal_chat &&
      item.source_kind === "chat_thread" &&
      item.agent_id === expert &&
      item.source_id === source &&
      !seen.has(item.group_id),
  );
  return assigned.concat(queueGroups(outbound));
}

/** Task executions stay separate from the expert's one direct conversation. */
export function useConversationTasks(
  contact: ExpertConversation | null,
  owner: number | undefined,
  openDetail: OpenDetail,
) {
  const expert = contact?.id;
  const source = contact?.assignment ? undefined : contact?.threadId;
  const [feed, setFeed] = useState<{
    owner: number;
    expert: string;
    items: LinkedTaskMessage[];
  }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const request = useRef<symbol | null>(null);
  const refresh = useCallback(async () => {
    if (!owner || !expert) return;
    const token = Symbol();
    request.current = token;
    setLoading(true);
    try {
      const data = await organizationMessagesApi.personalTasks(true);
      if (token === request.current) {
        setFeed({ owner, expert, items: data.items });
        setError(false);
      }
    } catch {
      if (token === request.current) {
        setFeed(undefined);
        setError(true);
      }
    } finally {
      if (token === request.current) setLoading(false);
    }
  }, [owner, expert]);
  useEffect(() => {
    setFeed(undefined);
    setError(false);
    if (!owner || !expert) return;
    void refresh();
    const onFocus = () => {
      if (!document.hidden) void refresh();
    };
    const off = onSessionEvent((e) => {
      if (e.kind === "sessionsChanged" && e.agentId === expert) onFocus();
    });
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      off();
      request.current = null;
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [owner, expert, refresh]);

  const current = useMemo(() => {
    if (!feed || feed.owner !== owner || feed.expert !== expert) return;
    const groups = inboxGroups(feed.items, expert, source).sort(
      (a, b) =>
        Number(active(b.latest)) - Number(active(a.latest)) ||
        b.latest.link_id - a.latest.link_id,
    );
    const items = groups.flatMap((g) => g.rounds);
    return { groups, items, live: items.some(active) };
  }, [feed, owner, expert, source]);
  const groups = (current?.groups ?? []).filter(
    ({ latest }) => !latest.archived_at,
  );
  const selected = contact?.assignment
    ? conversationForThread(groups, contact.id, contact.threadId)
    : undefined;
  const expertOrigin = isExpertSource(selected?.root, contact?.chiefId);
  const assignmentBrief = contact?.assignment ? (
    <ExpertHandoffBrief
      conversation={selected}
      expertOrigin={expertOrigin}
      expertId={contact.id}
      threadId={contact.threadId}
      onOpenDetail={openDetail}
    />
  ) : undefined;
  const live = current?.live;
  useEffect(() => {
    if (!owner || !expert || loading || !live) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [owner, expert, loading, live, refresh]);
  const lane =
    owner && contact ? (
      <ConversationTasks
        key={JSON.stringify([owner, expert])}
        contact={contact}
        groups={groups}
        selected={selected}
        loading={loading}
        error={error}
        onRefresh={() => void refresh()}
        onOpenDetail={openDetail}
      />
    ) : null;
  const inbox =
    owner && contact && !contact.assignment ? (
      <ExpertInbox
        key={JSON.stringify([owner, expert])}
        contact={contact}
        groups={groups}
        loading={loading}
        error={error}
        onRefresh={() => void refresh()}
        onOpenDetail={openDetail}
      />
    ) : null;

  const remember = (item: LinkedTaskMessage) => {
    if (!expert) return;
    setFeed((prev) => {
      if (!prev || prev.owner !== owner || prev.expert !== expert) return prev;
      const items = [
        item,
        ...prev.items.filter((r) => r.group_id !== item.group_id),
      ];
      return { ...prev, items };
    });
  };
  return {
    items: current?.items ?? [],
    refresh,
    lane,
    expertOrigin,
    assignmentBrief,
    selected,
    inbox,
    chiefId: contact?.chiefId,
    expert,
    remember,
  };
}

function ConversationTasks({
  contact,
  groups,
  selected,
  loading,
  error,
  onRefresh,
  onOpenDetail,
}: {
  contact: ExpertConversation;
  groups: TaskConversation[];
  selected?: TaskConversation;
  loading: boolean;
  error: boolean;
  onRefresh: () => void;
  onOpenDetail: OpenDetail;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLElement>(null);
  const size = useSize(() => ref.current?.parentElement);
  const compact = !!size?.width && size.width < 780;
  const [expanded, setExpanded] = useState<boolean>();
  const open = expanded ?? !compact;
  const [query, setQuery] = useState("");
  const visible = groups.filter(({ rounds }) =>
    rounds.some((item) =>
      matchesNavQuery(
        [
          item.title,
          item.request_text,
          item.question_expired ? "" : item.question_text,
          item.result_excerpt,
          item.guidance,
          item.group_id,
          "#" + item.link_id,
          ...(item.execution_steps ?? [])
            .filter((step) => step.agent === contact.id)
            .flatMap((step) => [step.assignment, step.feedback]),
        ].join(" "),
        query,
      ),
    ),
  );
  const pending = groups.filter((group) => active(group.latest)).length;
  const { heading, search, empty, unavailable } = useInboxLabels(
    groups,
    contact,
  );
  const Toggle = compact
    ? open
      ? ChevronUp
      : ChevronDown
    : open
    ? PanelLeftClose
    : PanelLeftOpen;
  const title = t("chat.workspace.taskCards", "任务卡片");
  const label = open
    ? t("chat.workspace.hideTaskCards", "收起任务卡片")
    : t("chat.workspace.showTaskCards", "展开任务卡片");
  const refresh = t("chat.publishTask.refresh", "刷新状态");
  return (
    <section
      ref={ref}
      className={styles.lane}
      data-card-compact={compact || undefined}
      data-open={open}
      aria-label={title}
    >
      <header className={styles.header}>
        <button
          type="button"
          aria-label={label}
          title={label}
          aria-expanded={open}
          onClick={() => setExpanded(!open)}
        >
          <Toggle size={16} />
          <strong>{compact || !open ? title : contact.name}</strong>
          {(compact || !open) && <span>{groups.length}</span>}
        </button>
        {pending > 0 && (
          <small>
            {t("chat.workspace.activeCards", {
              count: pending,
              defaultValue: "{{count}} 项进行中",
            })}
          </small>
        )}
        {open && (
          <button
            type="button"
            aria-label={refresh}
            title={refresh}
            disabled={loading}
            onClick={onRefresh}
          >
            <RefreshCw size={14} />
          </button>
        )}
      </header>
      {open && (
        <div className={styles.content}>
          <label className={styles.search}>
            <Search size={15} aria-hidden />
            <input
              type="search"
              placeholder={search}
              aria-label={search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <DirectConversationCard contact={contact} />
          <h3 className={styles.handoff}>
            {heading}
            <span>{visible.length}</span>
          </h3>
          {error && <p role="alert">{unavailable}</p>}
          {groups.length && !visible.length ? (
            <p>{empty}</p>
          ) : visible.length ? (
            visible.map((conversation) => (
              <ExpertConversationCard
                key={conversation.root.group_id}
                conversation={conversation}
                selected={conversation === selected}
                contact={contact}
                onOpenDetail={onOpenDetail}
              />
            ))
          ) : (
            !error && (
              <div className={styles.empty}>
                {loading ? (
                  <Spin size="small" />
                ) : (
                  <>
                    <Layers3 size={28} strokeWidth={1.5} />
                    <strong>{t("chat.workspace.noCards", "暂无任务")}</strong>
                    <span>
                      {t(
                        "chat.workspace.expertCardHint",
                        "这位专家自己处理或收到的任务会显示在这里。",
                      )}
                    </span>
                  </>
                )}
              </div>
            )
          )}
        </div>
      )}
    </section>
  );
}
