import { useSessionVisible } from "./sessionVisibility";
import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { ArrowUpRight, ChevronRight, MessageSquareText } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useAgent } from "../../context/AgentContext";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useHorizontalResize } from "../../hooks/useHorizontalResize";
import { navAllowed } from "../../utils/permissions";
import ChatPage from "../Chat";
import { ChatRouteContext } from "../Chat/ChatRouteContext";
import styles from "./SessionAssistantDock.module.less";

import tabStyles from "./Sessions.module.less";

const AssistantToggle = createContext<ReactNode>(null);
export function SessionAssistantButton() {
  return useContext(AssistantToggle);
}

export function SessionAssistantDock({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const { t } = useTranslation();
  const user = useCurrentUser();
  const { agents } = useAgent();
  const chief = agents.find((agent) => agent.is_main);
  const enabled = chief && navAllowed(user, "chat");
  const title = t("sessions.assistantTitle");
  const toggle = enabled ? (
    <button
      type="button"
      className={tabStyles.iconBtn}
      title={title}
      aria-label={title}
      aria-expanded={open}
      onClick={() => {
        setMounted(true);
        setOpen((v) => !v);
      }}
    >
      <MessageSquareText size={14} />
    </button>
  ) : null;
  return (
    <AssistantToggle.Provider value={toggle}>
      {children}
      {enabled && mounted && (
        <Dock
          key={chief.agent_id}
          agentId={chief.agent_id}
          name={chief.name}
          open={open}
          onClose={() => setOpen(false)}
        />
      )}
    </AssistantToggle.Provider>
  );
}

function Dock({
  agentId,
  name,
  open,
  onClose,
}: {
  agentId: string;
  name: string;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const visible = useSessionVisible();
  const [threadId, setThreadId] = useState<string>();
  const { size, onResizeStart } = useHorizontalResize({
    min: 340,
    max: 720,
    defaultSize: 410,
    side: "right",
    storageKey: "oteam:sessions:assistant-width",
  });
  const host = useMemo(
    () => ({
      basePath: "/chat",
      recipient: { id: agentId, name },
      isChief: true,
      onThreadChange: setThreadId,
    }),
    [agentId, name],
  );
  const title = t("sessions.assistantTitle");
  const fullChat =
    "/chat/" +
    encodeURIComponent(agentId) +
    (threadId ? "/" + encodeURIComponent(threadId) : "");
  return (
    <>
      {open && (
        <div
          className={styles.resize}
          onPointerDown={onResizeStart}
          title={t("sessions.assistantResize")}
        />
      )}

      <aside
        className={styles.panel}
        aria-label={title}
        hidden={!open}
        style={{ width: size }}
      >
        <header className={styles.header}>
          <button
            type="button"
            aria-label={t("common.close")}
            title={t("common.close")}
            onClick={onClose}
          >
            <ChevronRight size={17} />
          </button>
          <strong>{title}</strong>
          <Link
            to={fullChat}
            aria-label={t("sessions.assistantExpand")}
            title={t("sessions.assistantExpand")}
          >
            <ArrowUpRight size={17} />
          </Link>
        </header>
        <div className={styles.body}>
          <ChatRouteContext.Provider value={host}>
            <ChatPage
              isVisible={visible && open}
              routeParams={{ agentId, threadId }}
            />
          </ChatRouteContext.Provider>
        </div>
      </aside>
    </>
  );
}
