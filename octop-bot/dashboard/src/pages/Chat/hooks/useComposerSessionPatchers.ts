import { useCallback } from "react";
import { octopThreadsApi } from "../../../api/modules/octopThreads";
import * as chatStore from "./chatStore";
import {
  isPendingThread,
  syncSessionConversationMode,
  syncSessionHitlPolicy,
  syncSessionMode,
} from "./useSessions";
import type { ConversationMode } from "../utils/conversationMode";
import {
  parseHitlSessionPolicy,
  type HitlSessionPolicy,
} from "../utils/hitlSessionPolicy";

interface Params {
  resolvedAgentId: string | null | undefined;
  activeThreadId?: string | null;
  persistThreadSettings: boolean;
  setConversationMode: (mode: ConversationMode) => void;
  setHitlPolicy: (policy: HitlSessionPolicy) => void;
  setSessionMode: (mode: string) => void;
}

export function useComposerSessionPatchers({
  resolvedAgentId,
  activeThreadId,
  persistThreadSettings,
  setConversationMode,
  setHitlPolicy,
  setSessionMode,
}: Params) {
  const handleConversationModeChange = useCallback(
    (mode: ConversationMode, options?: { persist?: boolean }) => {
      setConversationMode(mode);
      if (activeThreadId) {
        syncSessionConversationMode(
          activeThreadId,
          mode,
          chatStore.getSnapshot(activeThreadId).pendingPlanPath,
        );
      }
      if (
        persistThreadSettings &&
        (options?.persist ?? true) &&
        resolvedAgentId &&
        activeThreadId &&
        !isPendingThread(activeThreadId)
      ) {
        void octopThreadsApi.patch(resolvedAgentId, activeThreadId, {
          conversation_mode: mode,
        });
      }
    },
    [activeThreadId, persistThreadSettings, resolvedAgentId, setConversationMode],
  );

  const handleHitlPolicyChange = useCallback(
    (policy: HitlSessionPolicy, options?: { persist?: boolean }) => {
      const next = parseHitlSessionPolicy(policy);
      setHitlPolicy(next);
      if (activeThreadId) {
        syncSessionHitlPolicy(activeThreadId, next);
      }
      if (
        persistThreadSettings &&
        (options?.persist ?? true) &&
        resolvedAgentId &&
        activeThreadId &&
        !isPendingThread(activeThreadId)
      ) {
        void octopThreadsApi.patch(resolvedAgentId, activeThreadId, {
          hitl_policy: next,
        });
      }
    },
    [activeThreadId, persistThreadSettings, resolvedAgentId, setHitlPolicy],
  );

  const handleSessionModeChange = useCallback(
    (modeId: string) => {
      const next = modeId.trim();
      if (!next) return;
      setSessionMode(next);
      if (activeThreadId) {
        syncSessionMode(activeThreadId, next);
      }
      if (
        persistThreadSettings &&
        resolvedAgentId &&
        activeThreadId &&
        !isPendingThread(activeThreadId)
      ) {
        void octopThreadsApi.patch(resolvedAgentId, activeThreadId, {
          session_mode: next,
        });
      }
    },
    [activeThreadId, persistThreadSettings, resolvedAgentId, setSessionMode],
  );

  return {
    handleConversationModeChange,
    handleHitlPolicyChange,
    handleSessionModeChange,
  };
}
