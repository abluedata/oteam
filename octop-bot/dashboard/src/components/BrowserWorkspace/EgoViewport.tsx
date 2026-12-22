import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Spin, Tag } from "antd";
import { useTranslation } from "react-i18next";
import {
  egoApi,
  type Catalog,
  type Control,
} from "../../api/modules/egoBrowser";
import type { EgoBrowser } from "../../hooks/useEgoBrowser";
import EgoScreen from "./EgoScreen";
import EgoManager from "./EgoManager";
import styles from "./EgoViewport.module.less";

export function useCatalog(agent: string) {
  const [catalog, set] = useState<Catalog>();
  const [error, setError] = useState("");
  const [count, bump] = useState(0);
  useEffect(() => {
    if (!agent) return;
    let active = true;
    egoApi
      .catalog(agent)
      .then((c) => {
        if (active) {
          set(c);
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
  return { catalog, error, refresh: () => bump((n) => n + 1) };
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
  const navigate = useNavigate();
  const { catalog, error, refresh: reload } = useCatalog(agent);
  const [manager, setManager] = useState(false);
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
              setManager(true);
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
                  new URLSearchParams({ engine: "ego-lite", agent, thread }),
              )
            }
          >
            {t("ego.expand")}
          </Button>
        )}
      </div>
      {(error || issue) && <Alert type="warning" message={issue || error} />}
      {available === undefined ? (
        <Spin />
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
            message={t(authorized ? "ego.waiting" : "ego.noPage")}
          />
        )
      ) : (
        <>
          <div className={styles.row}>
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
            </div>
          )}
        </>
      )}
      {catalog && manager && (
        <EgoManager
          agent={agent}
          catalog={catalog}
          refresh={() => {
            reload();
            refresh();
          }}
          close={() => setManager(false)}
        />
      )}
    </div>
  );
}
