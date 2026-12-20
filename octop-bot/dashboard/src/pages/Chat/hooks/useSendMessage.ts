import { useCallback } from "react";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import type { HitlSessionPolicy } from "../../../api/types/hitl";
import { EMPTY_CHAT_SESSION_KEY } from "../constants";
import { buildUserMessage } from "../utils/chatMessages";
import type { ChatAttachment, UserComposerContext } from "./sseHelpers";
import * as chatStore from "./chatStore";

export function useSendMessage(stableSessionId = EMPTY_CHAT_SESSION_KEY) {
  const currentUser = useCurrentUser();
  return useCallback(
    (
      text: string,
      _sessionKey: string,
      agentId: string,
      attachments?: ChatAttachment[],
      storeKey?: string,
      modelRef?: string | null,
      mcpServers?: string[] | null,
      knowledgeBaseIds?: string[] | null,
      targetAgentIds?: string[] | null,
      composerContext?: UserComposerContext,
      reasoningMode?: "auto" | "enabled" | "disabled",
      reasoningEffort?: string | null,
      conversationMode?: "ask" | "plan" | "craft" | null,
      hitlPolicy?: HitlSessionPolicy | null,
      sessionMode?: string | null,
      botBrowser?: boolean,
    ) => {
      const key = storeKey || stableSessionId;

      const userMsg = buildUserMessage(text, attachments, composerContext);
      if (currentUser && currentUser.id > 0) {
        userMsg.author = {
          userId: currentUser.id,
          displayName: currentUser.display_name ?? "",
          username: currentUser.username ?? "",
          avatarUrl: currentUser.avatar_url,
          avatarIcon: currentUser.avatar_icon,
        };
      }
      chatStore.appendUserMessage(key, userMsg);

      const threadIdForApi =
        storeKey ||
        (stableSessionId !== EMPTY_CHAT_SESSION_KEY
          ? stableSessionId
          : undefined);
      chatStore.sendTurn(
        key,
        text,
        agentId,
        "",
        attachments,
        undefined,
        modelRef,
        threadIdForApi,
        mcpServers,
        knowledgeBaseIds,
        targetAgentIds,
        reasoningMode,
        reasoningEffort,
        conversationMode,
        hitlPolicy,
        userMsg.id,
        sessionMode,
        botBrowser,
      );
    },
    [currentUser, stableSessionId],
  );
}
