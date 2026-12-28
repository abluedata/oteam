import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { connectorsApi } from "../../../api/modules/connectors";
import { providerApi } from "../../../api/modules/provider";
import { preferencesApi } from "../../../api/modules/preferences";
import {
  executionEngineApi,
  type ExecutionEnginePayload,
} from "../../../api/modules/executionEngine";
import { octopThreadsApi } from "../../../api/modules/octopThreads";
import {
  knowledgeBasesApi,
  type KnowledgeBase,
  type KnowledgeCapability,
} from "../../../api/modules/knowledgeBases";
import type { ResolvedModel } from "../../../api/types";
import { CONNECTORS_CHANGED_EVENT } from "../../Agent/Connectors/customMcpUtils";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import { useAgent } from "../../../context/AgentContext";
import { useAcpSessionModes } from "../../../hooks/useAcpSessionModes";
import { isUnattendedSessionMode } from "../../../api/modules/acp";
import { activeModelToRef } from "./useChatContextWindow";
import {
  hasSavedConnectors,
  loadSavedConnectors,
  saveConnectors,
  hasSavedKnowledgeBaseIds,
  loadSavedKnowledgeBaseIds,
  saveKnowledgeBaseIds,
} from "../utils/chatStorage";
import { resolveInitialConnectors } from "../utils/resolveInitialConnectors";
import {
  chatExternalEngine,
  supportsSmartApproval,
} from "../utils/chatExternalEngine";
import {
  consumePendingAttachKnowledgeBaseId,
  peekPendingAttachKnowledgeBaseId,
} from "../utils/pendingAttachKnowledgeBase";
import { withDefaultOpenKnowledgeBases } from "../utils/withDefaultOpenKnowledgeBases";
import { useComposerSessionPatchers } from "./useComposerSessionPatchers";
import { isPendingThread } from "./useSessions";
import { isTeamAgent } from "../../../utils/teamAgent";
import {
  DEFAULT_CONVERSATION_MODE,
  parseConversationMode,
  type ConversationMode,
} from "../utils/conversationMode";
import {
  DEFAULT_HITL_SESSION_POLICY,
  parseHitlSessionPolicy,
  type HitlSessionPolicy,
} from "../utils/hitlSessionPolicy";

import { EXECUTION_ENGINE_CHANGED_EVENT } from "../utils/executionEngineEvents";

const EMPTY_MODELS: ResolvedModel[] = [];

type ChatConnectorOption = {
  mcp_server_name: string;
  label: string;
  kind: string;
  default_open?: boolean;
};

function sameIds(left: string[], right: string[]): boolean {
  return (
    left.length === right.length &&
    left.every((id, index) => id === right[index])
  );
}

