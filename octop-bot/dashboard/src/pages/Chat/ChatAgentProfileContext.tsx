import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { useEmbeddedChat } from "./ChatRouteContext";
import {
  octopBotApi,
  type WorkspaceBot,
} from "../../api/modules/octopBot/botWorkspace";

interface ChatAgentProfileContextValue {
  openAgentProfile: (agentId?: string) => void;
  canOpen: boolean;
  isTeam: boolean;
  appearanceBots: ReadonlyMap<string, WorkspaceBot>;
}

const ChatAgentProfileContext =
  createContext<ChatAgentProfileContextValue | null>(null);

export function ChatAgentProfileProvider({
  canOpen,
  onOpen,
  isTeam = false,
  appearanceAgentId: requestedAppearanceId,
  children,
}: {
  canOpen: boolean;
  onOpen: (agentId?: string) => void;
  isTeam?: boolean;
  appearanceAgentId?: string | null;
  children: ReactNode;
}) {
  const embedded = useEmbeddedChat();
  const appearanceAgentId = !embedded && canOpen ? requestedAppearanceId : null;
  const [appearances, setAppearances] = useState<{
    owner: string;
    bots: WorkspaceBot[];
  } | null>(null);
  useEffect(() => {
    if (!appearanceAgentId) return;
    let current = true;
    void octopBotApi.workspace().then(
      ({ bots }) => {
        if (current) setAppearances({ owner: appearanceAgentId, bots });
      },
      () => {
        if (current) setAppearances(null);
      },
    );
    return () => {
      current = false;
    };
  }, [appearanceAgentId]);
  const appearanceBots = useMemo(
    () =>
      new Map(
        (appearances?.owner === appearanceAgentId
          ? appearances?.bots ?? []
          : []
        ).map((bot) => [bot.agent_id, bot]),
      ),
    [appearanceAgentId, appearances],
  );
  const value = useMemo(
    () => ({
      canOpen,
      isTeam,
      appearanceBots,
      openAgentProfile: onOpen,
    }),
    [appearanceBots, canOpen, isTeam, onOpen],
  );
  return (
    <ChatAgentProfileContext.Provider value={value}>
      {children}
    </ChatAgentProfileContext.Provider>
  );
}

export function useChatAgentProfile(): ChatAgentProfileContextValue | null {
  return useContext(ChatAgentProfileContext);
}
