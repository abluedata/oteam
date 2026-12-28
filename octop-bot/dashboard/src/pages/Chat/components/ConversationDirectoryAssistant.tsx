import { useMemo, useState, useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { WorkspaceBot } from "../../../api/modules/octopBot";
import type { OctopAgent } from "../../../context/AgentContext";
import {
  formatServerHourMinute,
  formatServerMonthDay,
  formatServerYmd,
} from "../../../utils/formatMessageTime";
import type { Session } from "../hooks/useSessions";
import { initialChatNavScope, type ChatNavScope } from "../utils/chatNavScope";
import { matchesNavQuery } from "../utils/navSessionSearch";
import {
  resolveSessionWorkStatus,
  type SessionWorkStatus,
} from "../utils/sessionWorkStatus";
import { isSingleConversation } from "../utils/singleConversation";
import { managedRunnerId } from "../../Experts/components/ManagedAvatarMark";
import { ExpertPinMark } from "./ExpertNavActions";
import { ExpertOwnerShareFlag } from "./SharedExpertHint";
import { SharedAgentAvatar } from "./SharedAgentAvatar";
import { useDirectoryPreview } from "./DirectoryActivityProvider";
import SessionWorkStatusIcon from "./SessionWorkStatusIcon";
import chat from "../index.module.less";
import styles from "./ConversationWorkspace.module.less";

export function assistantId(
  explicit: string | undefined,
  bots: WorkspaceBot[],
  agents: OctopAgent[],
  historyAgents?: OctopAgent[],
) {
  return (
    explicit ||
    bots.find((bot) => bot.is_main)?.agent_id ||
    agents.find((agent) => agent.is_main)?.agent_id ||
    historyAgents?.find((agent) => agent.is_main)?.agent_id
  );
}

export type AssistantActivity = { status: SessionWorkStatus; unread?: number };

export function DirectoryIdentity({
  agent,
  bot,
  personal,
  children,
}: {
  agent: OctopAgent;
  bot?: WorkspaceBot;
  personal?: boolean;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const { preview, timezone } = useDirectoryPreview(agent.agent_id);
  const personalLabel = personal
    ? t("chat.workspace.personalAssistant", "个人助手")
    : "";
  const text = preview?.handoff
    ? (preview.handoff === "expert"
        ? t("chat.workspace.expertTask", "专家任务")
        : t("chat.workspace.fromChief", "小o 移交")) +
      " · " +
      preview.text
    : preview?.text ||
      agent.description?.trim() ||
      bot?.description?.trim() ||
      agent.welcome_message?.trim() ||
      personalLabel;
  const at = preview?.at || (agent.last_active ?? 0) * 1000;
  const time =
    at > 0 && formatServerYmd(at, timezone)
      ? formatServerYmd(at, timezone) === formatServerYmd(Date.now(), timezone)
        ? formatServerHourMinute(at, timezone)
        : formatServerMonthDay(at, timezone)
      : "";
  return (
    <span className={styles.identity}>
      <span className={styles.identityLine}>
        <span className={styles.directoryName}>{agent.name}</span>
        {personal && (
          <span className={styles.assistantLabel}>{personalLabel}</span>
        )}
        {children}
        {time && (
          <time aria-hidden="true" dateTime={new Date(at).toISOString()}>
            {time}
          </time>
        )}
      </span>
      {text && (
        <span aria-hidden="true" className={styles.preview}>
          {text}
        </span>
      )}
    </span>
  );
}

export function SingleConversationRow({
  personal = false,
  pinned = false,
  children,
  className,
  agent,
  bot,
  active,
  activity,
  onOpen,
}: {
  personal?: boolean;
  pinned?: boolean;
  children?: ReactNode;
  className?: string;
  agent: OctopAgent;
  bot?: WorkspaceBot;
  active: boolean;
  activity?: AssistantActivity;
  onOpen?: (id: string) => void;
}) {
  const { t } = useTranslation();
  const count =
    (active ? activity?.unread : undefined) ?? agent.unread_count ?? 0;
  return (
    <div className={className ?? styles.fixedExpertRow}>
      <button
        type="button"
        className={styles.fixedExpertOpen}
        aria-current={active ? "true" : undefined}
        disabled={!onOpen}
        onClick={() => onOpen?.(agent.agent_id)}
      >
        <span className={styles.directoryAvatar} aria-hidden="true">
          <SharedAgentAvatar
            bot={bot}
            managedRunner={managedRunnerId(agent)}
            iconName={agent.icon_name}
            iconUrl={agent.icon_url}
            color={agent.color}
            size={32}
            iconSize={19}
          />
        </span>
        <DirectoryIdentity agent={agent} bot={bot} personal={personal}>
          {!personal && <ExpertOwnerShareFlag agent={agent} />}
          <ExpertPinMark pinned={pinned} />
          {active && activity && (
            <SessionWorkStatusIcon status={activity.status} />
          )}
        </DirectoryIdentity>
        {count > 0 && (
          <span
            className={chat.sessionRowUnread}
            title={t("chat.unreadMessages", "未读消息")}
          >
            {count > 99 ? "99+" : count}
          </span>
        )}
      </button>
      {children}
    </div>
  );
}

// Direct contacts open by agent ID. Exclude their threads from previews and search.
export function useConversationContacts({
  roster,
  historyAgents,
  bots,
  personalAssistantId,
  activeAgentId,
  activeGroupId,
  activeId,
  sessions,
  liveWorkingIds,
  onAgentSelect,
  searchQuery,
}: {
  roster: OctopAgent[];
  historyAgents?: OctopAgent[];
  bots: WorkspaceBot[];
  personalAssistantId?: string;
  activeAgentId: string | null;
  activeGroupId: string | null;
  activeId: string | null;
  sessions: Session[];
  liveWorkingIds: ReadonlySet<string>;
  onAgentSelect: (id: string) => void;
  searchQuery: string;
}) {
  const [navScope, setNavScope] = useState<ChatNavScope>(() =>
    initialChatNavScope(
      roster.find((agent) => agent.agent_id === activeAgentId),
      activeGroupId,
    ),
  );
  useEffect(() => {
    if (activeGroupId) setNavScope("groups");
  }, [activeGroupId]);
  const mainId = assistantId(personalAssistantId, bots, roster, historyAgents);
  const agents = useMemo(
    () => (mainId ? roster.filter((a) => a.agent_id !== mainId) : roster),
    [roster, mainId],
  );
  const singleIds = useMemo(() => {
    const byId = new Map(
      [...(historyAgents ?? []), ...roster].map((agent) => [
        agent.agent_id,
        agent,
      ]),
    );
    const ids = new Set(mainId ? [mainId] : []);
    for (const agent of byId.values())
      if (isSingleConversation(agent, mainId)) ids.add(agent.agent_id);
    return ids;
  }, [roster, historyAgents, mainId]);
  const assistant = roster.find((a) => a.agent_id === mainId);
  const active = !activeGroupId && !!mainId && mainId === activeAgentId;
  const session =
    activeId && activeAgentId && singleIds.has(activeAgentId)
      ? sessions.find((s) => s.id === activeId)
      : undefined;
  const activity: AssistantActivity = {
    status: session
      ? resolveSessionWorkStatus(session, liveWorkingIds)
      : "idle",
    unread: session?.unreadCount,
  };
  const entry =
    navScope === "experts" &&
    assistant &&
    matchesNavQuery(assistant.name, searchQuery) ? (
      <SingleConversationRow
        personal
        agent={assistant}
        bot={bots.find((b) => b.agent_id === mainId)}
        active={active}
        activity={activity}
        onOpen={onAgentSelect}
      />
    ) : null;
  return { mainId, agents, singleIds, entry, activity, navScope, setNavScope };
}
