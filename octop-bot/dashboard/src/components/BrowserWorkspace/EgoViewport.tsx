import { useEffect, useRef, useState } from "react";
import { Alert, Button, Select, Spin, Tag } from "antd";
import { useTranslation } from "react-i18next";
import {
  egoApi,
  type Catalog,
  type Control,
  type EgoSession,
  type EgoTarget,
} from "../../api/modules/egoBrowser";
import type { EgoBrowser } from "../../hooks/useEgoBrowser";
import { useChatNavigate } from "../../pages/Chat/ChatRouteContext";
import { getSnapshot } from "../../pages/Chat/hooks/chatStore";
import { useSendMessage } from "../../pages/Chat/hooks/useSendMessage";
import { hasPendingHitl } from "../../pages/Chat/utils/pendingHitl";
import EgoScreen from "./EgoScreen";
import EgoManager from "./EgoManager";
import EgoHandoff from "./EgoHandoff";
import styles from "./EgoViewport.module.less";

export function useCatalog(agent: string) {
  const [result, set] = useState<{ agent: string; catalog: Catalog }>();
  const [error, setError] = useState("");
  const [count, bump] = useState(0);
  useEffect(() => {
    if (!agent) return;
    let active = true;
    egoApi
      .catalog(agent)
      .then((c) => {
        if (active) {
          set({ agent, catalog: c });
          setError("");
        }
      })
      .catch((e) => {
        if (active) {
          set(undefined);
          setError(String(e));
        }
      });
    return () => {
      active = false;
    };
  }, [agent, count]);
  return {
    catalog: result?.agent === agent ? result.catalog : undefined,
    error,
    refresh: () => bump((n) => n + 1),
  };
}

