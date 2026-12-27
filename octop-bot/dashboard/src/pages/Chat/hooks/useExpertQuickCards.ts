import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { agentChatApi } from "../../../api/modules/agentChat";
import type { OctopAgent } from "../../../context/AgentContext";
import { pickLocale, type LocalizedText } from "../../../utils/localizedText";
import type { WelcomeQuickCard } from "../components/WelcomeScreen";

interface WelcomePromptDto {
  title: LocalizedText;
  description: LocalizedText;
  prompt: LocalizedText;
  color?: string;
  icon_name?: string | null;
  expert?: string;
}

function mapQuickPrompts(
  prompts: WelcomePromptDto[] | undefined,
  locale: "zh" | "en",
): WelcomeQuickCard[] {
  return (prompts ?? []).map((p) => ({
    title: pickLocale(p.title, locale),
    description: pickLocale(p.description, locale),
    prompt: pickLocale(p.prompt, locale),
    color: p.color || "#e8f4ff",
    icon_name: p.icon_name ?? null,
    expertName: p.expert?.trim() || undefined,
  }));
}

const emptyWelcome = {
  quickCards: [] as WelcomeQuickCard[],
  welcomeSuffix: null,
};

export function useExpertChatWelcome(agent: OctopAgent | null): {
  quickCards: WelcomeQuickCard[];
  welcomeSuffix: string | null;
} {
  const { i18n } = useTranslation();
  const agentId = agent?.agent_id;
  const locale = i18n.language.startsWith("zh") ? "zh" : "en";
  const [welcome, setWelcome] = useState<{
    agentId: string;
    locale: string;
    quickCards: WelcomeQuickCard[];
    welcomeSuffix: string | null;
  } | null>(null);

  useEffect(() => {
    if (!agentId) return;
    let cancelled = false;
    void agentChatApi
      .welcome(agentId)
      .then((data) => {
        if (!cancelled)
          setWelcome({
            agentId,
            locale,
            quickCards: mapQuickPrompts(data.quick_prompts, locale),
            welcomeSuffix:
              pickLocale(data.welcome_message, locale, {
                crossFallback: false,
              }) || null,
          });
      })
      .catch(() => {
        if (!cancelled) setWelcome(null);
      });

    return () => {
      cancelled = true;
    };
  }, [agentId, locale]);

  return welcome && welcome.agentId === agentId && welcome.locale === locale
    ? welcome
    : emptyWelcome;
}
