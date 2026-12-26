import { useMemo } from "react";
import type {
  LocalSessionEngineInfo as Engine,
  LocalSessionProvider as Provider,
  LocalSessionSummary,
  LocalSessionMessage,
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
  messages?: LocalSessionMessage[],
  detected?: LocalSessionSummary,
) {
  const { prefs, preferred, visible } = useSessionAgentPreferences(engines);
  const choice = sessionDraftStore.get(bucket);
  const switchable = useMemo(() => {
    if (!session) return visible;
    const list = visible.filter((e) => e.provider !== "oteam");
    const current = engines.find((e) => e.provider === session.provider);
    if (
      current &&
      current.provider !== "oteam" &&
      !list.some((e) => e.provider === current.provider)
    ) {
      return [current, ...list];
    }
    return list;
  }, [engines, session, visible]);
  const selected = session
    ? switchable.find((e) => e.provider === choice?.provider && canStart(e))
    : visible.find((e) => e.provider === choice?.provider && canStart(e)) ??
      preferred;
  const provider = session
    ? selected?.provider ?? session.provider
    : selected?.provider ?? visible[0]?.provider ?? "oteam";
  const sameAsSession = Boolean(session && provider === session.provider);
  const engine = engines.find((e) => e.provider === provider) ?? null;
  const applies = !choice?.provider || choice.provider === provider;
  const availableModels = useMemo(() => modelOptions(engine), [engine]);
  const current = detected?.provider === provider ? detected : undefined;
  const history = useMemo(() => {
    if (!session || sameAsSession || !messages) return;
    let model: string | undefined;
    let effort: string | undefined;
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      if (msg.role !== "assistant" || msg.provider !== provider) continue;
      const name = cleanModelName(msg.model);
      if (!model && availableModels.includes(name)) model = name;
      if (!effort && msg.effort && engine?.efforts.includes(msg.effort))
        effort = msg.effort;
      if (model && effort) break;
    }
    return { model, effort };
  }, [session, sameAsSession, messages, provider, availableModels, engine]);
  const model = history?.model ?? prefs.models[provider];
  const effort = history?.effort ?? prefs.efforts[provider];
  const modelDefault =
    !sameAsSession && model && availableModels.includes(model)
      ? model
      : cleanModelName(engine?.default_model);
  const effortDefault =
    !sameAsSession && effort && engine?.efforts.includes(effort) ? effort : "";
  const selectedModel = applies ? choice?.model : undefined;
  const selectedEffort = applies ? choice?.effort : undefined;
  const change = (patch: Partial<SessionDraftSnapshot>) => {
    persist(
      applies ? patch : { model: undefined, effort: undefined, ...patch },
    );
  };
  return {
    activeProvider: provider,
    activeEngineInfo: engine,
    visible: switchable,
    selectedModel:
      !sameAsSession &&
      selectedModel &&
      !availableModels.includes(selectedModel)
        ? modelDefault
        : selectedModel ??
          (sameAsSession
            ? cleanModelName(session?.model) ||
              cleanModelName(current?.model) ||
              modelDefault
            : modelDefault),
    selectedEffort:
      !sameAsSession &&
      selectedEffort &&
      !engine?.efforts.includes(selectedEffort)
        ? effortDefault
        : selectedEffort ??
          (sameAsSession
            ? session?.effort || current?.effort || effortDefault
            : effortDefault),
    handleProviderChange: (id: Provider) =>
      change({ provider: id, model: undefined, effort: undefined }),
    handleModelChange: (value: string) =>
      change({
        provider,
        model: value,
        ...(provider === "pi" ? { effort: "" } : {}),
      }),
    handleEffortChange: (value: string) => change({ provider, effort: value }),
  };
}
