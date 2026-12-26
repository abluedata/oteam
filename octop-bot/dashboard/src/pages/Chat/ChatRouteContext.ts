import { createContext, useCallback, useContext } from "react";
import { useNavigate, type NavigateOptions } from "react-router-dom";

export type ChatRouteParams = {
  agentId?: string;
  threadId?: string;
  groupId?: string;
};

export interface ChatPageProps {
  isVisible?: boolean;
  routeParams?: ChatRouteParams;
}

export interface EmbeddedMessageSlotMeta {
  id: string;
  role: string;
  content: string;
  msgPk?: number;
  isError?: boolean;
  isLatestAssistant?: boolean;
}

export const ChatRouteContext = createContext<{
  basePath: string;
  onBoundThreadMissing?: () => void;
  onThreadChange?: (threadId?: string) => void;
  recipient?: { id: string; name: string };
  isChief?: boolean;
  subscribeTurnJump?: (
    threadId: string,
    jump: (messageId: string) => void,
  ) => () => void;
  openSide?: (question: string) => void;
  openReference?: (insert: (text: string) => void) => void;
  renderAvatar?: (
    agentId: string | null | undefined,
    size: number,
    working: boolean,
  ) => React.ReactNode;
  renderMessageBadge?: (msg: EmbeddedMessageSlotMeta) => React.ReactNode;
  renderMessageActions?: (msg: EmbeddedMessageSlotMeta) => React.ReactNode;
  renderMessageFooter?: (msg: EmbeddedMessageSlotMeta) => React.ReactNode;
  onOpenNewTask?: () => void;
} | null>(null);

export const useEmbeddedChat = () => useContext(ChatRouteContext);

export const ChatMessageActionsContext = createContext<{
  renderMessageActions?: (msg: EmbeddedMessageSlotMeta) => React.ReactNode;
} | null>(null);

export const useChatMessageActions = () =>
  useContext(ChatMessageActionsContext);

export const QuoteMessageContext = createContext<
  ((quote: string) => void) | null
>(null);

/** Keep existing thread actions inside the workspace that mounted the chat. */
export function useChatNavigate() {
  const navigate = useNavigate();
  const host = useEmbeddedChat();
  const basePath = host?.basePath ?? "/chat";
  const onThreadChange = host?.onThreadChange;
  const recipient = host?.recipient?.id;
  return useCallback(
    (to: string, options?: NavigateOptions) => {
      if (onThreadChange && recipient && to.startsWith("/chat/")) {
        const [, , agent, thread] = to.split(/[/?#]/);
        if (agent === recipient || agent === encodeURIComponent(recipient)) {
          return onThreadChange(thread || undefined);
        }
      }
      return navigate(
        to.startsWith("/chat/") ? basePath + to.slice(5) : to,
        options,
      );
    },
    [navigate, basePath, onThreadChange, recipient],
  );
}
