import { useEffect, useState } from "react";
import { providerApi } from "../api/modules/provider";
import { executionEngineApi } from "../api/modules/executionEngine";
import { request } from "../api/request";
import { isAgentResolvableStorageKind } from "../pages/Admin/Storage/useStorageBackends";
import type { ModelPickerOption } from "../utils/modelOptions";
import { isBridgeAgentId } from "../utils/remoteExpert";

export interface AgentStorageBackend {
  id: number;
  name: string;
  kind: string;
  enabled: boolean;
  bucket?: string | null;
}

export interface AgentFormResources {
  models: ModelPickerOption[];
  modelsLoading: boolean;
  externalDefault: string;
  modelLookupFailed: boolean;
  retryModels: () => void;
  backends: AgentStorageBackend[];
  backendsLoading: boolean;
}

/**
 * Load resolved models + enabled storage backends for agent create/edit drawers.
 * Pass a Bridge shadow ``agentId`` so model lists hop to the peer.
 */
export function useAgentFormResources(
  enabled: boolean,
  agentId?: string | null,
  ordinaryCreate = false,
): AgentFormResources {
  const [models, setModels] = useState<ModelPickerOption[]>([]);
  const [modelsLoading, setModelsLoading] = useState(enabled);
  const [modelLookupFailed, setModelLookupFailed] = useState(false);
  const [externalDefault, setExternalDefault] = useState("");
  const [attempt, retry] = useState(0);
  const [backends, setBackends] = useState<AgentStorageBackend[]>([]);
  const [backendsLoading, setBackendsLoading] = useState(false);

  useEffect(() => {
    setModels([]);
    setModelLookupFailed(false);
    setExternalDefault("");
    setModelsLoading(enabled);
    if (!enabled) return;
    let cancelled = false;
    // Only ordinary local experts inherit the host's active runner. Teams and
    // Bridge agents have their own model-selection rules.
    const inherit = ordinaryCreate && !agentId;
    void Promise.allSettled([
      providerApi.listResolvedModels(agentId),
      inherit ? executionEngineApi.get() : Promise.resolve(null),
    ]).then(([providers, engine]) => {
      if (cancelled) return;
      if (providers.status === "fulfilled") setModels(providers.value);
      if (engine.status === "fulfilled") {
        const info = engine.value;
        if (
          info?.policy_allowed &&
          info.ready &&
          info.engine.kind === "external_agent" &&
          info.engine.runner
        ) {
          setExternalDefault(info.label || info.engine.runner);
        }
      }
      setModelLookupFailed(
        providers.status === "rejected" || engine.status === "rejected",
      );
      setModelsLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, agentId, ordinaryCreate, attempt]);

  useEffect(() => {
    if (!enabled) {
      setBackends([]);
      return;
    }
    let cancelled = false;
    setBackendsLoading(true);

    // Storage backends are not in the Bridge tunnel allowlist.
    if (isBridgeAgentId(agentId)) {
      setBackends([]);
      setBackendsLoading(false);
    } else {
      void request<AgentStorageBackend[]>("/storage-backends")
        .then((data) => {
          if (!cancelled) {
            setBackends(
              data.filter(
                (b) => b.enabled && isAgentResolvableStorageKind(b.kind),
              ),
            );
          }
        })
        .catch(() => {
          if (!cancelled) setBackends([]);
        })
        .finally(() => {
          if (!cancelled) setBackendsLoading(false);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [enabled, agentId]);

  return {
    models,
    modelsLoading,
    modelLookupFailed,
    externalDefault,
    retryModels: () => retry((i) => i + 1),
    backends,
    backendsLoading,
  };
}
