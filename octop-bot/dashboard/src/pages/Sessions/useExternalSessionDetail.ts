import { isCodexWriterConflict } from "./sessionWriterConflict";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type SetStateAction,
} from "react";
import { useTranslation } from "react-i18next";
import {
  localSessionsApi,
  type LocalSessionActivity,
  type LocalSessionMessage,
  type LocalSessionProvider,
  type LocalSessionSummary,
} from "../../api/modules/localSessions";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "../../utils/antdMessage";
import {
  appendActivityText,
  historyBeforeLiveTurn,
  historyContainsActivities,
  upsertActivity,
} from "./sessionActivities";
import {
  getCachedSessionDetail,
  restoreSessionHistory,
  setCachedSessionDetail,
} from "./sessionCaches";

interface Options {
  sessionKey: string | null;
  pendingSessionKey?: string | null;
  sessionTurnActive: boolean;
  activeProvider?: LocalSessionProvider;
  nativeRunning?: boolean;
  onTurnEnd?: (writerConflict: boolean) => void;
  onSessionUpdated: (session: LocalSessionSummary) => void;
}

export function useExternalSessionDetail({
  sessionKey,
  pendingSessionKey,
  sessionTurnActive,
  activeProvider,
  nativeRunning = false,
  onTurnEnd,
  onSessionUpdated,
}: Options) {
  const { t } = useTranslation();
  const loadSeqRef = useRef(0);
  const invalidateDetail = useCallback(() => {
    loadSeqRef.current++;
  }, []);
  const liveBoundaryRef = useRef<{
    startedAt?: number;
    prompt?: string;
  } | null>(null);
  const [detected, setDetected] = useState<LocalSessionSummary>();
  const [messages, setMessages] = useState<LocalSessionMessage[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const turnActive = !!sessionKey && activeKey === sessionKey;
  const setTurnActive = useCallback(
    (active: boolean) => {
      setActiveKey(active ? sessionKey : null);
    },
    [sessionKey],
  );
  const [retryCount, setRetryCount] = useState(0);
  const [liveDelta, setLiveDelta] = useState("");
  const [liveThinking, setLiveThinking] = useState("");
  const [liveTool, setLiveTool] = useState("");
  const [liveActivities, renderLiveActivities] = useState<
    LocalSessionActivity[]
  >([]);
  const liveActivitiesRef = useRef<LocalSessionActivity[]>([]);
  const [awaitingHistory, setAwaitingHistory] = useState(false);
  const setLiveActivities = useCallback(
    (value: SetStateAction<LocalSessionActivity[]>) => {
      const next =
        typeof value === "function" ? value(liveActivitiesRef.current) : value;
      liveActivitiesRef.current = next;
      renderLiveActivities(next);
    },
    [],
  );
  const resetLive = useCallback(() => {
    invalidateDetail();
    liveBoundaryRef.current = null;
    setAwaitingHistory(false);
    setLiveDelta("");
    setLiveThinking("");
    setLiveTool("");
    setLiveActivities([]);
  }, [setLiveActivities, invalidateDetail]);

  const reloadDetail = useCallback(
    async (key: string, silent = false, interrupted = false) => {
      const seq = ++loadSeqRef.current;
      if (!silent) setDetailLoading(true);
      setDetailError("");
      try {
        const response = await localSessionsApi.detail(key);
        if (seq !== loadSeqRef.current) return;
        const detail = restoreSessionHistory(key, response);
        setCachedSessionDetail(key, detail);
        if (key !== detail.session.session_key)
          setCachedSessionDetail(detail.session.session_key, detail);
        const waiting =
          // ACP replays a completed transcript without per-message timestamps.
          detail.session.provider !== "antigravity" &&
          !detail.session.is_turn_active &&
          !historyContainsActivities(
            detail.messages ?? [],
            liveActivitiesRef.current,
            liveBoundaryRef.current,
          );
        setAwaitingHistory(waiting && !interrupted);
        setMessages(
          (detail.session.is_turn_active || waiting) && liveBoundaryRef.current
            ? historyBeforeLiveTurn(
                detail.messages ?? [],
                liveBoundaryRef.current.startedAt,
                liveBoundaryRef.current.prompt,
              )
            : detail.messages ?? [],
        );
        if (!detail.session.is_turn_active && !waiting) {
          liveBoundaryRef.current = null;
          setLiveDelta("");
          setLiveThinking("");
          setLiveTool("");
          setLiveActivities([]);
        }
        setTurnActive(Boolean(detail.session.is_turn_active));
        if (detail.session.live_draft_preview) {
          setLiveDelta((prev) => prev || detail.session.live_draft_preview);
        }
        setDetected(detail.session);
        onSessionUpdated(detail.session);
        return true;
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
    [onSessionUpdated, t, setLiveActivities, setTurnActive],
  );

  useLayoutEffect(() => {
    resetLive();
    setDetected(undefined);
    setDetailError("");
    setTurnActive(false);
    if (!sessionKey) {
      setMessages([]);
      setDetailLoading(false);
      return;
    }
    const cached =
      getCachedSessionDetail(sessionKey) ??
      (pendingSessionKey && getCachedSessionDetail(pendingSessionKey));
    if (cached) {
      setDetected(cached.session);
      setMessages(cached.messages ?? []);
      setTurnActive(Boolean(cached.session.is_turn_active));
      setDetailLoading(false);
      void reloadDetail(sessionKey, true);
    } else {
      setMessages([]);
      void reloadDetail(sessionKey, false);
    }
    return invalidateDetail;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey]);

  useEffect(() => {
    if (!sessionKey || !awaitingHistory) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await reloadDetail(sessionKey, true);
      if (active)
        timer = setTimeout(() => {
          void poll();
        }, 1500);
    };
    timer = setTimeout(() => {
      void poll();
    }, 1500);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [sessionKey, awaitingHistory, reloadDetail]);

  // Native Codex writes to disk and has no Oteam turn stream.
  const nativeKey = useRef<string | null>(null);
  useEffect(() => {
    const previous = nativeKey.current;
    nativeKey.current = nativeRunning ? sessionKey : null;
    if (sessionKey && previous === sessionKey && !nativeRunning) {
      setTurnActive(false);
      void reloadDetail(sessionKey, true);
    }
  }, [nativeRunning, sessionKey, reloadDetail, setTurnActive]);

  const shouldSubscribe = !nativeRunning && (turnActive || sessionTurnActive);
  useEffect(() => {
    if (!sessionKey || !shouldSubscribe) return;
    let receiving = true;
    let terminal = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const retry = () => {
      if (!receiving || retryTimer) return;
      retryTimer = setTimeout(() => setRetryCount((count) => count + 1), 1500);
    };
    const unsubscribe = localSessionsApi.subscribeTurn(sessionKey, {
      onEvent: (event) => {
        if (!receiving) return;
        if (event.type === "snapshot") {
          liveBoundaryRef.current = {
            startedAt: event.started_at,
            prompt: event.prompt,
          };
          setMessages((prev) =>
            historyBeforeLiveTurn(prev, event.started_at, event.prompt),
          );
          setLiveActivities(event.activities || []);
          setLiveDelta(
            (event.activities || [])
              .filter((a) => a.kind === "text")
              .map((a) => a.text || "")
              .join(""),
          );
          setLiveThinking(
            (event.activities || [])
              .filter((a) => a.kind === "thinking")
              .map((a) => a.text || "")
              .join(""),
          );
        } else if (event.type === "activity" && event.activity) {
          setLiveActivities((prev) => upsertActivity(prev, event.activity!));
        } else if (event.type === "delta" && event.text) {
          setTurnActive(true);
          setLiveDelta((prev) => prev + event.text);
          setLiveActivities((prev) =>
            appendActivityText(prev, "text", event.text!),
          );
        } else if (event.type === "thinking" && event.text) {
          setTurnActive(true);
          setLiveThinking((prev) => prev + event.text);
          setLiveActivities((prev) =>
            appendActivityText(prev, "thinking", event.text!),
          );
        } else if (event.type === "tool" && event.summary) {
          setTurnActive(true);
          setLiveTool(event.summary);
          setLiveActivities((prev) => [
            ...prev,
            { id: `legacy-${prev.length}`, kind: "tool", title: event.summary },
          ]);
        } else if (event.type === "done") {
          onTurnEnd?.(false);
          terminal = true;
          if (
            event.cancelled &&
            (activeProvider
              ? activeProvider === "antigravity"
              : sessionKey.startsWith("antigravity:"))
          ) {
            message.info(
              t("workspaceSessions.cancelledToast", { name: "Antigravity" }),
            );
          }
          setTurnActive(false);
          setLiveActivities((prev) =>
            prev.map((a) =>
              a.status === "running" ? { ...a, status: "unknown" } : a,
            ),
          );
          setAwaitingHistory(!event.cancelled);
          void reloadDetail(sessionKey, true, event.cancelled).then(
            (loaded) => {
              if (!loaded && !event.cancelled) retry();
            },
          );
        } else if (event.type === "error") {
          terminal = true;
          const conflict = isCodexWriterConflict(
            sessionKey,
            event.message,
            activeProvider,
          );
          const reason = conflict
            ? t("sessions.writerConflict")
            : event.message;
          setLiveActivities((prev) =>
            prev.map((a) =>
              a.status === "running"
                ? { ...a, status: "failed", output: a.output || reason }
                : a,
            ),
          );
          setTurnActive(false);
          onTurnEnd?.(conflict);
          if (conflict) message.warning(reason);
          else if (event.message) message.error(event.message);
          void reloadDetail(sessionKey, true, true);
        }
      },
      onError: retry,
      onClose: () => {
        if (!terminal) retry();
      },
    });
    return () => {
      receiving = false;
      clearTimeout(retryTimer);
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey, shouldSubscribe, retryCount]);

  return {
    detected,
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
    liveActivities,
    setLiveActivities,
    liveTool,
    setLiveTool,
    reloadDetail,
    resetLive,
  };
}
