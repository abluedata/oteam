import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dropdown } from "antd";
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ChevronsDown,
  FolderClosed,
  ListChecks,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Package,
  RefreshCw,
  Sparkles,
  X,
} from "lucide-react";
import {
  hasExpertThread,
  type LinkedTaskMessage,
} from "../../../api/modules/organizationMessages";
import type { ChatAttachment } from "../hooks/useChat";
import { HandoffMaterial } from "./HandoffMaterial";
import { HandoffComposer, type HandoffComposerProps } from "./HandoffComposer";
import { useAgent } from "../../../context/AgentContext";
import { ProfileAvatar } from "../../Admin/Users/ProfileAvatar";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import { useServerTimezone } from "../../../hooks/useServerTimezone";
import { formatMessageTime } from "../../../utils/formatMessageTime";
import { useChatNavigate } from "../ChatRouteContext";
import type { WorkspaceBot } from "../../../api/modules/octopBot/botWorkspace";
import {
  assignedSteps,
  type TaskConversation,
} from "../utils/taskConversations";
import { SharedAgentAvatar } from "./SharedAgentAvatar";
import type { OpenDetail } from "./ExpertConversationCard";
import { RoundAnswer } from "./RoundAnswer";
import {
  isTeamTask,
  taskParticipants,
  TEAM_SUMMARY,
} from "../utils/miraTaskHelpers";
import styles from "./HandoffConversation.module.less";

interface Props {
  expertOrigin?: boolean;
  reply?: HandoffComposerProps["reply"];
  expert: string;
  report?: string;
  previous?: { item: LinkedTaskMessage; onLatest: () => void };
  onSelectParticipant?: (expert: string) => void;
  bots?: WorkspaceBot[];
  conversation: TaskConversation;
  expanded: boolean;
  onClose: () => void;
  onExpand: () => void;
  openDetail: OpenDetail;
  refreshLinks: () => Promise<void>;
  rememberLinkedTask: (item: LinkedTaskMessage) => void;
  onDelegateFollowUp?: (
    text: string,
    files?: ChatAttachment[],
  ) => void | boolean | Promise<boolean>;
}

