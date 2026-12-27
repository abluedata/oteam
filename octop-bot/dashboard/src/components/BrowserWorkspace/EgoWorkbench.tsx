import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Spin } from "antd";
import { useTranslation } from "react-i18next";
import { useAgent } from "../../context/AgentContext";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useEgoBrowser } from "../../hooks/useEgoBrowser";
import AgentSelector from "../AgentSelector";
import EgoViewport, { useCatalog } from "./EgoViewport";
import EgoManager from "./EgoManager";
import { BoundBrowserChat } from "./BoundBrowserChat";
import styles from "./EgoViewport.module.less";

export function EgoSettingsEntry({
  visible,
  open,
}: {
  visible: boolean;
  open: () => void;
}) {
  const { activeAgentId } = useAgent();
  // Empty thread explicitly requests capability detection without a binding.
  const { available } = useEgoBrowser(activeAgentId, "", visible);
  return available ? (
    <Button size="small" style={{ alignSelf: "flex-end" }} onClick={open}>
      ego-lite
    </Button>
  ) : null;
}

export function EgoSettings() {
  const { activeAgentId } = useAgent();
  const [selected, choose] = useState<string>();
  const agent = selected || activeAgentId || "";
  return (
    <div className={styles.row}>
      <AgentSelector variant="select" value={agent} onChange={choose} />
      {agent && <SettingsButton key={agent} agent={agent} />}
    </div>
  );
}
function SettingsButton({ agent }: { agent: string }) {
  const { t } = useTranslation();
  const { available, failed, denied } = useEgoBrowser(agent, "", true);
  const { catalog, error, refresh } = useCatalog(available ? agent : "");
  const [open, set] = useState(false);
  if (!available)
    return available === undefined ? (
      <Spin />
    ) : (
      <Alert
        type="warning"
        message={t(denied ? "ego.deny" : failed ? "ego.failed" : "ego.offline")}
      />
    );
  return (
    <>
      <Button
        onClick={() => {
          refresh();
          set(true);
        }}
      >
        {t("ego.manage")}
      </Button>
      {open &&
        (catalog ? (
          <EgoManager
            agent={agent}
            catalog={catalog}
            refresh={refresh}
            close={() => set(false)}
          />
        ) : error ? (
          <Alert type="warning" message={error} />
        ) : (
          <Spin />
        ))}
    </>
  );
}
export default function EgoWorkbench({
  agent,
  thread,
  initialSession,
}: {
  agent: string;
  thread: string;
  initialSession?: string;
}) {
  const browser = useEgoBrowser(
    agent,
    thread,
    true,
    undefined,
    false,
    initialSession,
  );
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const [chat, setChat] = useState(false);
  const navigate = useNavigate();
  // Query parameters are hints only. A matching server binding authorizes the view.
  if (!browser.session)
    return (
      <div className={styles.panel}>
        <div className={styles.row}>
          <Button onClick={() => navigate("/workbench/browser")}>
            {t("ego.builtin")}
          </Button>
          <Button onClick={browser.refresh}>{t("ego.refresh")}</Button>
        </div>
        {browser.available === undefined ? (
          <Spin />
        ) : (
          <Alert
            type="warning"
            message={t(
              browser.denied
                ? "ego.deny"
                : browser.failed
                ? "ego.failed"
                : browser.available
                ? "ego.state.ended"
                : "ego.offline",
            )}
          />
        )}
      </div>
    );
  return (
    <div className={styles.panel}>
      <div className={styles.row}>
        <Button
          onClick={() =>
            navigate(
              "/chat/" +
                encodeURIComponent(agent) +
                "/" +
                encodeURIComponent(thread),
            )
          }
        >
          {t("ego.back")}
        </Button>
        <Button onClick={() => navigate("/workbench/browser")}>
          {t("ego.builtin")}
        </Button>
        {mobile && (
          <Button onClick={() => setChat(!chat)}>
            {t(chat ? "ego.screen" : "ego.chat")}
          </Button>
        )}
      </div>
      <div className={styles.layout}>
        {(!mobile || !chat) && browser.scope && (
          <EgoViewport key={browser.scope} browser={browser} expanded />
        )}
        {(!mobile || chat) && browser.session && (
          <aside className={styles.conversation}>
            <BoundBrowserChat
              key={browser.session.session_id}
              agent={browser.session.agent_id}
              thread={browser.session.thread_id}
            />
          </aside>
        )}
      </div>
    </div>
  );
}
