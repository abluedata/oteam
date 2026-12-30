import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  AppExpert,
  WorkspaceAppsApi,
} from "../../api/modules/workspaceApps";
import { apiErrorMessage, parseApiError } from "../../utils/apiError";
import { responseStatus } from "./appRefresh";
import styles from "./business.module.less";
import controls from "./viewer.module.less";

export class UnconfirmedReply extends Error {}

interface Question {
  prompt: string;
  resolve: (text: string) => void;
  reject: (reason?: Error) => void;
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
  const cancel = useCallback(() => {
    if (!current.current) return;
    current.current.reject();
    current.current = undefined;
    setQuestion(undefined);
  }, []);
  function done(text?: string | UnconfirmedReply) {
    if (!question || current.current !== question) return;
    if (text instanceof UnconfirmedReply) current.current.reject(text);
    else if (!text) current.current?.reject();
    else current.current?.resolve(text);
    current.current = undefined;
    setQuestion(undefined);
  }
  return { ask, question, done, cancel };
}

export function AppQuestion({
  api,
  id,
  version,
  prompt,
  editable,
  onDone,
}: {
  api: WorkspaceAppsApi;
  id: string;
  version: number;
  prompt: string;
  editable?: boolean;
  onDone: (text?: string | UnconfirmedReply) => void;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [agents, setAgents] = useState<AppExpert[]>();
  const [agent, setAgent] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const submitted = useRef(false);
  const [draft, setDraft] = useState(prompt);
  const [refresh, reload] = useState(0);
  const message = editable ? draft.trim() : prompt;
  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  useEffect(() => {
    let active = true;
    setAgent("");
    setAgents(undefined);
    setError("");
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
    };
  }, [api, id, version, t, refresh]);
  function close() {
    onDone(busy || submitted.current ? new UnconfirmedReply() : undefined);
  }
  async function send() {
    if (!agent || busy || uncertain || !message) return;
    setError("");
    setBusy(true);
    try {
      const answer = await api.ask(id, version, agent, message);
      if (dialog.current?.open) onDone(answer.text);
    } catch (err) {
      if (!dialog.current?.open) return;
      const status = responseStatus(err);
      if (
        !status ||
        status === 408 ||
        status >= 500 ||
        parseApiError(err)?.code === "WORKSPACE_APP_AGENT"
      ) {
        submitted.current = true;
        setUncertain(true);
      } else {
        setError(apiErrorMessage(err, t("workspaceApps.failed"), t));
      }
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
        close();
      }}
    >
      <h2>{t("workspaceApps.board.ask")}</h2>
      {busy ? (
        <p role="status">{t("workspaceApps.board.waitHint")}</p>
      ) : (
        <p>{t("workspaceApps.board.warning")}</p>
      )}
      {editable ? (
        <label>
          {t("workspaceApps.board.reviewPrompt")}
          <textarea
            rows={7}
            value={draft}
            maxLength={4000}
            disabled={busy || uncertain}
            onChange={(e) => setDraft(e.target.value)}
          />
        </label>
      ) : (
        <pre>{prompt}</pre>
      )}
      {agents?.length === 0 ? (
        <p>{t("workspaceApps.board.none")}</p>
      ) : (
        <select
          aria-label={t("workspaceApps.board.choose")}
          value={agent}
          onChange={(e) => setAgent(e.target.value)}
          disabled={!agents || busy || uncertain}
        >
          <option value="">{t("workspaceApps.board.choose")}</option>
          {agents?.map((item) => (
            <option value={item.id} key={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      )}
      {!uncertain && (error || agents?.length === 0) && (
        <button
          className={controls.link}
          disabled={busy}
          onClick={() => reload((n) => n + 1)}
        >
          {t("workspaceApps.board.reloadExperts")}
        </button>
      )}
      {(uncertain || error) && (
        <p role="alert" className={controls.error}>
          {uncertain ? t("workspaceApps.board.unconfirmed") : error}
        </p>
      )}
      <div className={controls.footer}>
        <button className={controls.secondary} onClick={close}>
          {t(
            busy
              ? "workspaceApps.board.stopWaiting"
              : uncertain
              ? "workspaceApps.close"
              : "workspaceApps.cancel",
          )}
        </button>
        {uncertain ? (
          <button
            className={controls.primary}
            onClick={() => setUncertain(false)}
          >
            {t("workspaceApps.board.reviewAgain")}
          </button>
        ) : (
          <button
            disabled={!agent || !message || busy}
            className={controls.primary}
            onClick={() => void send()}
          >
            {t(busy ? "workspaceApps.board.wait" : "workspaceApps.board.send")}
          </button>
        )}
      </div>
    </dialog>
  );
}
