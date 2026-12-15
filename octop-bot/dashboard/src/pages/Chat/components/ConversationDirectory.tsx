import { useState, type ReactNode } from "react";
import { Dropdown, type MenuProps } from "antd";
import {
  ChevronRight,
  ListTree,
  MoreHorizontal,
  Pin,
  Plus,
  Search,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { OctopAgent } from "../../../context/AgentContext";
import type { BotGroup, WorkspaceBot } from "../../../api/modules/octopBot";
import type { Session } from "../hooks/useSessions";
import { isAgentChatReady } from "../../../utils/agentError";
import { isTeamAgent } from "../../../utils/teamAgent";
import { matchesNavQuery } from "../utils/navSessionSearch";
import ChatFreeGroupList from "./ChatFreeGroupList";
import styles from "./ConversationWorkspace.module.less";

type Filter = "all" | "direct" | "group";

interface DirectoryProps {
  agents: OctopAgent[];
  availableAgents: OctopAgent[];
  pinnedExpertIds?: readonly string[];
  personalAssistantId?: string;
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

/** Conversations are listed by thread, independently of team tasks and of which expert is open. */
export default function ConversationDirectory({
  agents,
  availableAgents,
  pinnedExpertIds = [],
  personalAssistantId,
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
  const soloAgents = availableAgents.filter(
    (agent) => !isTeamAgent(agent) && isAgentChatReady(agent.state, agent),
  );
  const newItems: MenuProps["items"] = [
    {
      key: "direct",
      label: t("chat.workspace.newDirect", "新建单聊"),
      disabled: !soloAgents.length,
      children: soloAgents.map((agent) => ({
        key: "direct-" + agent.agent_id,
        label: agent.name,
        onClick: () => {
          if (filter === "group") setFilter("direct");
          onNewDirect(agent.agent_id);
        },
      })),
    },
    ...(onNewGroup
      ? [
          {
            key: "group",
            label: t("chat.navCreateGroup", "新建群聊"),
            onClick: () => {
              if (filter === "direct") setFilter("group");
              onNewGroup();
            },
          },
        ]
      : []),
  ];
  const mainId =
    personalAssistantId ?? bots.find((bot) => bot.is_main)?.agent_id ?? "main";
  const agentsById = new Map(agents.map((agent) => [agent.agent_id, agent]));
  const readyExpertIds = new Set(soloAgents.map((agent) => agent.agent_id));
  const fixedContactIds = onOpenExpert
    ? [...new Set([mainId, ...pinnedExpertIds])]
    : [];
  const fixedExperts = fixedContactIds
    .filter((id) => id === mainId || readyExpertIds.has(id))
    .map((id) => agentsById.get(id))
    .filter((agent): agent is OctopAgent => Boolean(agent));
  const fixedIds = new Set(fixedExperts.map((agent) => agent.agent_id));
  const threadRows = agents
    .filter(
      (agent) =>
        (searching || !fixedIds.has(agent.agent_id)) &&
        (filter === "all" || isTeamAgent(agent) === (filter === "group")),
    )
    .flatMap((agent) =>
      sessionsFor(agent.agent_id)
        .filter(
          (session) =>
            matchesNavQuery(session.name, query) ||
            matchesNavQuery(agent.name, query),
        )
        .map((session) => ({ agent, session })),
    )
    .sort((a, b) => {
      const aMain = a.agent.agent_id === mainId ? 1 : 0;
      const bMain = b.agent.agent_id === mainId ? 1 : 0;
      if (aMain !== bMain) return bMain - aMain;
      return (b.session.updatedAt ?? "").localeCompare(
        a.session.updatedAt ?? "",
      );
    });

  const botNames = new Map(bots.map((b) => [b.agent_id, b.name]));
  const groupRows =
    filter === "direct" || !onSelectGroup || !onEditGroup || !onDeleteGroup
      ? []
      : groups.filter(
          (group) =>
            group.group_kind !== "task" &&
            (matchesNavQuery(group.name, query) ||
              group.member_ids.some((id) =>
                matchesNavQuery(botNames.get(id) ?? id, query),
              )),
        );
  const pinnedGroups = new Set(pinnedGroupIds);
  return (
    <section
      className={styles.directory}
      aria-label={t("chat.workspace.directory", "消息目录")}
    >
      <header className={styles.heading}>
        <h2>{title}</h2>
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
        {!searching && filter !== "group" && fixedExperts.length > 0 && (
          <section aria-label={t("chat.workspace.fixedExperts", "固定对话")}>
            <h3>{t("chat.workspace.fixedExperts", "固定对话")}</h3>
            {fixedExperts.map((agent) => {
              const id = agent.agent_id;
              const isMain = id === mainId;
              const history = sessionsFor(id);
              const expanded = openHistories.has(id);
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
                      onClick={() => onOpenExpert?.(id)}
                    >
                      <Pin size={13} aria-hidden="true" />
                      <span>{agent.name}</span>
                      {isMain && (
                        <small>
                          {t("chat.workspace.personalAssistant", "个人助手")}
                        </small>
                      )}
                    </button>
                    {history.length > 0 && (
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
        )}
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
        {!threadRows.length &&
          !groupRows.length &&
          (searching || filter === "group" || !fixedExperts.length) && (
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
