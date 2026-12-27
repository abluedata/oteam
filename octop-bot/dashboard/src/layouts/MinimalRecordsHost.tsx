import { useCallback, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { message as antMessage } from "@/utils/antdMessage";
import { useTranslation } from "react-i18next";
import { apiErrorMessage } from "../utils/apiError";
import { useAgent, selectEnabledExperts } from "../context/AgentContext";
import { octopThreadsApi } from "../api/modules/octopThreads";
import { deleteConversation } from "../pages/Chat/utils/deleteConversation";
import MinimalAgentSessionNav from "../pages/Chat/components/MinimalAgentSessionNav";
import ShareConversationDialog from "../pages/Chat/components/ShareConversationDialog";
import { publicShareAvailable } from "../pages/Chat/utils/publicShareHost";
import { isSingleConversation } from "../pages/Chat/utils/singleConversation";
import { emitSessionEvent } from "../pages/Chat/hooks/chatStore";
import { formatThreadTitle } from "../pages/Chat/utils/threadTitle";

function parseChatPath(pathname: string): {
  agentId: string | null;
  threadId: string | null;
} {
  const match = pathname.match(/^\/chat\/([^/]+)(?:\/([^/]+))?/);
  if (!match) return { agentId: null, threadId: null };
  return { agentId: match[1] ?? null, threadId: match[2] ?? null };
}

/**
 * Minimal-layout records pane host for non-chat routes (e.g. /experts).
 * On /chat, Chat portals {@link MinimalAgentSessionNav} with live sessions into
 * the same rail mount instead.
 */
export default function MinimalRecordsHost() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const { agents, activeAgentId, setActiveAgent } = useAgent();
  const [shareTarget, setShareTarget] = useState<{
    agentId: string;
    threadId: string;
  } | null>(null);

  const { agentId: pathAgentId, threadId: pathThreadId } = useMemo(
    () => parseChatPath(location.pathname),
    [location.pathname],
  );
  const resolvedAgentId = pathAgentId ?? activeAgentId;
  const personalAssistantId = agents.find((agent) => agent.is_main)?.agent_id;
  const opensFixedChat = useCallback(
    (id: string) =>
      isSingleConversation(
        agents.find((agent) => agent.agent_id === id),
        personalAssistantId,
      ),
    [agents, personalAssistantId],
  );

  // Match the chat page sidebar: only "enabled" (running) experts show in
  // the records pane. A disabled expert (including one stored in
  // localStorage as the last-active) is hidden so the user only sees experts
  // they can actually chat with right now. ``/experts`` itself still lists
  // every expert so users can re-enable the stopped one there.
  const enabledAgents = useMemo(
    () => selectEnabledExperts(agents, resolvedAgentId, { pinActive: false }),
    [agents, resolvedAgentId],
  );

  const handleSelect = useCallback(
    (sessionId: string, agentId: string) => {
      setActiveAgent(agentId);
      navigate(`/chat/${agentId}/${sessionId}`);
    },
    [navigate, setActiveAgent],
  );

  const handleAgentSelect = useCallback(
    (agentId: string) => {
      setActiveAgent(agentId);
      navigate(`/chat/${agentId}`);
    },
    [navigate, setActiveAgent],
  );

  const handleNewChat = useCallback(
    (agentId: string) => {
      if (opensFixedChat(agentId)) return handleAgentSelect(agentId);
      setActiveAgent(agentId);
      navigate(`/chat/${agentId}`, { state: { newChat: true } });
    },
    [handleAgentSelect, navigate, opensFixedChat, setActiveAgent],
  );

  const handleDeleteActive = useCallback(
    async (sessionId: string, compact: boolean) => {
      if (!resolvedAgentId || !sessionId) return false;
      const deleted = await deleteConversation(
        resolvedAgentId,
        sessionId,
        compact,
        t,
      );
      if (deleted !== true) return deleted;
      emitSessionEvent({ kind: "sessionDeleted", sessionId });
      if (pathThreadId === sessionId) {
        navigate(`/chat/${resolvedAgentId}`, { replace: true });
      }
      return true;
    },
    [navigate, pathThreadId, resolvedAgentId, t],
  );

  const handleRenameActive = useCallback(
    (sessionId: string, name: string) => {
      if (!resolvedAgentId) return;
      const next = formatThreadTitle(name) || name.trim();
      if (!next) return;
      void octopThreadsApi
        .rename(resolvedAgentId, sessionId, next)
        .catch(() => {});
    },
    [resolvedAgentId],
  );

  const handlePinActive = useCallback(
    (sessionId: string, pinned: boolean) => {
      if (!resolvedAgentId) return;
      void octopThreadsApi
        .patch(resolvedAgentId, sessionId, { pinned })
        .catch(() => {});
    },
    [resolvedAgentId],
  );

  const handleFork = useCallback(
    async (threadId: string, agentId?: string | null) => {
      const agent = agentId || resolvedAgentId;
      if (!agent || !threadId) return;
      if (opensFixedChat(agent)) return handleAgentSelect(agent);
      try {
        const created = await octopThreadsApi.fork(agent, threadId, {
          assistant_turns_from_end: 1,
        });
        setActiveAgent(agent);
        navigate(`/chat/${agent}/${created.thread_id}`);
      } catch (error) {
        antMessage.error(apiErrorMessage(error, t("chat.forkFailed"), t));
      }
    },
    [
      handleAgentSelect,
      navigate,
      opensFixedChat,
      resolvedAgentId,
      setActiveAgent,
      t,
    ],
  );

  return (
    <>
      <MinimalAgentSessionNav
        agents={enabledAgents}
        personalAssistantId={personalAssistantId}
        activeId={pathThreadId}
        activeAgentId={resolvedAgentId}
        activeSessions={[]}
        onSelect={handleSelect}
        onAgentSelect={handleAgentSelect}
        onNewChat={handleNewChat}
        onDeleteActive={handleDeleteActive}
        onRenameActive={handleRenameActive}
        onPinActive={handlePinActive}
        onFork={(id, agentId) => void handleFork(id, agentId)}
        onShare={
          publicShareAvailable()
            ? (id, agentId) => {
                const agent = agentId || resolvedAgentId;
                if (!agent || !id) return;
                setShareTarget({ agentId: agent, threadId: id });
              }
            : undefined
        }
      />
      {shareTarget ? (
        <ShareConversationDialog
          open
          agentId={shareTarget.agentId}
          threadId={shareTarget.threadId}
          onClose={() => setShareTarget(null)}
        />
      ) : null}
    </>
  );
}
