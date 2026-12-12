import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Play } from "lucide-react";
import { playReplay, replayEvents, replaySnapshot } from "./replay";
import { RemoteStream } from "./useRemoteStream";
import styles from "./Remote.module.less";

const phases = [
  "accepted",
  "running",
  "waiting",
  "stopping",
  "stop_unconfirmed",
  "stopped",
];

function Trace({ phone, trial }: { phone: boolean; trial: number }) {
  const { t, i18n } = useTranslation();
  const [view, setView] = useState(replaySnapshot);
  const [first, setFirst] = useState<number>();
  const [valid, setValid] = useState<boolean>();
  const start = useRef(0);
  const output = useRef<HTMLPreElement>(null);

  useEffect(() => {
    if (!trial) return;
    const stream = new RemoteStream(replaySnapshot);
    const events = replayEvents(i18n.language);
    setFirst(undefined);
    setValid(undefined);
    setView(replaySnapshot);
    start.current = performance.now();
    return playReplay(events, (event) => {
      if (phone && event.seq === 41) return;
      stream.receive(event);
      if (phone && event.seq === 42) {
        stream.receive(events[39]);
        stream.receive(events[40]);
      }
      setView(stream.value);
      if (event.seq === 200)
        setValid(
          stream.value.messages[0]?.text ===
            events.map((e) => e.delta).join(""),
        );
    });
  }, [trial, phone, i18n.language]);

  useLayoutEffect(() => {
    if (view.messages.length && first === undefined)
      setFirst(Math.round(performance.now() - start.current));
    if (output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [view, first]);

  return (
    <section>
      <h2>{t(phone ? "remote.simPhone" : "remote.simDesktop")}</h2>
      <small>
        {view.through_seq} / 200 · {t("remote.first")}{" "}
        {first === undefined ? "—" : first + " ms"}
      </small>
      <pre ref={output}>{view.messages[0]?.text}</pre>
      <strong>
        {valid === undefined ? "" : t(valid ? "remote.equal" : "remote.diff")}
      </strong>
    </section>
  );
}

export default function ReplayPage() {
  const { t } = useTranslation();
  const [trial, setTrial] = useState(0);
  return (
    <div className={styles.replay}>
      <Link to="/remote">
        <ArrowLeft size={16} />
        {t("remote.title")}
      </Link>
      <h1>{t("remote.replay")}</h1>
      <p>{t("remote.replayHint")}</p>
      <button className={styles.primary} onClick={() => setTrial((t) => t + 1)}>
        <Play size={16} />
        {t("remote.play")}
      </button>
      <div className={styles.traces}>
        <Trace trial={trial} phone={false} />
        <Trace trial={trial} phone />
      </div>
      <h3>{t("remote.examples")}</h3>
      <div className={styles.actions}>
        {phases.map((status) => (
          <span key={status} className={styles.status} data-state={status}>
            {t("remote.status." + status)}
          </span>
        ))}
      </div>
    </div>
  );
}
