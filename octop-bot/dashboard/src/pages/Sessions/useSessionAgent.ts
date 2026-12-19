import { useCallback, useState, useEffect, useReducer, useMemo } from "react";
import type {
  LocalSessionEngineInfo as Engine,
  LocalSessionProvider as Provider,
  LocalSessionSummary,
} from "../../api/modules/localSessions";
import { sessionDraftStore, type SessionDraftSnapshot } from "./NewSessionHero";
import { cleanModelName } from "./SessionProviderBadge";
import {
  useSessionAgentPreferences,
  canStart,
  modelOptions,
} from "./sessionAgentPreferences";

export function useSessionAgent(
  engines: Engine[],
  session: LocalSessionSummary | null,
  bucket: string,
  persist: (patch: Partial<SessionDraftSnapshot>) => void,
) {
  const { prefs, preferred, visible } = useSessionAgentPreferences(engines);
  const choice = sessionDraftStore.get(bucket);
  const [, invalidate] = useReducer((state: number) => state + 1, 0);
  const [detected, setDetected] = useState<{ model?: string; effort?: string }>(
    {},
  );
  useEffect(() => {
    setDetected({});
  }, [bucket]);
  const selected =
    visible.find((e) => e.provider === choice?.provider && canStart(e)) ??
    preferred;
  const provider =
    session?.provider ?? selected?.provider ?? visible[0]?.provider ?? "oteam";
  const engine = engines.find((e) => e.provider === provider) ?? null;
  const applies =
    !!session || !choice?.provider || choice.provider === provider;
  const availableModels = useMemo(() => modelOptions(engine), [engine]);
  const model = prefs.models[provider];
  const effort = prefs.efforts[provider];
  const modelDefault =
    !session && model && availableModels.includes(model)
      ? model
      : cleanModelName(engine?.default_model);
  const effortDefault =
    !session && effort && engine?.efforts.includes(effort) ? effort : "";
  const selectedModel = applies ? choice?.model : undefined;
  const selectedEffort = applies ? choice?.effort : undefined;
  const change = (patch: Partial<SessionDraftSnapshot>) => {
    persist(
      applies ? patch : { model: undefined, effort: undefined, ...patch },
    );
    invalidate();
  };
  return {
    activeProvider: provider,
    activeEngineInfo: engine,
    visible,
    selectedModel:
      !session && selectedModel && !availableModels.includes(selectedModel)
        ? modelDefault
        : selectedModel ??
          (cleanModelName(session?.model) || detected.model || modelDefault),
    selectedEffort:
      !session && selectedEffort && !engine?.efforts.includes(selectedEffort)
        ? effortDefault
        : selectedEffort ??
          (session?.effort || detected.effort || effortDefault),
    handleProviderChange: (id: Provider) =>
      change({ provider: id, model: undefined, effort: undefined }),
    handleModelChange: (value: string) => change({ provider, model: value }),
    handleEffortChange: (value: string) => change({ provider, effort: value }),
    handleDetectedModel: useCallback(
      (value: string) =>
        setDetected((prev) =>
          prev.model === value ? prev : { ...prev, model: value },
        ),
      [],
    ),
    handleDetectedEffort: useCallback(
      (value: string) =>
        setDetected((prev) =>
          prev.effort === value ? prev : { ...prev, effort: value },
        ),
      [],
    ),
  };
}
