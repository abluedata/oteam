import { useState, type ReactNode } from "react";
import { Dropdown, type MenuProps } from "antd";
import { ListTree, MoreHorizontal, Plus, Search } from "lucide-react";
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
  const mainBotIds = new Set(
    bots.filter((b) => b.is_main).map((b) => b.agent_id),
  );
  mainBotIds.add("main");
  const threadRows = agents
    .filter(
      (agent) =>
        filter === "all" || isTeamAgent(agent) === (filter === "group"),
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
      const aMain = mainBotIds.has(a.agent.agent_id) ? 1 : 0;
      const bMain = mainBotIds.has(b.agent.agent_id) ? 1 : 0;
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
        {!threadRows.length && !groupRows.length && (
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
