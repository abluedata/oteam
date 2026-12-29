import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  AppExpert,
  WorkspaceAppsApi,
} from "../../api/modules/workspaceApps";
import { apiErrorMessage } from "../../utils/apiError";
import styles from "./business.module.less";
import controls from "./viewer.module.less";

interface Question {
  prompt: string;
  resolve: (text: string) => void;
  reject: () => void;
}

export function useAppQuestion() {
  const [question, setQuestion] = useState<Question>();
  const current = useRef<Question>();
  const ask = useCallback(
    (prompt: string) =>
      new Promise<string>((resolve, reject) => {
        if (current.current || !prompt.trim() || prompt.length > 4000) {
          reject(new Error("unavailable"));
          return;
        }
        current.current = { prompt, resolve, reject };
        setQuestion(current.current);
      }),
    [],
  );
  useEffect(
    () => () => {
      current.current?.reject();
      current.current = undefined;
    },
    [],
  );
  function done(text?: string) {
    if (!text) current.current?.reject();
    else current.current?.resolve(text);
    current.current = undefined;
    setQuestion(undefined);
  }
  return { ask, question, done };
}

export function AppQuestion({
  api,
  id,
  version,
  prompt,
  onDone,
}: {
  api: WorkspaceAppsApi;
  id: string;
  version: number;
  prompt: string;
  onDone: (text?: string) => void;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [agents, setAgents] = useState<AppExpert[]>();
  const [agent, setAgent] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    let active = true;
    api.experts(id, version).then(
      (items) => {
        if (active) setAgents(items);
      },
      (err) => {
        if (active)
          setError(apiErrorMessage(err, t("workspaceApps.failed"), t));
      },
    );
    return () => {
      active = false;
      modal.close();
    };
  }, [api, id, version, t]);
  async function send() {
    if (!agent || busy) return;
    setBusy(true);
    try {
      const answer = await api.ask(id, version, agent, prompt);
      onDone(answer.text);
    } catch (err) {
      setError(apiErrorMessage(err, t("workspaceApps.failed"), t));
      setBusy(false);
    }
  }
  return (
    <dialog
      className={styles.question}
      ref={dialog}
      aria-label={t("workspaceApps.board.ask")}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onDone();
      }}
    >
      <h2>{t("workspaceApps.board.ask")}</h2>
      <p>{t("workspaceApps.board.warning")}</p>
      <pre>{prompt}</pre>
      {agents?.length === 0 ? (
        <p>{t("workspaceApps.board.none")}</p>
      ) : (
        <select
          aria-label={t("workspaceApps.board.choose")}
          value={agent}
          onChange={(e) => setAgent(e.target.value)}
          disabled={!agents || busy}
        >
          <option value="">{t("workspaceApps.board.choose")}</option>
          {agents?.map((item) => (
            <option value={item.id} key={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      )}
      {error && (
        <p role="alert" className={controls.error}>
          {error}
        </p>
      )}
      <div className={controls.footer}>
        <button
          disabled={busy}
          className={controls.secondary}
          onClick={() => onDone()}
        >
          {t("workspaceApps.cancel")}
        </button>
        <button
          disabled={!agent || busy}
          className={controls.primary}
          onClick={() => void send()}
        >
          {t(busy ? "workspaceApps.board.wait" : "workspaceApps.board.send")}
        </button>
      </div>
    </dialog>
  );
}