export function useChatComposerResources(
  resolvedAgentId: string | null | undefined,
  activeThreadId?: string | null,
  stickyModel?: string | null,
  stickyReasoningMode?: "auto" | "enabled" | "disabled" | null,
  stickyReasoningEffort?: string | null,
  stickyConversationMode?: ConversationMode | null,
  stickyHitlPolicy?: HitlSessionPolicy | null,
  stickySessionMode?: string | null,
  persistThreadSettings = true,
  personalChief = false,
  isVisible = true,
  openingPersonal = false,
) {
  const user = useCurrentUser();
  const currentUserId = user?.id ?? null;
  const { agents, loading: agentsLoading } = useAgent();
  const expert = agents.find((item) => item.agent_id === resolvedAgentId);
  const expertDefaultMode = parseConversationMode(
    expert?.config?.conversation_mode,
  );
  const expertYolo =
    expert?.kind === "managed" &&
    expert.config?.managed_permission_mode === "yolo";
  const bridgeConnectionId =
    expert?.bridge && expert.bridge_connection_id
      ? expert.bridge_connection_id
      : null;
  const remoteBridge = Boolean(bridgeConnectionId);
  const [executionEngine, setExecutionEngine] =
    useState<ExecutionEnginePayload | null>(null);
  const { t } = useTranslation();
  const activeExternalEngine = chatExternalEngine(expert, executionEngine, t);
  const managedRunner = activeExternalEngine?.runner ?? "";
  const smartAvailable =
    personalChief &&
    user?.role === "admin" &&
    supportsSmartApproval(activeExternalEngine);
  const sessionModes = useAcpSessionModes(managedRunner);
  const pinnedSessionMode =
    typeof expert?.config?.managed_session_mode === "string"
      ? expert.config.managed_session_mode.trim()
      : "";
  const teamHost = isTeamAgent(expert);
  // Peer experts carry the same composer defaults as local ones (mapped onto
  // the shadow row). Team hosts still have no connectors.
  const expertMcpServers = teamHost ? [] : expert?.mcp_servers;
  const expertKnowledgeBaseIds = expert?.knowledge_base_ids;
  const expertDefaultModel = (expert?.default_model || "").trim() || null;
  const expertMcpKey = (expertMcpServers ?? []).join("\0");
  const expertKbKey = (expertKnowledgeBaseIds ?? []).join("\0");
  const isNewSession = !activeThreadId || isPendingThread(activeThreadId);
  const composerTouchedRef = useRef(false);
  const [selectedConnectors, setSelectedConnectors] = useState<string[]>([]);
  const [selectedKnowledgeBaseIds, setSelectedKnowledgeBaseIds] = useState<
    string[]
  >([]);
  const [chatKnowledgeBases, setChatKnowledgeBases] = useState<
    KnowledgeBase[] | undefined
  >(undefined);
  const [chatConnectors, setChatConnectors] = useState<ChatConnectorOption[]>(
    [],
  );
  const knowledgeCatalogRef = useRef<{
    agentId: string | null;
    bases: KnowledgeBase[];
  } | null>(null);
  const connectorCatalogRef = useRef<{
    agentId: string | null;
    options: ChatConnectorOption[];
  } | null>(null);
  const [modelCatalog, setModelCatalog] = useState<{
    agentId: string | null | undefined;
    models: ResolvedModel[];
  } | null>(null);
  const [refreshingSources, setRefreshingSources] = useState(true);
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const [sourceAttempt, setSourceAttempt] = useState(0);
  const catalogReady =
    modelCatalog !== null && modelCatalog.agentId === resolvedAgentId;
  const availableModels = catalogReady ? modelCatalog.models : EMPTY_MODELS;
  // A failed first lookup is recoverable. Don't treat it as an empty,
  // successfully verified catalog or discard a saved model on failure.
  const sourceUnavailable =
    !refreshingSources &&
    !!resolvedAgentId &&
    failedSource === resolvedAgentId &&
    !availableModels.length &&
    !activeExternalEngine &&
    expert?.kind !== "managed";
  const modelsReady = !refreshingSources && !sourceUnavailable && catalogReady;
  const [activeModelRef, setActiveModelRef] = useState<string | null>(null);
  const [selectedModel, setSelectedModel] = useState<string | null>(null);
  const [preferredModel, setPreferredModel] = useState<string | null>(null);
  const [modelReasoning, setModelReasoning] = useState<
    Record<
      string,
      { mode: "auto" | "enabled" | "disabled"; effort?: string | null }
    >
  >({});
  const [reasoningMode, setReasoningMode] = useState<
    "auto" | "enabled" | "disabled"
  >("auto");
  const [reasoningEffort, setReasoningEffort] = useState<string | null>(null);
  const [conversationMode, setConversationMode] = useState<ConversationMode>(
    DEFAULT_CONVERSATION_MODE,
  );
  const [hitlPolicy, setHitlPolicy] = useState<HitlSessionPolicy>(
    DEFAULT_HITL_SESSION_POLICY,
  );
  const [sessionMode, setSessionMode] = useState("");
  const [conversationOverrides, setConversationOverrides] = useState<
    Record<
      string,
      {
        model: string | null;
        mode: "auto" | "enabled" | "disabled";
        effort: string | null;
      }
    >
  >({});

  useEffect(() => {
    composerTouchedRef.current = false;
    knowledgeCatalogRef.current = null;
    connectorCatalogRef.current = null;
    // Selections are remembered per expert (localStorage below); never carry
    // the previous expert's catalog or in-memory selection across the switch.
    setSelectedKnowledgeBaseIds([]);
    setSelectedConnectors([]);
    setChatKnowledgeBases(undefined);
    setChatConnectors([]);
  }, [resolvedAgentId]);

  useEffect(() => {
    if (isNewSession) composerTouchedRef.current = false;
  }, [isNewSession]);

  // The chat picker shows an explicit choice only: this thread's override, or
  // the expert's default model. Account preferred model is an auto-route
  // priority on the server and stays unselected here (Auto).
  useEffect(() => {
    const local = activeThreadId
      ? conversationOverrides[activeThreadId]
      : undefined;
    setSelectedModel(
      local ? local.model : stickyModel || expertDefaultModel || null,
    );
  }, [
    resolvedAgentId,
    activeThreadId,
    stickyModel,
    expertDefaultModel,
    conversationOverrides,
  ]);

  useEffect(() => {
    const defaults = selectedModel ? modelReasoning[selectedModel] : undefined;
    const capability = availableModels.find(
      (model) => `${model.provider_name}/${model.model}` === selectedModel,
    )?.reasoning_config;
    const local = activeThreadId
      ? conversationOverrides[activeThreadId]
      : undefined;
    setReasoningMode(
      local
        ? local.mode
        : stickyReasoningMode ||
            defaults?.mode ||
            capability?.default_mode ||
            "auto",
    );
    setReasoningEffort(
      local
        ? local.effort
        : stickyReasoningEffort ||
            defaults?.effort ||
            capability?.default_effort ||
            null,
    );
  }, [
    activeThreadId,
    selectedModel,
    stickyReasoningMode,
    stickyReasoningEffort,
    modelReasoning,
    availableModels,
    conversationOverrides,
  ]);

  useEffect(() => {
    setConversationMode(
      isNewSession
        ? expertDefaultMode
        : parseConversationMode(stickyConversationMode),
    );
  }, [isNewSession, stickyConversationMode, activeThreadId, expertDefaultMode]);

  useEffect(() => {
    setHitlPolicy(
      isNewSession
        ? smartAvailable
          ? { mode: "smart" }
          : expertYolo
          ? { mode: "allow_all" }
          : DEFAULT_HITL_SESSION_POLICY
        : parseHitlSessionPolicy(stickyHitlPolicy),
    );
  }, [
    isNewSession,
    stickyHitlPolicy,
    activeThreadId,
    expertYolo,
    smartAvailable,
  ]);

  const expertSessionMode =
    pinnedSessionMode ||
    (expertYolo
      ? sessionModes.find((mode) => isUnattendedSessionMode(mode.id))?.id ?? ""
      : "") ||
    sessionModes[0]?.id ||
    "";

  useEffect(() => {
    if (expert?.kind !== "managed") {
      setSessionMode("");
      return;
    }
    const sticky =
      !isNewSession && stickySessionMode ? stickySessionMode.trim() : "";
    setSessionMode(sticky || expertSessionMode);
  }, [
    expert?.kind,
    isNewSession,
    stickySessionMode,
    activeThreadId,
    expertSessionMode,
  ]);

  const manualRefresh = useRef<(() => Promise<void>) | null>(null);
  // Cache healthy engines briefly, but always check each expert's models.
  const modelEngineUntil = useRef(0);
  useEffect(() => {
    modelEngineUntil.current = 0;
  }, [currentUserId, isVisible, sourceAttempt]);

  useEffect(() => {
    setRefreshingSources(true);
    setActiveModelRef(null);
    if (!isVisible || !resolvedAgentId) return;
    let latestRequest = 0;
    let hint: AbortController;
    const refresh = (event?: Event | "manual") => {
      if (event) modelEngineUntil.current = 0;
      const request = ++latestRequest;
      hint?.abort();
      hint = new AbortController();
      // An external runner may allow chat even with an empty catalog.
      const loading = Promise.allSettled([
        providerApi.listResolvedModels(resolvedAgentId),
        Date.now() < modelEngineUntil.current ? null : executionEngineApi.get(),
      ]).then(([catalog, engine]) => {
        if (request !== latestRequest) return;
        // Failed queries cannot invalidate a saved thread model.
        if (catalog.status === "fulfilled") {
          setModelCatalog({ agentId: resolvedAgentId, models: catalog.value });
        }
        if (engine.status === "fulfilled" && engine.value) {
          setExecutionEngine(engine.value);
          if (
            currentUserId &&
            engine.value.ready &&
            engine.value.engine.kind === "model"
          )
            modelEngineUntil.current = Date.now() + 5000;
        }
        setFailedSource(
          catalog.status === "rejected" || engine.status === "rejected"
            ? resolvedAgentId
            : null,
        );
        setRefreshingSources(false);
        if (event === "manual" && catalog.status === "rejected")
          throw catalog.reason;
      });
      // A display hint for Auto must not delay sending or override another expert.
      void providerApi.getActiveModel(resolvedAgentId, hint.signal).then(
        (active) => {
          if (request === latestRequest)
            setActiveModelRef(activeModelToRef(active));
        },
        () => {
          if (request === latestRequest) setActiveModelRef(null);
        },
      );
      return loading;
    };
    manualRefresh.current = () => refresh("manual");
    void refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener(EXECUTION_ENGINE_CHANGED_EVENT, refresh);
    return () => {
      latestRequest++;
      hint.abort();
      manualRefresh.current = null;
      window.removeEventListener("focus", refresh);
      window.removeEventListener(EXECUTION_ENGINE_CHANGED_EVENT, refresh);
    };
  }, [resolvedAgentId, isVisible, sourceAttempt, currentUserId]);

  useEffect(() => {
    if (agentsLoading || openingPersonal) return;
    if (teamHost) {
      connectorCatalogRef.current = null;
      setSelectedConnectors([]);
      setChatConnectors([]);
      return;
    }
    let cancelled = false;
    const agentKey = resolvedAgentId ?? null;
    const applyConnectorOptions = (options: ChatConnectorOption[]) => {
      connectorCatalogRef.current = { agentId: agentKey, options };
      setChatConnectors((current) => (current === options ? current : options));
      const allowed = new Set(options.map((o) => o.mcp_server_name));
      const defaults = withDefaultOpenKnowledgeBases(
        options.filter((o) => o.default_open).map((o) => o.mcp_server_name),
        expertMcpServers ?? [],
      );
      setSelectedConnectors((prev) => {
        const next = resolveInitialConnectors({
          prev,
          saved: resolvedAgentId ? loadSavedConnectors(resolvedAgentId) : [],
          hasSaved: resolvedAgentId
            ? hasSavedConnectors(resolvedAgentId)
            : false,
          defaults,
          allowed,
          // Untouched selection is not a user choice. A refresh resolves
          // once before the expert row exists; that partial result must
          // not block expert / default-open picks when they arrive.
          ignorePrev: !composerTouchedRef.current,
          ignoreSaved: isNewSession,
          preferPrev: composerTouchedRef.current,
        });
        return sameIds(prev, next) ? prev : next;
      });
    };
    // Keep the chips that are already on screen. A new chat or a later
    // expert default updates the selection in place while the list refreshes.
    const cachedConnectors = connectorCatalogRef.current;
    if (cachedConnectors && cachedConnectors.agentId === agentKey) {
      applyConnectorOptions(cachedConnectors.options);
    }
    const loadConnectors = () => {
      void connectorsApi
        .listInstances(remoteBridge ? resolvedAgentId : undefined)
        .then((instances) => {
          if (cancelled) return;
          const options = (instances ?? [])
            .filter(
              (i) =>
                i.status === "active" &&
                i.has_credentials &&
                i.usable !== false,
            )
            .map((i) => ({
              mcp_server_name: i.mcp_server_name,
              label:
                !remoteBridge &&
                currentUserId !== null &&
                i.owner_user_id !== currentUserId
                  ? `${i.display_name} · ${
                      i.owner_display_name ||
                      i.owner_username ||
                      i.owner_user_id
                    }`
                  : i.display_name,
              kind: i.kind,
              avatar_icon: i.avatar_icon,
              avatar_url: i.avatar_url,
              default_open: remoteBridge
                ? i.default_open === true
                : i.default_open === true && i.owner_user_id === currentUserId,
            }));
          applyConnectorOptions(options);
        });
    };
    loadConnectors();
    const onFocus = () => loadConnectors();
    window.addEventListener("focus", onFocus);
    window.addEventListener(CONNECTORS_CHANGED_EVENT, loadConnectors);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(CONNECTORS_CHANGED_EVENT, loadConnectors);
    };
  }, [
    resolvedAgentId,
    currentUserId,
    isNewSession,
    expertMcpKey,
    teamHost,
    remoteBridge,
    agentsLoading,
    openingPersonal,
  ]);

  useEffect(() => {
    if (agentsLoading || openingPersonal) return;
    if (teamHost) {
      knowledgeCatalogRef.current = null;
      setSelectedKnowledgeBaseIds([]);
      setChatKnowledgeBases(undefined);
      return;
    }
    let cancelled = false;
    const pendingId = peekPendingAttachKnowledgeBaseId();
    const agentKey = resolvedAgentId ?? null;
    const applyKnowledgeBases = (
      bases: KnowledgeBase[],
      consumePending: boolean,
    ) => {
      knowledgeCatalogRef.current = { agentId: agentKey, bases };
      setChatKnowledgeBases((current) => (current === bases ? current : bases));
      const ownedDefaults = bases
        .filter(
          (base) =>
            base.default_open &&
            currentUserId != null &&
            base.owner_user_id === currentUserId,
        )
        .map((base) => base.id);
      const allowed = new Set(bases.map((base) => base.id));
      // Peer owner_user_id rarely matches local user id — for remote
      // experts, treat default_open flags on the peer list as usable.
      const bridgeDefaults = remoteBridge
        ? bases.filter((base) => base.default_open).map((base) => base.id)
        : ownedDefaults;
      const defaults = withDefaultOpenKnowledgeBases(
        bridgeDefaults,
        (expertKnowledgeBaseIds ?? []).filter((id) => allowed.has(id)),
      );
      setSelectedKnowledgeBaseIds((previous) => {
        const base = resolveInitialConnectors({
          // resolver is selection-generic (string ids)
          prev: previous,
          saved: resolvedAgentId
            ? loadSavedKnowledgeBaseIds(resolvedAgentId)
            : [],
          hasSaved: resolvedAgentId
            ? hasSavedKnowledgeBaseIds(resolvedAgentId)
            : false,
          defaults,
          allowed,
          ignorePrev: !composerTouchedRef.current,
          ignoreSaved: isNewSession,
          preferPrev: composerTouchedRef.current,
        });
        const next =
          pendingId && allowed.has(pendingId) && !base.includes(pendingId)
            ? [...base, pendingId]
            : base;
        return sameIds(previous, next) ? previous : next;
      });
      if (consumePending && pendingId) consumePendingAttachKnowledgeBaseId();
    };
    // Same expert: recompute chips from the list already on screen so a new
    // chat or a refreshed default does not blank the picker while the
    // request is in flight.
    const cachedKnowledge = knowledgeCatalogRef.current;
    if (cachedKnowledge && cachedKnowledge.agentId === agentKey) {
      applyKnowledgeBases(cachedKnowledge.bases, false);
    }

    const loadCapability = (): Promise<KnowledgeCapability> =>
      knowledgeBasesApi.getCapability(resolvedAgentId);
    const loadBases = (): Promise<KnowledgeBase[]> =>
      knowledgeBasesApi.list(resolvedAgentId);

    void loadCapability()
      .then((capability) => {
        if (cancelled) return;
        if (!capability.usable) {
          if (pendingId) consumePendingAttachKnowledgeBaseId();
          knowledgeCatalogRef.current = null;
          setChatKnowledgeBases(undefined);
          setSelectedKnowledgeBaseIds([]);
          return;
        }
        return loadBases().then((bases) => {
          if (cancelled) return;
          applyKnowledgeBases(bases, true);
        });
      })
      .catch(() => {
        if (cancelled) return;
        if (knowledgeCatalogRef.current?.agentId !== agentKey) {
          setChatKnowledgeBases(undefined);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    resolvedAgentId,
    currentUserId,
    isNewSession,
    expertKbKey,
    teamHost,
    remoteBridge,
    agentsLoading,
    openingPersonal,
  ]);

  useEffect(() => {
    if (!isVisible) return;
    let cancelled = false;
    void preferencesApi
      .get()
      .then((preferences) => {
        if (cancelled) return;
        setPreferredModel(preferences.preferred_model || null);
        setModelReasoning(preferences.model_reasoning || {});
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isVisible, currentUserId]);

  const handleConnectorsChange = useCallback(
    (names: string[]) => {
      if (teamHost) {
        setSelectedConnectors([]);
        return;
      }
      composerTouchedRef.current = true;
      setSelectedConnectors(names);
      if (resolvedAgentId) saveConnectors(resolvedAgentId, names);
    },
    [resolvedAgentId, teamHost],
  );

  const handleKnowledgeBaseIdsChange = useCallback(
    (ids: string[]) => {
      if (teamHost) {
        setSelectedKnowledgeBaseIds([]);
        return;
      }
      composerTouchedRef.current = true;
      setSelectedKnowledgeBaseIds(ids);
      if (resolvedAgentId) saveKnowledgeBaseIds(resolvedAgentId, ids);
    },
    [resolvedAgentId, teamHost],
  );

  const handleModelChange = useCallback(
    (model: string | null) => {
      setSelectedModel(model);
      const defaults = model ? modelReasoning[model] : undefined;
      const capability = availableModels.find(
        (item) => `${item.provider_name}/${item.model}` === model,
      )?.reasoning_config;
      const nextMode = defaults?.mode || capability?.default_mode || "auto";
      const nextEffort = defaults?.effort || capability?.default_effort || null;
      setReasoningMode(nextMode);
      setReasoningEffort(nextEffort);
      if (activeThreadId) {
        setConversationOverrides((current) => ({
          ...current,
          [activeThreadId]: {
            model,
            mode: nextMode,
            effort: nextEffort,
          },
        }));
      }
      if (
        persistThreadSettings &&
        resolvedAgentId &&
        activeThreadId &&
        !isPendingThread(activeThreadId)
      ) {
        void octopThreadsApi.patch(resolvedAgentId, activeThreadId, {
          model_ref: model,
          reasoning_mode: nextMode,
          reasoning_effort: nextEffort,
        });
      }
    },
    [
      activeThreadId,
      availableModels,
      modelReasoning,
      persistThreadSettings,
      resolvedAgentId,
    ],
  );

  // Clear a saved thread override that this catalog no longer contains, and
  // persist Auto so reopening the thread cannot restore that disabled model.
  // The expert's own default stays selected even when the viewer's catalog
  // omits it — shared and peer experts must still show that default.
  useEffect(() => {
    if (!modelsReady) return;
    const local = activeThreadId
      ? conversationOverrides[activeThreadId]
      : undefined;
    const override = local ? local.model : stickyModel || null;
    if (
      override &&
      override !== expertDefaultModel &&
      !availableModels.some(
        (item) => `${item.provider_name}/${item.model}` === override,
      )
    ) {
      handleModelChange(null);
    }
  }, [
    activeThreadId,
    stickyModel,
    expertDefaultModel,
    conversationOverrides,
    availableModels,
    modelsReady,
    handleModelChange,
  ]);

  const handleReasoningChange = useCallback(
    (mode: "auto" | "enabled" | "disabled", effort: string | null) => {
      setReasoningMode(mode);
      setReasoningEffort(effort);
      if (activeThreadId) {
        setConversationOverrides((current) => ({
          ...current,
          [activeThreadId]: {
            model: selectedModel,
            mode,
            effort,
          },
        }));
      }
      if (
        persistThreadSettings &&
        resolvedAgentId &&
        activeThreadId &&
        !isPendingThread(activeThreadId)
      ) {
        void octopThreadsApi.patch(resolvedAgentId, activeThreadId, {
          reasoning_mode: mode,
          reasoning_effort: effort,
        });
      }
    },
    [activeThreadId, persistThreadSettings, resolvedAgentId, selectedModel],
  );

  const {
    handleConversationModeChange,
    handleHitlPolicyChange,
    handleSessionModeChange,
  } = useComposerSessionPatchers({
    resolvedAgentId,
    activeThreadId,
    persistThreadSettings,
    setConversationMode,
    setHitlPolicy,
    setSessionMode,
  });

  return {
    selectedModel,
    setSelectedModel: handleModelChange,
    reasoningMode,
    reasoningEffort,
    handleReasoningChange,
    conversationMode,
    handleConversationModeChange,
    smartAvailable,
    hitlPolicy,
    handleHitlPolicyChange,
    sessionModes,
    sessionMode,
    handleSessionModeChange,
    selectedConnectors,
    selectedKnowledgeBaseIds,
    chatConnectors,
    chatKnowledgeBases,
    availableModels,
    refreshModels: async () => manualRefresh.current?.(),
    modelsReady,
    retrySources: sourceUnavailable
      ? () => setSourceAttempt((n) => n + 1)
      : null,
    activeModelRef: refreshingSources ? null : activeModelRef,
    activeExternalEngine:
      refreshingSources && !activeExternalEngine?.bound
        ? null
        : activeExternalEngine,
    preferredModel,
    setPreferredModel,
    handleConnectorsChange,
    handleKnowledgeBaseIdsChange,
  };
}
