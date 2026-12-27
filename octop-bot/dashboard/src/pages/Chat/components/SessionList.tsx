import { useCallback, useMemo, useState, useRef, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { ArrowLeft, Search } from "lucide-react";
import { type Session } from "../hooks/useSessions";
import { saveSessionShared } from "../utils/shareSession";
import type { OctopAgent } from "../../../context/AgentContext";
import { isAgentChatReady } from "../../../utils/agentError";
import { deleteConversation } from "../utils/deleteConversation";
import { ExpertIcon } from "../../Experts/components/iconForName";
import {
  ManagedAvatarMark,
  managedRunnerId,
} from "../../Experts/components/ManagedAvatarMark";
import { useHiddenSharedExperts } from "../hooks/useHiddenSharedExperts";
import HiddenExpertsToggle from "./HiddenExpertsToggle";
import SharedExpertHint, { ExpertOwnerShareFlag } from "./SharedExpertHint";
import RemoteExpertHint from "./RemoteExpertHint";
import TeamChatBadge from "./TeamChatBadge";
import { isTeamAgent } from "../../../utils/teamAgent";
import { useExpertSessionCatalog } from "../hooks/useExpertSessionCatalog";
import { useExpertSort } from "../hooks/useExpertSort";
import { usePinnedExperts } from "../hooks/usePinnedExperts";
import {
  SingleConversationRow,
  useConversationContacts,
} from "./ConversationDirectoryAssistant";
import { useSessionWorkIds } from "../hooks/useSessionWorkIds";
import { octopThreadsApi } from "../../../api/modules/octopThreads";
import { formatThreadTitle } from "../utils/threadTitle";
import {
  expertVisibleInNavSearch,
  matchesNavQuery,
} from "../utils/navSessionSearch";
import { sortExpertsByPin } from "../utils/pinnedExpertsPrefs";
import { matchesChatNavScope } from "../utils/chatNavScope";
import ChatNavScopeTabs, { ChatNavScopeEmpty } from "./ChatNavScopeTabs";
import ChatFreeGroupList from "./ChatFreeGroupList";
import SessionItem from "./SessionItem";
import ConversationDirectory from "./ConversationDirectory";
import { useChatNavDrawers } from "./ChatNavDrawers";
import type { BotGroup, WorkspaceBot } from "../../../api/modules/octopBot";
import ExpertSortMenu from "./ExpertSortMenu";
import AgentUnreadBadge from "./AgentUnreadBadge";
import ExpertNameLabel from "./ExpertNameLabel";
import ExpertNavActions, { ExpertPinMark } from "./ExpertNavActions";
import ChatEditExpertDrawer, {
  canEditExpertFromChat,
} from "./ChatEditExpertDrawer";
import { resolveSessionWorkStatus } from "../utils/sessionWorkStatus";
import styles from "../index.module.less";
import { openAgentUnread } from "../utils/openUnreadSession";

interface AgentCardProps {
  agent: OctopAgent;
  sessions: Session[];
  activeId: string | null;
  searchQuery: string;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onFetchAllSessions: () => void;
  onSelect: (sessionId: string, agentId: string) => void;
  onNewChat: (agentId: string) => void;
  onDelete: (
    id: string,
    compact: boolean,
  ) => void | Promise<boolean | null | void>;
  onRename: (id: string, name: string) => void;
  onPin: (id: string, pinned: boolean) => void;
  onFork: (id: string, agentId?: string | null) => void;
  onShare?: (id: string, agentId?: string | null) => void;
  onContribute: (id: string, contributed: boolean) => void;
  activeForkDisabled?: boolean;
  activeForkDisabledHint?: string;
  onHide?: () => void;
  onUnhide?: () => void;
  pinned?: boolean;
  onTogglePin?: () => void;
  onEdit?: () => void;
  liveWorkingIds: ReadonlySet<string>;
}

function ActiveAgentCard({
  agent,
  sessions,
  activeId,
  searchQuery,
  hasMore,
  loadingMore,
  onLoadMore,
  onFetchAllSessions,
  onSelect,
  onNewChat,
  onDelete,
  onRename,
  onPin,
  onFork,
  onShare,
  onContribute,
  activeForkDisabled,
  activeForkDisabledHint,
  onHide,
  onUnhide,
  pinned = false,
  onTogglePin,
  onEdit,
  liveWorkingIds,
}: AgentCardProps) {
  const { t } = useTranslation();
  const accent = agent.color || "#6366f1";

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter((s) => s.name.toLowerCase().includes(q));
  }, [sessions, searchQuery]);

  const fetchAllRequestedRef = useRef(false);
  useEffect(() => {
    const searching = Boolean(searchQuery.trim());
    if (!searching) {
      fetchAllRequestedRef.current = false;
      return;
    }
    if (fetchAllRequestedRef.current) return;
    fetchAllRequestedRef.current = true;
    onFetchAllSessions();
  }, [searchQuery, onFetchAllSessions]);

  const showExpandMore = hasMore && !searchQuery.trim();
  const sessionsEnabled = isAgentChatReady(agent.state);

  return (
    <div
      className={styles.agentCardActive}
      style={{
        background: `${accent}08`,
        borderColor: `${accent}18`,
      }}
    >
      <div className={styles.agentCardProfile}>
        <SharedExpertHint agent={agent}>
          <ManagedAvatarMark runner={managedRunnerId(agent)}>
            <div
              className={styles.agentCardAvatar}
              style={{
                color: accent,
                background: `${accent}14`,
              }}
            >
              <ExpertIcon
                iconUrl={agent.icon_url}
                iconName={agent.icon_name}
                size={agent.icon_url?.trim() ? 28 : 16}
              />
            </div>
          </ManagedAvatarMark>
        </SharedExpertHint>
        <div className={styles.agentCardInfo}>
          <div className={styles.agentCardNameRow}>
            <div className={styles.agentNameCluster}>
              <ExpertNameLabel
                name={agent.name}
                className={styles.agentCardName}
              />
              <ExpertOwnerShareFlag agent={agent} />
              <ExpertPinMark pinned={pinned} />
              <TeamChatBadge agent={agent} compact />
              <RemoteExpertHint agent={agent} compact />
            </div>
            <AgentUnreadBadge
              count={agent.unread_count ?? 0}
              onOpen={() => {
                void openAgentUnread(agent.agent_id, sessions, onSelect);
              }}
            />
            {onTogglePin ? (
              <ExpertNavActions
                variant="classic"
                pinned={pinned}
                onTogglePin={onTogglePin}
                onNewChat={() => onNewChat(agent.agent_id)}
                onHide={onHide}
                onUnhide={onUnhide}
                onEdit={onEdit}
                editingTeam={isTeamAgent(agent)}
              />
            ) : null}
          </div>
          {agent.description ? (
            <div className={styles.agentCardDesc}>{agent.description}</div>
          ) : (
            <div className={styles.agentCardDescMuted}>
              {t("chat.agentNoDescription", "暂无描述")}
            </div>
          )}
        </div>
      </div>

      <div className={styles.agentCardSessions}>
        {!sessionsEnabled ? (
          <div className={styles.agentCardSessionsEmpty}>
            {t("chat.agentNotRunningHint")}
          </div>
        ) : sessions.length === 0 ? (
          <div className={styles.agentCardSessionsEmpty}>
            {t("chat.noSessionsYet", "直接发消息即可开始对话")}
          </div>
        ) : filteredSessions.length === 0 ? (
          <div className={styles.agentCardSessionsEmpty}>
            {t("chat.noSearchResults", "没有匹配的会话")}
          </div>
        ) : (
          <>
            {filteredSessions.map((s) => (
              <SessionItem
                key={s.id}
                session={s}
                isActive={activeId === s.id}
                workStatus={resolveSessionWorkStatus(s, liveWorkingIds)}
                onSelect={(id) => onSelect(id, agent.agent_id)}
                onDelete={onDelete}
                onRename={onRename}
                onPin={onPin}
                onContribute={onContribute}
                shareable={Boolean(agent.is_shared)}
                onShare={
                  onShare ? (id) => onShare(id, agent.agent_id) : undefined
                }
                onFork={(id) => onFork(id, agent.agent_id)}
                forkDisabled={
                  activeId === s.id ? activeForkDisabled : undefined
                }
                forkDisabledHint={
                  activeId === s.id ? activeForkDisabledHint : undefined
                }
              />
            ))}
            {showExpandMore ? (
              <button
                type="button"
                className={styles.sessionLoadMore}
                onClick={onLoadMore}
                disabled={loadingMore}
              >
                {loadingMore
                  ? t("common.loading")
                  : t("chat.expandMore", "展开更多")}
              </button>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

interface AgentRowProps {
  agent: OctopAgent;
  onSelect: () => void;
  onNewChat?: () => void;
  onHide?: () => void;
  onUnhide?: () => void;
  pinned?: boolean;
  onTogglePin?: () => void;
  onEdit?: () => void;
  onOpenUnread: () => void;
}

function InactiveAgentRow({
  agent,
  onSelect,
  onNewChat,
  onHide,
  onUnhide,
  pinned = false,
  onTogglePin,
  onEdit,
  onOpenUnread,
}: AgentRowProps) {
  const accent = agent.color || "#6366f1";

  return (
    <div
      className={styles.agentRow}
      onClick={onSelect}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        }
      }}
    >
      <SharedExpertHint agent={agent}>
        <ManagedAvatarMark runner={managedRunnerId(agent)}>
          <div
            className={styles.agentRowAvatar}
            style={{ color: accent, background: `${accent}12` }}
          >
            <ExpertIcon
              iconUrl={agent.icon_url}
              iconName={agent.icon_name}
              size={agent.icon_url?.trim() ? 26 : 14}
            />
          </div>
        </ManagedAvatarMark>
      </SharedExpertHint>
      <div className={styles.agentRowInfo}>
        <div className={styles.agentRowNameRow}>
          <div className={styles.agentNameCluster}>
            <ExpertNameLabel
              name={agent.name}
              className={styles.agentRowName}
            />
            <ExpertOwnerShareFlag agent={agent} />
            <ExpertPinMark pinned={pinned} />
            <TeamChatBadge agent={agent} compact />
            <RemoteExpertHint agent={agent} compact />
          </div>
          <AgentUnreadBadge
            count={agent.unread_count ?? 0}
            onOpen={onOpenUnread}
          />
          {onNewChat && onTogglePin ? (
            <ExpertNavActions
              variant="classic"
              pinned={pinned}
              onTogglePin={onTogglePin}
              onNewChat={onNewChat}
              onHide={onHide}
              onUnhide={onUnhide}
              onEdit={onEdit}
              editingTeam={isTeamAgent(agent)}
            />
          ) : null}
        </div>
        <div className={styles.agentRowDesc}>{agent.description || "—"}</div>
      </div>
    </div>
  );
}

interface SessionListProps {
  workspaceDirectory?: boolean;
  pinnedGroupIds?: string[];
  personalAssistantId?: string;
  agents: OctopAgent[];
  historyAgents?: OctopAgent[];
  /**
   * Experts the user owns that are not chat-ready (stopped, failed, still
   * starting). The rail lists only agents that can chat, so without this count
   * "no agents here" cannot tell "you have none" from "none are running".
   */
  unreadyExperts?: number;
  sessions: Session[];
  activeId: string | null;
  activeAgentId: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onFetchAllSessions: () => void;
  onSelect: (sessionId: string, agentId: string) => void;
  onAgentSelect: (agentId: string) => void;
  onNewChat: (agentId: string) => void;
  onDelete: (
    id: string,
    compact: boolean,
  ) => void | Promise<boolean | null | void>;
  onRename: (id: string, name: string) => void;
  onPin: (id: string, pinned: boolean) => void;
  onFork: (id: string, agentId?: string | null) => void;
  onShare?: (id: string, agentId?: string | null) => void;
  activeForkDisabled?: boolean;
  activeForkDisabledHint?: string;
  freeGroups?: BotGroup[];
  freeGroupBots?: WorkspaceBot[];
  freeGroupsLoading?: boolean;
  activeGroupId?: string | null;
  onSelectGroup?: (groupId: string) => void;
  onCreateGroup?: () => void;
  onEditGroup?: (group: BotGroup) => void;
  onDeleteGroup?: (group: BotGroup) => Promise<void>;
}

export default function SessionList({
  workspaceDirectory = false,
  pinnedGroupIds = [],
  personalAssistantId,
  agents: roster,
  historyAgents = roster,
  unreadyExperts = 0,
  sessions,
  activeId,
  activeAgentId,
  hasMore,
  loadingMore,
  onLoadMore,
  onFetchAllSessions,
  onSelect,
  onAgentSelect,
  onNewChat,
  onDelete,
  onRename,
  onPin,
  onFork,
  onShare,
  activeForkDisabled,
  activeForkDisabledHint,
  freeGroups = [],
  freeGroupBots = [],
  freeGroupsLoading = false,
  activeGroupId = null,
  onSelectGroup,
  onCreateGroup,
  onEditGroup,
  onDeleteGroup,
}: SessionListProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const liveWorkingIds = useSessionWorkIds();
  const [searchQuery, setSearchQuery] = useState("");
  const { mainId, agents, singleIds, entry, activity, navScope, setNavScope } =
    useConversationContacts({
      roster,
      historyAgents,
      bots: freeGroupBots,
      personalAssistantId,
      activeAgentId,
      activeGroupId,
      activeId,
      sessions,
      liveWorkingIds,
      onAgentSelect,
      searchQuery,
    });
  const singleActive = !!activeAgentId && singleIds.has(activeAgentId);
  const [directoryLimit, setDirectoryLimit] = useState(15);
  const [browseExperts, setBrowseExperts] = useState(false);
  const directoryOpen = workspaceDirectory && !browseExperts;
  const [showingHidden, setShowingHidden] = useState(false);
  const [editAgent, setEditAgent] = useState<OctopAgent | null>(null);

  const { filterVisible, pickHidden, hide, unhide, canHide } =
    useHiddenSharedExperts();
  const { pinnedIds, isPinned, togglePin } = usePinnedExperts();
  const { mode: sortMode, setMode: setSortMode } = useExpertSort();
  const navCreate = useChatNavDrawers();

  const hiddenAgents = useMemo(
    () =>
      sortExpertsByPin(pickHidden(agents), pinnedIds, sortMode).filter(
        (agent) => matchesChatNavScope(agent, navScope),
      ),
    [agents, pickHidden, pinnedIds, navScope, sortMode],
  );

  const sortedAgents = useMemo(() => {
    const visible = filterVisible(agents);
    return sortExpertsByPin(visible, pinnedIds, sortMode).filter((agent) =>
      matchesChatNavScope(agent, navScope),
    );
  }, [agents, filterVisible, pinnedIds, navScope, sortMode]);

  const expandedAgentId = useMemo(() => {
    const activeInScope = sortedAgents.some(
      (agent) => agent.agent_id === activeAgentId,
    );
    if (activeInScope) return activeAgentId;
    // Browsing another tab keeps the open chat; don't expand a stranger.
    if (activeAgentId) return null;
    return sortedAgents[0]?.agent_id ?? null;
  }, [activeAgentId, sortedAgents]);
  const searching = searchQuery.trim().length > 0;
  const fetchAllRequestedRef = useRef(false);
  useEffect(() => {
    if (!searching || singleActive) {
      fetchAllRequestedRef.current = false;
      return;
    }
    if (fetchAllRequestedRef.current) return;
    fetchAllRequestedRef.current = true;
    onFetchAllSessions();
  }, [singleActive, onFetchAllSessions, searching]);
  const availableAgents = useMemo(
    () => filterVisible(roster, { keepAgentIds: mainId ? [mainId] : [] }),
    [roster, mainId, filterVisible],
  );
  const catalog = useExpertSessionCatalog(
    (directoryOpen ? historyAgents : sortedAgents).filter(
      (a) => !singleIds.has(a.agent_id),
    ),
    directoryOpen || searching,
    directoryOpen ? activeAgentId : null,
    directoryOpen ? Math.max(directoryLimit, searching ? 100 : 0) : undefined,
    directoryOpen,
  );
  const sessionsFor = useCallback(
    (agentId: string): Session[] => {
      if (singleIds.has(agentId)) return [];
      const catalogList = catalog.byAgent[agentId] ?? [];
      if (agentId === activeAgentId && sessions.length >= catalogList.length) {
        return sessions;
      }
      return catalogList.length > 0
        ? catalogList
        : agentId === activeAgentId
        ? sessions
        : [];
    },
    [activeAgentId, catalog.byAgent, sessions, singleIds],
  );
  const listedAgents = useMemo(() => {
    if (!searching) return sortedAgents;
    return sortedAgents.filter((agent) =>
      expertVisibleInNavSearch(
        agent.name,
        sessionsFor(agent.agent_id).map((session) => session.name),
        searchQuery,
      ),
    );
  }, [searchQuery, searching, sessionsFor, sortedAgents]);
  const listedHiddenAgents = useMemo(() => {
    if (!showingHidden) return [];
    const shown = new Set(listedAgents.map((agent) => agent.agent_id));
    return hiddenAgents.filter((agent) => {
      if (shown.has(agent.agent_id)) return false;
      if (!searching) return true;
      return matchesNavQuery(agent.name, searchQuery);
    });
  }, [hiddenAgents, listedAgents, searchQuery, searching, showingHidden]);

  const deleteOther = useCallback(
    async (agentId: string, id: string, compact: boolean) => {
      const deleted = await deleteConversation(agentId, id, compact, t);
      if (deleted !== true) return deleted;
      catalog.patch(agentId, (prev) =>
        prev.filter((session) => session.id !== id),
      );
      return true;
    },
    [catalog, t],
  );
  const renameOther = useCallback(
    (agentId: string, id: string, name: string) => {
      const next = formatThreadTitle(name) || name.trim();
      if (!next) return;
      void octopThreadsApi.rename(agentId, id, next).catch(() => {});
      catalog.patch(agentId, (prev) =>
        prev.map((session) =>
          session.id === id ? { ...session, name: next } : session,
        ),
      );
    },
    [catalog],
  );
  const pinOther = useCallback(
    (agentId: string, id: string, pinned: boolean) => {
      void octopThreadsApi.patch(agentId, id, { pinned }).catch(() => {});
      catalog.patch(agentId, (prev) =>
        prev.map((session) =>
          session.id === id ? { ...session, pinned } : session,
        ),
      );
    },
    [catalog],
  );
  const contributeSession = useCallback(
    (agentId: string, id: string, contributed: boolean) => {
      void saveSessionShared(
        agentId,
        id,
        contributed,
        () => {
          catalog.patch(agentId, (prev) =>
            prev.map((session) =>
              session.id === id ? { ...session, contributed } : session,
            ),
          );
        },
        t("chat.shareFailed", "没能改共享状态，请再试一次"),
      );
    },
    [catalog, t],
  );

  /**
   * The rail only lists experts that can chat right now, so "no agents here"
   * has two very different causes: the user has none, or the ones they have
   * are stopped / waiting on a model. Only the first one should be answered
   * with "create your first expert".
   */
  const renderAgentRow = (agent: OctopAgent, hiddenRow: boolean) => {
    const isActive = agent.agent_id === activeAgentId;
    const management = {
      pinned: isPinned(agent.agent_id),
      onTogglePin: () => togglePin(agent.agent_id),
      onEdit: canEditExpertFromChat(agent)
        ? () => setEditAgent(agent)
        : undefined,
      onHide:
        !hiddenRow && canHide(agent) ? () => hide(agent.agent_id) : undefined,
      onUnhide: hiddenRow ? () => unhide(agent.agent_id) : undefined,
    };
    if (singleIds.has(agent.agent_id))
      return (
        <SingleConversationRow
          pinned={management.pinned}
          key={agent.agent_id}
          agent={agent}
          bot={freeGroupBots.find((b) => b.agent_id === agent.agent_id)}
          active={isActive && !activeGroupId}
          activity={activity}
          onOpen={onAgentSelect}
          className={styles.agentRow}
        >
          <ExpertNavActions variant="classic" {...management} />
        </SingleConversationRow>
      );
    const hits = searching
      ? sessionsFor(agent.agent_id).filter((session) =>
          matchesNavQuery(session.name, searchQuery),
        )
      : [];
    const expanded = hiddenRow
      ? isActive
      : searching
      ? hits.length > 0
      : agent.agent_id === expandedAgentId;
    if (expanded) {
      return (
        <ActiveAgentCard
          key={agent.agent_id}
          agent={agent}
          sessions={isActive ? sessions : hits}
          activeId={activeId}
          searchQuery={isActive ? searchQuery : ""}
          hasMore={isActive ? hasMore : false}
          loadingMore={isActive ? loadingMore : false}
          onLoadMore={isActive ? onLoadMore : () => undefined}
          onFetchAllSessions={isActive ? onFetchAllSessions : () => undefined}
          onSelect={onSelect}
          onNewChat={onNewChat}
          onDelete={
            isActive
              ? onDelete
              : (id, compact) => deleteOther(agent.agent_id, id, compact)
          }
          onRename={
            isActive
              ? onRename
              : (id, name) => renameOther(agent.agent_id, id, name)
          }
          onPin={
            isActive
              ? onPin
              : (id, pinned) => pinOther(agent.agent_id, id, pinned)
          }
          onContribute={(id, contributed) =>
            contributeSession(agent.agent_id, id, contributed)
          }
          onShare={onShare}
          onFork={onFork}
          activeForkDisabled={activeForkDisabled}
          activeForkDisabledHint={activeForkDisabledHint}
          {...management}
          liveWorkingIds={liveWorkingIds}
        />
      );
    }
    return (
      <InactiveAgentRow
        key={agent.agent_id}
        agent={agent}
        onSelect={() => onAgentSelect(agent.agent_id)}
        onNewChat={() => onNewChat(agent.agent_id)}
        {...management}
        onOpenUnread={() => {
          void openAgentUnread(
            agent.agent_id,
            sessionsFor(agent.agent_id),
            onSelect,
          );
        }}
      />
    );
  };

  if (directoryOpen)
    return (
      <ConversationDirectory
        agents={historyAgents}
        availableAgents={availableAgents}
        pinnedExpertIds={pinnedIds}
        activeAgentId={activeGroupId ? null : activeAgentId}
        onOpenExpert={onAgentSelect}
        sessionsFor={(id) =>
          id === activeAgentId ? sessions : catalog.byAgent[id] ?? []
        }
        groups={freeGroups}
        bots={freeGroupBots}
        pinnedGroupIds={pinnedGroupIds}
        personalAssistantId={mainId}
        assistantActivity={activity}
        activeGroupId={activeGroupId}
        query={searchQuery}
        onQuery={setSearchQuery}
        loading={catalog.loading || freeGroupsLoading}
        onBrowseExperts={() => setBrowseExperts(true)}
        onNewDirect={onNewChat}
        onNewGroup={onCreateGroup}
        hasMore={(!singleActive && hasMore) || catalog.hasMore}
        loadingMore={(!singleActive && loadingMore) || catalog.loading}
        onLoadMore={() => {
          if (!singleActive && hasMore) onLoadMore();
          if (catalog.hasMore)
            setDirectoryLimit((n) => Math.max(n, searching ? 100 : 0) + 15);
        }}
        onSelectGroup={onSelectGroup}
        onEditGroup={onEditGroup}
        onDeleteGroup={onDeleteGroup}
        renderSession={(agent, session) => {
          const currentAgent = agent.agent_id === activeAgentId;
          const selected =
            !activeGroupId && currentAgent && session.id === activeId;
          return (
            <SessionItem
              key={JSON.stringify([agent.agent_id, session.id])}
              session={session}
              subtitle={agent.name}
              isActive={selected}
              workStatus={resolveSessionWorkStatus(session, liveWorkingIds)}
              onSelect={(id) => onSelect(id, agent.agent_id)}
              onDelete={
                currentAgent
                  ? onDelete
                  : (id, compact) => deleteOther(agent.agent_id, id, compact)
              }
              onRename={
                currentAgent
                  ? onRename
                  : (id, name) => renameOther(agent.agent_id, id, name)
              }
              onPin={
                currentAgent
                  ? onPin
                  : (id, pinned) => pinOther(agent.agent_id, id, pinned)
              }
              onContribute={(id, shared) =>
                contributeSession(agent.agent_id, id, shared)
              }
              shareable={Boolean(agent.is_shared)}
              onFork={(id) => onFork(id, agent.agent_id)}
              onShare={
                onShare ? (id) => onShare(id, agent.agent_id) : undefined
              }
              forkDisabled={selected && activeForkDisabled}
              forkDisabledHint={selected ? activeForkDisabledHint : undefined}
            />
          );
        }}
      />
    );

  return (
    <div className={styles.sessionList}>
      {workspaceDirectory && (
        <button
          type="button"
          className={styles.directoryReturn}
          onClick={() => setBrowseExperts(false)}
        >
          <ArrowLeft size={15} />
          {t("chat.workspace.title", "消息")}
        </button>
      )}
      <ChatEditExpertDrawer
        agent={editAgent}
        onClose={() => setEditAgent(null)}
      />
      {roster.length > 0 || freeGroups.length > 0 ? (
        <div className={styles.sessionHeaderRow}>
          <div className={styles.sessionSearchWrap} data-octop-no-drag>
            <Search
              size={14}
              className={styles.sessionSearchIcon}
              strokeWidth={2}
            />
            <input
              type="search"
              className={styles.sessionSearchInput}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("chat.searchSessions", "搜索会话")}
              aria-label={t("chat.searchSessions", "搜索会话")}
            />
          </div>
        </div>
      ) : null}

      <div className={styles.sessionScopeRow}>
        <ChatNavScopeTabs value={navScope} onChange={setNavScope} />
      </div>
      {navScope !== "groups" ? (
        <div className={styles.sessionCreateRow}>
          <ExpertSortMenu mode={sortMode} onChange={setSortMode} />
        </div>
      ) : null}
      {navCreate.drawers}

      <div className={styles.sessionItems}>
        {navScope === "groups" ? (
          <ChatFreeGroupList
            groups={freeGroups}
            bots={freeGroupBots}
            activeGroupId={activeGroupId}
            searchQuery={searchQuery}
            loading={freeGroupsLoading}
            onSelectGroup={(groupId) => onSelectGroup?.(groupId)}
            onCreateGroup={() => onCreateGroup?.()}
            onEditGroup={(group) => onEditGroup?.(group)}
            onDeleteGroup={(group) =>
              onDeleteGroup ? onDeleteGroup(group) : Promise.resolve()
            }
          />
        ) : (
          <>
            {entry}
            {!entry &&
            listedAgents.length === 0 &&
            (searching || catalog.loading || hiddenAgents.length === 0) ? (
              searching || catalog.loading ? (
                <div className={styles.agentCardSessionsEmpty}>
                  {catalog.loading
                    ? t("common.loading")
                    : t("chat.noSearchResults", "没有匹配的会话")}
                </div>
              ) : navScope === "experts" && unreadyExperts > 0 ? (
                <div className={styles.sessionEmptyAgents}>
                  <p className={styles.sessionEmptyAgentsTitle}>
                    {t("chat.noAgentsTitle")}
                  </p>
                  <p className={styles.sessionEmptyAgentsText}>
                    {t("chat.noChattableAgentsHint")}
                  </p>
                  <button
                    type="button"
                    className={styles.sessionEmptyAgentsLink}
                    onClick={() => navigate("/experts")}
                  >
                    {t("chat.goToExperts")}
                  </button>
                </div>
              ) : (
                <ChatNavScopeEmpty
                  scope={navScope}
                  onCreate={() => navCreate.open(navScope)}
                />
              )
            ) : (
              listedAgents.map((agent) => renderAgentRow(agent, false))
            )}
            {hiddenAgents.length > 0 ? (
              <>
                <HiddenExpertsToggle
                  expanded={showingHidden}
                  count={hiddenAgents.length}
                  onToggle={() => setShowingHidden((open) => !open)}
                />
                {listedHiddenAgents.map((agent) => renderAgentRow(agent, true))}
              </>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
