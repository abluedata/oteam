import { useState, type ReactNode } from "react";
import { Dropdown, type MenuProps } from "antd";
import {
  ChevronRight,
  ListTree,
  MoreHorizontal,
  Plus,
  Search,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { OctopAgent } from "../../../context/AgentContext";
import type { BotGroup, WorkspaceBot } from "../../../api/modules/octopBot";
import { SessionPanoramaButton } from "../../Sessions/SessionPanoramaButton";
import type { Session } from "../hooks/useSessions";
import { isAgentChatReady } from "../../../utils/agentError";
import { isTeamAgent } from "../../../utils/teamAgent";
import { matchesNavQuery } from "../utils/navSessionSearch";
import type { AssistantActivity } from "./ConversationDirectoryAssistant";
import { isSingleConversation } from "../utils/singleConversation";
import {
  DirectoryIdentity,
  SingleConversationRow,
  assistantId,
} from "./ConversationDirectoryAssistant";
import { SharedAgentAvatar } from "./SharedAgentAvatar";
import ChatFreeGroupList from "./ChatFreeGroupList";
import styles from "./ConversationWorkspace.module.less";

type Filter = "all" | "direct" | "group";

interface DirectoryProps {
  agents: OctopAgent[];
  availableAgents: OctopAgent[];
  pinnedExpertIds?: readonly string[];
  personalAssistantId?: string;
  assistantActivity?: AssistantActivity;
  activeAgentId?: string | null;
  onOpenExpert?: (agentId: string) => void;
  sessionsFor: (agentId: string) => Session[];
  groups: BotGroup[];
  bots: WorkspaceBot[];
  pinnedGroupIds: string[];
  activeGroupId: string | null;
  query: string;
  onQuery: (value: string) => void;
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onNewDirect: (agentId: string) => void;
  onNewGroup?: () => void;
  onSelectGroup?: (id: string) => void;
  onEditGroup?: (group: BotGroup) => void;
  onDeleteGroup?: (group: BotGroup) => Promise<void>;
  onBrowseExperts: () => void;
  renderSession: (agent: OctopAgent, session: Session) => ReactNode;
}

/** Keep one row per direct expert and group their conversations under it. */
export default function ConversationDirectory({
  agents,
  availableAgents,
  pinnedExpertIds = [],
  personalAssistantId,
  assistantActivity,
  activeAgentId,
  onOpenExpert,
  sessionsFor,
  groups,
  bots,
  pinnedGroupIds,
  activeGroupId,
  query,
  onQuery,
  loading,
  onNewDirect,
  onNewGroup,
  onSelectGroup,
  onEditGroup,
  onDeleteGroup,
  onBrowseExperts,
  renderSession,
  hasMore,
  loadingMore,
  onLoadMore,
}: DirectoryProps) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<Filter>("all");
  const [openHistories, setOpenHistories] = useState<Set<string>>(
    () => new Set(),
  );
  const searching = Boolean(query.trim());
  const filters = {
    all: t("chat.workspace.all", "全部"),
    direct: t("chat.workspace.direct", "单聊"),
    group: t("chat.navScopeGroups", "群聊"),
  };
  const title = t("chat.workspace.title", "消息");
  const search = t("chat.workspace.search", "搜索消息");
  const create = t("chat.workspace.new", "新建消息");
  const browse = t("chat.workspace.browseExperts", "按专家浏览");
  const mainId = assistantId(
    personalAssistantId,
    bots,
    availableAgents,
    agents,
  );
  const mainAgent =
    availableAgents.find((agent) => agent.agent_id === mainId) ??
    agents.find((agent) => agent.agent_id === mainId);
  const showAssistant =
    mainAgent && filter !== "group" && matchesNavQuery(mainAgent.name, query);
  const soloAgents = availableAgents.filter(
    (agent) =>
      agent.agent_id !== mainId &&
      !isTeamAgent(agent) &&
      isAgentChatReady(agent.state, agent),
  );
  const multiAgents = soloAgents.filter(
    (agent) => !isSingleConversation(agent, mainId),
  );
  const newItems: MenuProps["items"] = [];
  if (multiAgents.length)
    newItems.push({
      key: "direct",
      label: t("chat.workspace.newDirect", "新建单聊"),
      children: multiAgents.map((agent) => ({
        key: "direct-" + agent.agent_id,
        label: agent.name,
        onClick: () => {
          if (filter === "group") setFilter("direct");
          onNewDirect(agent.agent_id);
        },
      })),
    });
  if (onNewGroup)
    newItems.push({
      key: "group",
      label: t("chat.navCreateGroup", "新建群聊"),
      onClick: () => {
        if (filter === "direct") setFilter("group");
        onNewGroup();
      },
    });
  const readyExpertIds = new Set(soloAgents.map((agent) => agent.agent_id));
  const directAgents = new Map(
    [...agents, ...soloAgents]
      .filter((agent) => agent.agent_id !== mainId && !isTeamAgent(agent))
      .map((agent) => [agent.agent_id, agent]),
  );
  const fixedContactIds = [...new Set(pinnedExpertIds)];
  const fixedRanks = new Map(fixedContactIds.map((id, rank) => [id, rank]));
  const matches = (agent: OctopAgent, session: Session) =>
    matchesNavQuery(session.name, query) || matchesNavQuery(agent.name, query);

  const expertRows =
    filter === "group"
      ? []
      : [...directAgents.values()].flatMap((agent) => {
          const id = agent.agent_id;
          const single = isSingleConversation(agent, mainId);
          const history = single
            ? []
            : sessionsFor(id).filter((session) => matches(agent, session));
          const canOpen =
            readyExpertIds.has(id) ||
            (single && !isAgentChatReady(agent.state, agent));
          if (
            !history.length &&
            !(canOpen && matchesNavQuery(agent.name, query))
          ) {
            return [];
          }
          return [
            {
              agent,
              canOpen,
              single,
              history: [...history].sort(
                (a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)),
              ),
              fixedRank: canOpen ? fixedRanks.get(id) : undefined,
            },
          ];
        });
  const fixedExperts = expertRows
    .filter((row) => row.fixedRank !== undefined)
    .sort((a, b) => (a.fixedRank ?? 0) - (b.fixedRank ?? 0));
  const otherExperts = expertRows
    .filter((row) => row.fixedRank === undefined)
    .sort(
      (a, b) =>
        a.agent.name.localeCompare(b.agent.name) ||
        a.agent.agent_id.localeCompare(b.agent.agent_id),
    );

  const threadRows =
    filter === "direct"
      ? []
      : agents
          .filter((agent) => agent.agent_id !== mainId && isTeamAgent(agent))
          .flatMap((agent) =>
            sessionsFor(agent.agent_id)
              .filter((session) => matches(agent, session))
              .map((session) => ({ agent, session })),
          )
          .sort((a, b) =>
            (b.session.updatedAt ?? "").localeCompare(
              a.session.updatedAt ?? "",
            ),
          );

  const botsById = new Map(bots.map((b) => [b.agent_id, b]));
  const groupRows =
    filter === "direct" || !onSelectGroup || !onEditGroup || !onDeleteGroup
      ? []
      : groups.filter(
          (group) =>
            group.group_kind !== "task" &&
            (matchesNavQuery(group.name, query) ||
              group.member_ids.some((id) =>
                matchesNavQuery(botsById.get(id)?.name ?? id, query),
              )),
        );
  const pinnedGroups = new Set(pinnedGroupIds);

  const renderExpertSection = (
    label: string,
    rows: typeof expertRows,
    first?: ReactNode,
  ) =>
    (first || rows.length > 0) && (
      <section aria-label={label}>
        <h3>{label}</h3>
        {first}
        {rows.map(({ agent, canOpen, history, single }) => {
          const id = agent.agent_id;
          if (single)
            return (
              <SingleConversationRow
                key={id}
                agent={agent}
                bot={botsById.get(id)}
                active={activeAgentId === id}
                activity={assistantActivity}
                onOpen={onOpenExpert}
              />
            );
          const expanded = searching || openHistories.has(id);
          const historyLabel = t(
            expanded
              ? "chat.workspace.hideExpertHistory"
              : "chat.workspace.showExpertHistory",
            {
              name: agent.name,
              defaultValue: expanded
                ? "收起 {{name}} 的对话历史"
                : "展开 {{name}} 的对话历史",
            },
          );
          return (
            <div key={id}>
              <div className={styles.fixedExpertRow}>
                <button
                  type="button"
                  className={styles.fixedExpertOpen}
                  aria-current={id === activeAgentId ? "true" : undefined}
                  disabled={!canOpen || !onOpenExpert}
                  onClick={() => onOpenExpert?.(id)}
                >
                  <span className={styles.directoryAvatar} aria-hidden="true">
                    <SharedAgentAvatar
                      bot={botsById.get(id)}
                      iconName={agent.icon_name}
                      iconUrl={agent.icon_url}
                      color={agent.color}
                      size={32}
                      iconSize={19}
                    />
                  </span>
                  <DirectoryIdentity agent={agent} bot={botsById.get(id)} />
                </button>
                {!searching && history.length > 0 && (
                  <button
                    type="button"
                    className={styles.fixedExpertHistoryButton}
                    aria-label={historyLabel}
                    title={historyLabel}
                    aria-expanded={expanded}
                    onClick={() =>
                      setOpenHistories((previous) => {
                        const next = new Set(previous);
                        if (next.has(id)) next.delete(id);
                        else next.add(id);
                        return next;
                      })
                    }
                  >
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                )}
              </div>
              {expanded && history.length > 0 && (
                <div className={styles.fixedExpertHistory}>
                  {history.map((session) => renderSession(agent, session))}
                </div>
              )}
            </div>
          );
        })}
      </section>
    );

  return (
    <section
      className={styles.directory}
      aria-label={t("chat.workspace.directory", "消息目录")}
    >
      <header className={styles.heading}>
        <h2>{title}</h2>
        <SessionPanoramaButton />
        {newItems.length > 0 && (
          <Dropdown
            menu={{ items: newItems }}
            trigger={["click"]}
            placement="bottomLeft"
          >
            <button
              type="button"
              aria-label={create}
              title={create}
              aria-haspopup="menu"
            >
              <Plus size={17} />
            </button>
          </Dropdown>
        )}
        <Dropdown
          menu={{
            items: [
              {
                key: "browse",
                label: browse,
                icon: <ListTree size={14} />,
                onClick: onBrowseExperts,
              },
            ],
          }}
          trigger={["click"]}
        >
          <button
            type="button"
            aria-label={t("common.more", "更多")}
            title={browse}
            aria-haspopup="menu"
          >
            <MoreHorizontal size={16} />
          </button>
        </Dropdown>
      </header>
      <label className={styles.search}>
        <Search size={14} />
        <input
          type="search"
          aria-label={search}
          placeholder={search}
          value={query}
          onChange={(e) => onQuery(e.target.value)}
        />
      </label>
      <div
        className={styles.filters}
        role="group"
        aria-label={t("chat.workspace.filter", "消息类型")}
      >
        {(Object.keys(filters) as Filter[]).map((kind) => (
          <button
            type="button"
            key={kind}
            aria-pressed={kind === filter}
            onClick={() => setFilter(kind)}
          >
            {filters[kind]}
          </button>
        ))}
      </div>
      <div className={styles.list}>
        {renderExpertSection(
          t("chat.workspace.fixedExperts", "固定对话"),
          fixedExperts,
          showAssistant && (
            <SingleConversationRow
              personal
              agent={mainAgent}
              bot={botsById.get(mainAgent.agent_id)}
              active={mainAgent.agent_id === activeAgentId}
              activity={assistantActivity}
              onOpen={onOpenExpert}
            />
          ),
        )}
        {renderExpertSection(t("nav.experts", "专家"), otherExperts)}
        {[true, false].map((pinned) => {
          const threads = threadRows.filter(
            (r) => Boolean(r.session.pinned) === pinned,
          );
          const groupSubset = groupRows.filter(
            (group) => pinnedGroups.has(group.group_id) === pinned,
          );
          if (!threads.length && !groupSubset.length) return null;
          return (
            <section key={String(pinned)}>
              <h3>
                {pinned
                  ? t("chat.workspace.pinned", "已置顶")
                  : t("chat.workspace.recent", "最近消息")}
              </h3>
              {threads.map(({ agent, session }) =>
                renderSession(agent, session),
              )}
              {groupSubset.length > 0 &&
                onSelectGroup &&
                onEditGroup &&
                onDeleteGroup && (
                  <ChatFreeGroupList
                    rowsOnly
                    groups={groupSubset}
                    bots={bots}
                    activeGroupId={activeGroupId}
                    searchQuery=""
                    onSelectGroup={onSelectGroup}
                    onEditGroup={onEditGroup}
                    onDeleteGroup={onDeleteGroup}
                    onCreateGroup={onNewGroup}
                  />
                )}
            </section>
          );
        })}
        {hasMore && (filter !== "group" || agents.some(isTeamAgent)) && (
          <button
            type="button"
            className={styles.more}
            onClick={onLoadMore}
            disabled={loadingMore}
          >
            {loadingMore
              ? t("common.loading", "加载中…")
              : t("chat.workspace.loadMore", "加载更多消息")}
          </button>
        )}
        {!showAssistant &&
          !threadRows.length &&
          !groupRows.length &&
          !expertRows.length && (
            <p className={styles.empty} role="status">
              {loading
                ? t("common.loading", "加载中…")
                : query.trim()
                ? t("chat.noSearchResults", "没有匹配的消息")
                : t("chat.workspace.empty", "暂无消息")}
            </p>
          )}
      </div>
    </section>
  );
}
