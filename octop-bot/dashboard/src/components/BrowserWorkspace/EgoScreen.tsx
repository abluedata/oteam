import { useEffect, useRef, useState } from "react";
import { Alert, Button, Input, Spin } from "antd";
import { useTranslation } from "react-i18next";
import {
  egoApi,
  type EgoSession,
  type Frame,
  type ManualInput,
} from "../../api/modules/egoBrowser";
import { containedPoint } from "../../utils/browserCanvas";
import styles from "./EgoViewport.module.less";

export default function EgoScreen({
  session,
  busy,
  send,
}: {
  session: EgoSession;
  busy: boolean;
  send: (frame: string, input: ManualInput) => void;
}) {
  const { t } = useTranslation();
  const [frame, setFrame] = useState<Frame>();
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const loaded = useRef<string>();
  const restoreFocus = useRef(false);
  const manual = session.access === "control" && session.state === "manual";
  const [paused, setPaused] = useState(document.hidden);
  useEffect(() => {
    const change = () => setPaused(document.hidden);
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);
  useEffect(() => {
    setFrame(undefined);
    if (paused || busy) return;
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
  }, [session.session_id, busy, paused]);
  const input = (data: ManualInput) => {
    if (manual && !busy && frame && loaded.current === frame.image) {
      send(frame.frame_id, data);
      return true;
    }
    return false;
  };
  return (
    <>
      {error && (
        <Alert type="warning" message={t("ego.expired")} description={error} />
      )}
      <div className={styles.screen}>
        {frame ? (
          <img
            src={"data:" + frame.mime + ";base64," + frame.image}
            alt={session.name}
            draggable={false}
            tabIndex={manual ? 0 : -1}
            onLoad={(e) => {
              if (
                restoreFocus.current &&
                document.activeElement === document.body
              )
                e.currentTarget.focus({ preventScroll: true });
              restoreFocus.current = false;
              loaded.current = frame.image;
            }}
            onError={() => {
              setError(t("ego.expired"));
              setFrame(undefined);
            }}
            onClick={(e) => {
              e.currentTarget.focus();
              const point = containedPoint(
                e.currentTarget.getBoundingClientRect(),
                e,
                frame,
              );
              if (point)
                restoreFocus.current = input({ op: "click", ...point });
            }}
            onWheel={(e) => {
              if (document.activeElement === e.currentTarget && e.deltaY)
                restoreFocus.current = input({
                  op: "scroll",
                  delta_y: Math.sign(e.deltaY) * 240,
                });
            }}
            onKeyDown={(e) => {
              if (
                !manual ||
                e.repeat ||
                e.ctrlKey ||
                e.altKey ||
                e.metaKey ||
                ![
                  "Enter",
                  "Escape",
                  "ArrowUp",
                  "ArrowDown",
                  "ArrowLeft",
                  "ArrowRight",
                  "Backspace",
                ].includes(e.key)
              )
                return;
              e.preventDefault();
              restoreFocus.current = input({ op: "key", key: e.key });
            }}
          />
        ) : error ? (
          t("ego.expired")
        ) : (
          <Spin />
        )}
      </div>
      {manual && (
        <form
          className={styles.row}
          onSubmit={(e) => {
            e.preventDefault();
            if (text && input({ op: "text", text })) {
              setText("");
            }
          }}
        >
          <Input
            style={{ flex: 1 }}
            value={text}
            autoComplete="off"
            maxLength={256}
            placeholder={t("ego.text")}
            onChange={(e) => setText(e.target.value)}
          />
          <Button disabled={!frame || busy || !text} htmlType="submit">
            {t("ego.send")}
          </Button>
          <Button
            disabled={!frame || busy}
            onClick={() => input({ op: "key", key: "Tab" })}
          >
            Tab
          </Button>
          <Button
            disabled={!frame || busy}
            onClick={() => input({ op: "key", key: "Enter" })}
          >
            Enter
          </Button>
        </form>
      )}
    </>
  );
}