export function HandoffConversation(props: Props) {
  const { expert, conversation, expanded, onClose, onExpand, openDetail } =
    props;
  const { root } = conversation;
  const { previous } = props;
  const latest = previous?.item ?? conversation.latest;
  const rounds = previous
    ? conversation.rounds.slice(0, conversation.rounds.indexOf(latest) + 1)
    : conversation.rounds;
  const { t } = useTranslation();
  const navigate = useChatNavigate();
  const user = useCurrentUser();
  const me = user?.display_name || user?.username || t("handoffPane.me");
  const zone = useServerTimezone();
  const { agents } = useAgent();
  const coordinator = props.expertOrigin
    ? props.bots?.find((bot) => bot.agent_id === latest.agent_id)?.name ||
      agents.find((a) => a.agent_id === latest.agent_id)?.name ||
      t("handoffPane.sourceExpert", "发起专家")
    : t("handoffPane.chief", "小o");
  const actor = agents.find((a) => a.agent_id === expert);
  const profile = props.bots?.find((bot) => bot.agent_id === expert);
  const step = assignedSteps(latest).find((s) => s.agent === expert);
  const members = taskParticipants(latest);
  const summary = t("mira.teamSummary", "团队汇总");
  const name =
    expert === TEAM_SUMMARY
      ? summary
      : step?.expert_name ||
        actor?.name ||
        latest.selected_experts?.[0] ||
        expert;
  const title = root.title || root.request_text;
  const scroller = useRef<HTMLDivElement>(null);
  const previousId = previous?.item.group_id;
  const pinned = useRef(true);
  useLayoutEffect(() => {
    pinned.current = true;
  }, [previousId]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const follow = () => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
    };
    follow();
    if (typeof ResizeObserver === "undefined" || !el.firstElementChild) return;
    const observer = new ResizeObserver(follow);
    observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, [latest.group_id, latest.requirements_version, latest.status]);
  const expand = t(expanded ? "handoffPane.restore" : "handoffPane.expand");
  const detail = () => openDetail(latest.group_id, step?.node);
  const session = step && hasExpertThread(step) ? step.session_id : undefined;
  const [contextOpen, setContextOpen] = useState(false);
  const [originOpen, setOriginOpen] = useState(false);
  const [olderCollapsed, setOlderCollapsed] = useState(true);
  const [scrolledUp, setScrolledUp] = useState(false);
  const [deliverablesOpen, setDeliverablesOpen] = useState(false);
  const [dismissedDeliverableKey, setDismissedDeliverableKey] = useState("");

  const originText = (root.request_text || root.title || "").trim();
  const originTime = formatMessageTime(root.created_at * 1000, zone);
  const userInitial = (me || "你").trim().slice(0, 1).toUpperCase();
  const semanticTitle =
    title?.trim() || step?.assignment?.trim().split("\n")[0]?.slice(0, 48);

  const mounts = latest.workspace_mounts ?? [];
  const delivery = props.report || latest.result_excerpt;
  const deliverableKey = `${latest.group_id}:${latest.generation}:${latest.requirements_version}`;
  const hasDeliverables =
    mounts.length > 0 ||
    Boolean(latest.workspace_name) ||
    Boolean(delivery?.trim());
  const showDeliverables =
    hasDeliverables && dismissedDeliverableKey !== deliverableKey;
  const deliverableSummary = mounts.length
    ? t("mira.deliverablesMounts", {
        count: mounts.length,
        defaultValue: `工作区 ${mounts.length} 项`,
      })
    : t("mira.deliverablesReport", "交付摘要 1");

  const hiddenRoundCount =
    olderCollapsed && rounds.length > 2 ? rounds.length - 2 : 0;
  const displayedRounds =
    hiddenRoundCount > 0 ? rounds.slice(hiddenRoundCount) : rounds;

  return (
    <>
      <header className={styles.header}>
        <div className={styles.heading}>
          <strong title={semanticTitle}>{semanticTitle}</strong>
          <div>
            <span>
              {props.expertOrigin && latest.agent_id === expert
                ? t("handoffPane.selfHandled", "自行处理")
                : coordinator}
            </span>
            <ChevronRight size={12} />
            <span>{name}</span>
          </div>
        </div>
        <button
          type="button"
          data-sparkle="true"
          data-active={contextOpen ? "true" : undefined}
          title={t("mira.aiContext", "任务上下文与分工摘要")}
          aria-label={t("mira.aiContext", "任务上下文与分工摘要")}
          aria-expanded={contextOpen}
          onClick={() => setContextOpen((v) => !v)}
        >
          <Sparkles size={16} />
        </button>
        <Dropdown
          trigger={["click"]}
          menu={{
            items: [
              ...(session
                ? [
                    {
                      key: "full",
                      label: t("handoffPane.openExpert"),
                      onClick: () =>
                        navigate(
                          "/chat/" +
                            encodeURIComponent(expert) +
                            "/" +
                            encodeURIComponent(session),
                        ),
                    },
                  ]
                : []),
              {
                key: "progress",
                icon: <ListChecks size={14} />,
                label: t("chat.workspace.handoffProgress"),
                onClick: detail,
              },
              {
                key: "refresh",
                icon: <RefreshCw size={14} />,
                label: t("chat.publishTask.refresh", "刷新状态"),
                onClick: () => void props.refreshLinks(),
              },
            ],
          }}
        >
          <button type="button" aria-label={t("handoffPane.more")}>
            <MoreHorizontal size={16} />
          </button>
        </Dropdown>
        <button
          type="button"
          aria-label={expand}
          title={expand}
          onClick={onExpand}
        >
          {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </button>
        <button
          type="button"
          aria-label={t("handoffPane.close")}
          onClick={onClose}
        >
          <X size={17} />
        </button>
      </header>

      {members.length > 0 &&
        isTeamTask(latest, members) &&
        props.onSelectParticipant && (
          <nav
            className={styles.recipients}
            aria-label={t("mira.chooseRecipient", "选择追问对象")}
          >
            {[{ agentId: TEAM_SUMMARY, name: summary }, ...members].map(
              (member) => (
                <button
                  type="button"
                  key={member.agentId}
                  aria-pressed={member.agentId === expert}
                  onClick={() => props.onSelectParticipant?.(member.agentId)}
                >
                  {member.name}
                </button>
              ),
            )}
          </nav>
        )}
      {originText && (
        <button
          type="button"
          className={styles.originBar}
          onClick={() => {
            setOriginOpen((v) => !v);
            document
              .querySelector(`[data-task-origin="${root.group_id}"]`)
              ?.scrollIntoView({ behavior: "smooth", block: "center" });
          }}
        >
          <span className={styles.originBadge} aria-hidden>
            {userInitial || "Q"}
          </span>
          <span
            className={styles.originText}
            data-expanded={originOpen ? "true" : undefined}
          >
            {t("mira.originYou", "你")}
            {originTime ? ` · ${originTime}` : ""}: {originText}
          </span>
          <ChevronRight size={14} aria-hidden />
        </button>
      )}

      {contextOpen && (
        <div className={styles.sparkleContextCard}>
          <b>{t("chat.publishTask.execution.expertAssignment", "专家分工")}</b>
          <p>{step?.assignment || semanticTitle}</p>
          {(mounts.length > 0 || latest.workspace_name) && (
            <p>
              <b>{t("dispatchProposal.workspaces", "挂载工作区")}：</b>
              {mounts.length
                ? mounts
                    .map(
                      (m) =>
                        `${m.name} (${
                          m.mode === "read"
                            ? t("dispatchProposal.modeRead", "只读")
                            : t("dispatchProposal.modeWrite", "可写")
                        })`,
                    )
                    .join("、")
                : latest.workspace_name}
            </p>
          )}
        </div>
      )}
      <div className={styles.historyWrap}>
        <div
          className={styles.history}
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            const atBottom =
              el.scrollHeight - el.scrollTop - el.clientHeight < 64;
            pinned.current = atBottom;
            setScrolledUp(!atBottom);
          }}
        >
          <div>
            {rounds.length > 2 && (
              <div className={styles.olderDivider}>
                <button
                  type="button"
                  onClick={() => setOlderCollapsed((v) => !v)}
                >
                  <span>
                    {olderCollapsed
                      ? t("mira.olderRounds", {
                          count: hiddenRoundCount,
                          defaultValue: `更早的 ${hiddenRoundCount} 条`,
                        })
                      : t("mira.collapseOlder", "收起较早记录")}
                  </span>
                  {olderCollapsed ? (
                    <ChevronDown size={13} />
                  ) : (
                    <ChevronUp size={13} />
                  )}
                </button>
              </div>
            )}
            {displayedRounds.map((item) => {
              const current = assignedSteps(item).find(
                (s) => s.agent === expert,
              );
              const userAvatar = (
                <ProfileAvatar
                  url={user?.avatar_url}
                  icon={user?.avatar_icon}
                  kind="user"
                  className={styles.userAvatar}
                />
              );
              const expertAvatar = (
                <SharedAgentAvatar
                  bot={profile}
                  iconName={actor?.icon_name}
                  iconUrl={actor?.icon_url}
                  color={actor?.color}
                  size={32}
                  iconSize={22}
                  motion={item.status === "running" ? "working" : "idle"}
                />
              );
              const assignment = current?.assignment?.trim();
              const request = item.request_text?.trim() || item.title;
              const updates = item.guidance_history?.length
                ? item.guidance_history
                : item.guidance
                ? [item.guidance]
                : [];
              return (
                <section key={item.group_id}>
                  <article className={styles.message + " " + styles.own}>
                    {userAvatar}
                    <div className={styles.content}>
                      <div className={styles.meta}>
                        {me}{" "}
                        <time>
                          {formatMessageTime(item.created_at * 1000, zone)}
                        </time>
                      </div>
                      <div className={styles.userBubble}>
                        <HandoffMaterial
                          key={
                            item.run_id +
                            ":" +
                            item.generation +
                            ":" +
                            item.requirements_version
                          }
                          item={item}
                        />
                        {request}
                      </div>
                    </div>
                  </article>
                  {updates.map((line, index) => {
                    const question = item.question_history?.[index];
                    return (
                      <div key={index}>
                        {question && (
                          <article className={styles.message}>
                            {expertAvatar}
                            <div className={styles.content}>
                              <div className={styles.meta}>
                                {current?.expert_name || name}{" "}
                                <time>
                                  {formatMessageTime(
                                    item.created_at * 1000,
                                    zone,
                                  )}
                                </time>
                              </div>
                              <div className={styles.reply}>{question}</div>
                            </div>
                          </article>
                        )}
                        <article className={styles.message + " " + styles.own}>
                          {userAvatar}
                          <div className={styles.content}>
                            <div className={styles.meta}>
                              {me}{" "}
                              <time>
                                {formatMessageTime(
                                  item.created_at * 1000,
                                  zone,
                                )}
                              </time>
                            </div>
                            <div className={styles.userBubble}>{line}</div>
                          </div>
                        </article>
                      </div>
                    );
                  })}
                  <article className={styles.message}>
                    {expertAvatar}
                    <div className={styles.content}>
                      <div className={styles.meta}>
                        {current?.expert_name || name}{" "}
                        <time>
                          {formatMessageTime(item.created_at * 1000, zone)}
                        </time>
                      </div>
                      <div className={styles.reply}>
                        {assignment && assignment !== request && (
                          <blockquote>{assignment}</blockquote>
                        )}
                        <RoundAnswer
                          key={JSON.stringify([
                            current?.session_id,
                            item.run_id,
                            item.requirements_version,
                          ])}
                          item={item}
                          step={current}
                          openDetail={openDetail}
                        />
                      </div>
                    </div>
                  </article>
                </section>
              );
            })}
          </div>
        </div>
        {scrolledUp && (
          <button
            type="button"
            className={styles.scrollBottomBtn}
            title={t("chat.scrollToBottom", "回到底部")}
            aria-label={t("chat.scrollToBottom", "回到底部")}
            onClick={() => {
              pinned.current = true;
              setScrolledUp(false);
              if (scroller.current) {
                scroller.current.scrollTo({
                  top: scroller.current.scrollHeight,
                  behavior: "smooth",
                });
              }
            }}
          >
            <ChevronsDown size={16} strokeWidth={2} aria-hidden />
          </button>
        )}
      </div>
      {showDeliverables && (
        <div className={styles.deliverablesBar}>
          <div className={styles.deliverablesHead}>
            <button
              type="button"
              className={styles.deliverablesToggle}
              onClick={() => setDeliverablesOpen((v) => !v)}
            >
              <Package size={14} aria-hidden />
              <strong>{t("mira.deliverables", "产物")}</strong>
              <span>
                {t("mira.deliverablesRound", {
                  round: rounds.length,
                  summary: deliverableSummary,
                  defaultValue: `第 ${rounds.length} 轮 · ${deliverableSummary}`,
                })}
              </span>
              {deliverablesOpen ? (
                <ChevronDown size={14} aria-hidden />
              ) : (
                <ChevronUp size={14} aria-hidden />
              )}
            </button>
            <button
              type="button"
              style={{
                border: 0,
                background: "transparent",
                cursor: "pointer",
                color: "var(--fn-text-tertiary)",
                padding: 2,
              }}
              aria-label={t("common.close", "关闭")}
              onClick={() => setDismissedDeliverableKey(deliverableKey)}
            >
              <X size={13} />
            </button>
          </div>
          {deliverablesOpen && (
            <div className={styles.deliverablesList}>
              {mounts.map((m) => (
                <div
                  key={m.workspace_id}
                  style={{ display: "flex", alignItems: "center", gap: 6 }}
                >
                  <FolderClosed size={13} />
                  <strong>{m.name}</strong>
                  <span>
                    (
                    {m.mode === "read"
                      ? t("handoffPane.readMount")
                      : t("handoffPane.writeMount", { count: m.merged_count })}
                    )
                  </span>
                </div>
              ))}
              {delivery && (
                <div className={styles.deliveryText}>{delivery}</div>
              )}
              {latest.workspace_conflicts?.length ? (
                <div>
                  {t("handoffPane.conflicts")} ·{" "}
                  {latest.workspace_conflicts.join(" · ")}
                </div>
              ) : null}
              <button
                type="button"
                className={styles.detail}
                onClick={() => openDetail(latest.group_id, undefined, true)}
              >
                {t("handoffPane.fullDelivery", "查看完整交付")}
              </button>
            </div>
          )}
        </div>
      )}
      {previous && (
        <div className={styles.olderDivider}>
          <button type="button" onClick={previous.onLatest}>
            {t("handoffPane.returnToLatest", {
              round: rounds.length,
              total: conversation.rounds.length,
              defaultValue:
                "正在查看第 {{round}} 轮，回到最新一轮（第 {{total}} 轮）继续",
            })}
          </button>
        </div>
      )}
      {conversation.latest.archived_at ? (
        <div role="status" className={styles.olderDivider}>
          {t("mira.archivedReadOnly", "已归档，请从任务队列恢复后再继续。")}
        </div>
      ) : props.reply && !props.reply.valid && !previous ? (
        <div role="status" className={styles.olderDivider}>
          {t(
            "mira.quoteUnavailable",
            "该回执无法续做，请查看原任务的最新一轮。",
          )}
        </div>
      ) : (
        <HandoffComposer
          {...props}
          coordinator={coordinator}
          hidden={Boolean(previous)}
        />
      )}
    </>
  );
}
