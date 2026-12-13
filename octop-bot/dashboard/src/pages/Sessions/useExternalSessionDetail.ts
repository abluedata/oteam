import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  localSessionsApi,
  type LocalSessionMessage,
  type LocalSessionSummary,
} from "../../api/modules/localSessions";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "../../utils/antdMessage";
import { cleanModelName } from "./SessionProviderBadge";
import {
  getCachedSessionDetail,
  setCachedSessionDetail,
} from "./sessionCaches";

interface Options {
  sessionKey: string | null;
  sessionTurnActive: boolean;
  onModelDetected: (model: string) => void;
  onEffortDetected: (effort: string) => void;
  onSessionUpdated: (session: LocalSessionSummary) => void;
}

export function useExternalSessionDetail({
  sessionKey,
  sessionTurnActive,
  onModelDetected,
  onEffortDetected,
  onSessionUpdated,
}: Options) {
  const { t } = useTranslation();
  const loadSeqRef = useRef(0);
  const [messages, setMessages] = useState<LocalSessionMessage[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [turnActive, setTurnActive] = useState(false);
  const [liveDelta, setLiveDelta] = useState("");
  const [liveThinking, setLiveThinking] = useState("");
  const [liveTool, setLiveTool] = useState("");

  const reloadDetail = useCallback(
    async (key: string, silent = false) => {
      const seq = ++loadSeqRef.current;
      if (!silent) setDetailLoading(true);
      setDetailError("");
      try {
        const detail = await localSessionsApi.detail(key);
        if (seq !== loadSeqRef.current) return;
        setCachedSessionDetail(key, detail);
        setMessages(detail.messages ?? []);
        setTurnActive(Boolean(detail.session.is_turn_active));
        if (detail.session.live_draft_preview) {
          setLiveDelta((prev) => prev || detail.session.live_draft_preview);
        }
        const nextModel = cleanModelName(detail.session.model);
        if (nextModel) onModelDetected(nextModel);
        if (detail.session.effort) onEffortDetected(detail.session.effort);
        onSessionUpdated(detail.session);
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        if (!silent) {
          setDetailError(
            apiErrorMessage(
              err,
              t("workspaceSessions.loadDetailFailed", "加载会话内容失败"),
              t,
            ),
          );
        }
      } finally {
        if (seq === loadSeqRef.current) setDetailLoading(false);
      }
    },
    [onEffortDetected, onModelDetected, onSessionUpdated, t],
  );

  useEffect(() => {
    loadSeqRef.current += 1;
    setLiveDelta("");
    setLiveThinking("");
    setLiveTool("");
    setDetailError("");
    if (!sessionKey) {
      setMessages([]);
      setTurnActive(false);
      return;
    }
    const cached = getCachedSessionDetail(sessionKey);
    if (cached) {
      setMessages(cached.messages ?? []);
      setTurnActive(Boolean(cached.session.is_turn_active));
      setDetailLoading(false);
      void reloadDetail(sessionKey, true);
    } else {
      setMessages([]);
      void reloadDetail(sessionKey, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey]);

  useEffect(() => {
    if (!sessionKey || (!turnActive && !sessionTurnActive)) return;
    const unsubscribe = localSessionsApi.subscribeTurn(sessionKey, {
      onEvent: (event) => {
        if (event.type === "delta" && event.text) {
          setTurnActive(true);
          setLiveDelta((prev) => prev + event.text);
        } else if (event.type === "thinking" && event.text) {
          setTurnActive(true);
          setLiveThinking((prev) => prev + event.text);
        } else if (event.type === "tool" && event.summary) {
          setTurnActive(true);
          setLiveTool(event.summary);
        } else if (event.type === "done") {
          setTurnActive(false);
          setLiveDelta("");
          setLiveThinking("");
          setLiveTool("");
          void reloadDetail(sessionKey);
        } else if (event.type === "error") {
          setTurnActive(false);
          if (event.message) message.error(event.message);
        }
      },
    });
    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey, turnActive, sessionTurnActive]);

  return {
    messages,
    setMessages,
    detailLoading,
    detailError,
    turnActive,
    setTurnActive,
    liveDelta,
    setLiveDelta,
    liveThinking,
    setLiveThinking,
    liveTool,
    setLiveTool,
    reloadDetail,
  };
}
