import { useEffect, useState } from "react";
import { Alert, Spin } from "antd";
import { useTranslation } from "react-i18next";
import {
  egoApi,
  type EgoSession,
  type Frame,
} from "../../api/modules/egoBrowser";
import styles from "./EgoViewport.module.less";

export default function EgoScreen({
  session,
  busy,
}: {
  session: EgoSession;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const [frame, setFrame] = useState<Frame>();
  const [error, setError] = useState("");
  const [paused, setPaused] = useState(document.hidden);
  useEffect(() => {
    const change = () => setPaused(document.hidden);
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);
  useEffect(() => {
    setFrame(undefined);
    if (paused || busy || session.state !== "ready") return;
    const controller = new AbortController();
    let timer: number;
    const tick = async () => {
      try {
        const next = await egoApi.frame(session.session_id, controller.signal);
        if (controller.signal.aborted) return;
        setFrame(next);
        setError("");
      } catch (err) {
        if (controller.signal.aborted) return;
        setFrame(undefined);
        setError(String(err));
      }
      timer = window.setTimeout(tick, 1000);
    };
    void tick();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [session.session_id, session.state, busy, paused]);
  if (session.state !== "ready" || paused || busy) return null;
  return (
    <div className={styles.screen}>
      {error ? (
        <Alert type="warning" message={t("ego.expired")} />
      ) : frame ? (
        <img
          src={"data:" + frame.mime + ";base64," + frame.image}
          alt={session.name}
          draggable={false}
          onError={() => {
            setError(t("ego.expired"));
            setFrame(undefined);
          }}
        />
      ) : (
        <Spin />
      )}
    </div>
  );
}