export default function EgoViewport({
  browser,
  expanded = false,
}: {
  browser: EgoBrowser;
  expanded?: boolean;
}) {
  const { agent, thread, session: s, available, refresh } = browser;
  const { t } = useTranslation();
  const navigate = useChatNavigate();
  const send = useSendMessage();
  const actor = s?.agent_id ?? agent;
  const {
    catalog,
    error,
    refresh: reload,
  } = useCatalog(available || (browser.failed && !browser.denied) ? actor : "");
  const [manager, setManager] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [issue, setIssue] = useState("");
  const [filled, setFilled] = useState("");
  const [fullscreen, expand] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const change = () => expand(document.fullscreenElement === root.current);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);
  async function run(fn: () => Promise<unknown>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setIssue("");
    setFilled("");
    try {
      await fn();
    } catch (err) {
      setIssue(String(err));
    } finally {
      lock.current = false;
      setBusy(false);
      refresh();
    }
  }
  const control = (action: Control) =>
    s && void run(() => egoApi.control(s, action));
  function continueTask(next: EgoSession, text: string) {
    const current = getSnapshot(next.thread_id);
    if (
      !next.can_continue ||
      current.isStreaming ||
      current.pendingPlanPath ||
      hasPendingHitl(current.messages) ||
      next.state !== "ready" ||
      next.access !== "control"
    ) {
      setIssue(t("ego.notContinued"));
      return;
    }
    send(text, "", next.agent_id, undefined, next.thread_id);
  }
  const resume = (action: "show" | "release") =>
    s &&
    void run(async () => {
      const next = await egoApi.control(s, action);
      if (
        !root.current ||
        next.session_id !== s.session_id ||
        next.agent_id !== s.agent_id ||
        next.thread_id !== s.thread_id ||
        next.control_epoch <= s.control_epoch
      )
        return;
      continueTask(next, t("ego.resumeTask"));
    });
  const handoff = (target: EgoTarget, text: string) =>
    s &&
    void run(async () => {
      const next = await egoApi.handoff(s, target);
      if (
        !root.current ||
        next.agent_id !== target.agent_id ||
        !next.thread_id ||
        next.thread_id === s.thread_id ||
        next.session_id === s.session_id ||
        next.page_id !== s.page_id
      )
        return;
      continueTask(next, text);
      navigate(
        "/chat/" +
          encodeURIComponent(next.agent_id) +
          "/" +
          encodeURIComponent(next.thread_id),
      );
    });
  const authorized = catalog?.pages.some((p) => p.access === "control");
  return (
    <div ref={root} className={styles.panel}>
      <div className={styles.row}>
        <strong>ego-lite</strong>
        <Button
          size="small"
          onClick={() => {
            refresh();
            reload();
          }}
        >
          {t("ego.refresh")}
        </Button>
        {document.fullscreenEnabled && (
          <Button
            size="small"
            onClick={() =>
              void (
                fullscreen
                  ? document.exitFullscreen()
                  : root.current?.requestFullscreen()
              )?.catch((e) => setIssue(String(e)))
            }
          >
            {t(fullscreen ? "ego.shrink" : "ego.full")}
          </Button>
        )}
        {available && (
          <Button
            disabled={!catalog}
            onClick={() => {
              reload();
              setManager(actor);
            }}
          >
            {t("ego.manage")}
          </Button>
        )}
        {s && !expanded && (
          <Button
            size="small"
            onClick={() =>
              navigate(
                "/workbench/browser?" +
                  new URLSearchParams({
                    engine: "ego-lite",
                    agent,
                    thread,
                    session: s.session_id,
                  }),
              )
            }
          >
            {t("ego.expand")}
          </Button>
        )}
      </div>
      {s && browser.sessions?.length > 1 && (
        <Select
          aria-label={t("ego.switchTask")}
          className={styles.switcher}
          value={s.session_id}
          disabled={busy}
          onChange={browser.select}
          options={browser.sessions.map((task) => ({
            value: task.session_id,
            label: [
              task.agent_name ?? task.agent_id,
              task.name,
              t("ego.state." + task.state),
            ].join(" · "),
          }))}
        />
      )}
      {(error || issue) && <Alert type="warning" message={issue || error} />}
      {available === undefined ? (
        <Spin />
      ) : !s && catalog?.setup_issue ? (
        <Alert type="warning" message={t("ego." + catalog.setup_issue)} />
      ) : !available ? (
        <Alert
          type="warning"
          message={t(
            browser.denied
              ? "ego.deny"
              : browser.failed
              ? "ego.failed"
              : "ego.offline",
          )}
        />
      ) : !s ? (
        catalog && (
          <Alert
            type="info"
            message={t(
              catalog.coordinator
                ? "ego.coordinator"
                : authorized
                ? "ego.waiting"
                : "ego.noPage",
            )}
          />
        )
      ) : (
        <>
          <div className={styles.row}>
            {s.agent_name && <Tag>{s.agent_name}</Tag>}
            <strong>{s.name}</strong>
            {s.resource && <span>{s.resource}</span>}
            <Tag color={s.state === "ready" ? "blue" : "orange"}>
              {t("ego.state." + s.state)}
            </Tag>
            {s.access === "view" ? (
              <Tag>{t("ego.view")}</Tag>
            ) : s.state === "manual" ? (
              <Button
                type="primary"
                disabled={busy}
                onClick={() => control("release")}
              >
                {t("ego.release")}
              </Button>
            ) : (
              <Button disabled={busy} onClick={() => control("take")}>
                {t("ego.take")}
              </Button>
            )}
            {s.state === "manual" &&
              s.access === "control" &&
              s.can_continue && (
                <Button disabled={busy} onClick={() => resume("release")}>
                  {t("ego.releaseContinue")}
                </Button>
              )}
            {s.state === "ready" && s.access === "control" && s.can_handoff && (
              <EgoHandoff
                key={s.session_id + s.control_epoch}
                session={s}
                busy={busy}
                transfer={handoff}
              />
            )}
          </div>
          {s.state === "ready" ? (
            <EgoScreen
              key={s.session_id + s.control_epoch}
              session={s}
              busy={busy}
            />
          ) : (
            <div className={styles.notice}>
              <span>{t("ego.help." + s.state)}</span>
              {s.state === "paused" &&
                s.access === "control" &&
                s.can_fill &&
                catalog?.pages.some(
                  (p) => p.page_id === s.page_id && p.autofill?.enabled,
                ) && (
                  <Button
                    type="primary"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        try {
                          await egoApi.fill(s);
                          setFilled(s.session_id);
                        } catch {
                          throw t("ego.fillError");
                        }
                      })
                    }
                  >
                    {t("ego.fill")}
                  </Button>
                )}
              {s.state === "paused" && filled === s.session_id && (
                <Alert type="success" message={t("ego.filled")} />
              )}
              {s.state === "popup" && s.access === "control" && (
                <Button
                  type="primary"
                  disabled={busy}
                  onClick={() => control("show")}
                >
                  {t("ego.show")}
                </Button>
              )}
              {s.state === "popup" &&
                s.access === "control" &&
                s.can_continue && (
                  <Button disabled={busy} onClick={() => resume("show")}>
                    {t("ego.showContinue")}
                  </Button>
                )}
            </div>
          )}
        </>
      )}
      {catalog && manager === actor && (
        <EgoManager
          agent={actor}
          catalog={catalog}
          refresh={() => {
            reload();
            refresh();
          }}
          close={() => setManager("")}
        />
      )}
    </div>
  );
}
