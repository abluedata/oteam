import { useMemo, useState, useEffect } from "react";
import type {
  LocalSessionEngineInfo as Engine,
  LocalSessionProvider as Provider,
} from "../../api/modules/localSessions";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { cleanModelName } from "./SessionProviderBadge";

export interface AgentPreferences {
  primary?: Provider;
  order: Provider[];
  hidden: Provider[];
  models: Partial<Record<Provider, string>>;
  efforts: Partial<Record<Provider, string>>;
}

export const emptyPreferences: AgentPreferences = {
  order: [],
  hidden: [],
  models: {},
  efforts: {},
};

export function canStart(engine: Engine) {
  return engine.available && engine.can_create;
}

export function modelOptions(engine?: Engine | null) {
  return [
    ...new Set(
      [...(engine?.models ?? []), engine?.default_model]
        .map(cleanModelName)
        .filter(Boolean),
    ),
  ];
}

export function sessionAgents(engines: Engine[], prefs: AgentPreferences) {
  const rank = (e: Engine) =>
    prefs.order.includes(e.provider)
      ? prefs.order.indexOf(e.provider)
      : Infinity;
  const ordered = [...engines].sort((a, b) => rank(a) - rank(b));
  const enabled = ordered.filter(canStart);
  const preferred =
    enabled.find((e) => e.provider === prefs.primary) ??
    enabled.find((e) => !prefs.hidden.includes(e.provider)) ??
    enabled[0];
  // Keep a usable choice if the only previously visible CLI disappeared.
  const visible = ordered.filter(
    (e) => e === preferred || !prefs.hidden.includes(e.provider),
  );
  return { ordered, preferred, visible };
}

function readPreferences(key: string): AgentPreferences {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      Array.isArray(raw?.order) &&
      Array.isArray(raw?.hidden) &&
      raw.models &&
      raw.efforts
    )
      return raw;
  } catch {
    /* A corrupt entry should not prevent opening a conversation. */
  }
  return emptyPreferences;
}

const eventName = "oteam-session-agent-settings";

export function useSessionAgentPreferences(engines: Engine[]) {
  const user = useCurrentUser();
  const key = "oteam.session-agents.v1." + (user?.id ?? "local");
  const [prefs, setPrefs] = useState(() => readPreferences(key));
  useEffect(() => {
    const sync = () => setPrefs(readPreferences(key));
    sync();
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || !event.key) sync();
    };
    window.addEventListener(eventName, sync);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(eventName, sync);
      window.removeEventListener("storage", onStorage);
    };
  }, [key]);
  const catalog = useMemo(
    () => sessionAgents(engines, prefs),
    [engines, prefs],
  );
  const save = (next: AgentPreferences) => {
    localStorage.setItem(key, JSON.stringify(next));
    window.dispatchEvent(new Event(eventName));
  };
  return { prefs, save, ...catalog };
}
