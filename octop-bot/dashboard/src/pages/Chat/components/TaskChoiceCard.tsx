import { createContext, useContext, useRef, useState } from "react";
import { MAX_PRIVATE_TEXT } from "../utils/coordinationCommands";
import { useTranslation } from "react-i18next";
import { organizationMessagesApi } from "../../../api/modules/organizationMessages";
import type { ChoiceCard } from "../utils/taskChoice";
import styles from "./TaskChoiceCard.module.less";

export type TaskChoiceActions = {
  source: string;
  refresh: () => void;
  draft: (text: string) => void;
};
export const TaskChoiceContext = createContext<TaskChoiceActions | null>(null);

function recorded(id: string, save = false) {
  try {
    const key = "oteam:choice:" + id;
    if (save) sessionStorage.setItem(key, "1");
    return sessionStorage.getItem(key) === "1";
  } catch {
    // An identical retry is also deduplicated by the server.
    return false;
  }
}

export function TaskChoiceCard({ card }: { card: ChoiceCard }) {
  const { t } = useTranslation();
  const actions = useContext(TaskChoiceContext);
  const [chosen, select] = useState("");
  const [text, edit] = useState(card.original_text);
  const [sent, setSent] = useState(() => recorded(card.command_id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const sending = useRef(false);
  if (actions?.source !== card.source_id) return null;
  const item = card.choices.find((c) => c.task_id === chosen);
  if (sent)
    return (
      <div role="status" className={styles.sent}>
        {t("chat.parallel.choiceSent")}
      </div>
    );
  async function confirm() {
    if (!item || !actions || !text.trim() || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(false);
    try {
      await organizationMessagesApi.continueTask({
        source_id: card.source_id,
        command_id: card.command_id,
        text: text.trim(),
        task_id: item.task_id,
        expert_id: item.expert_id,
        run_id: item.run_id,
        generation: item.generation,
        requirements_version: item.requirements_version,
        question_id: item.action === "reply" ? item.question_id : undefined,
        expected_action: item.action,
      });
      recorded(card.command_id, true);
      setSent(true);
      actions.refresh();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
      sending.current = false;
    }
  }
  return (
    <section
      className={styles.card}
      data-task-choice={card.command_id}
      aria-label={t("chat.parallel.pickTask")}
    >
      <strong>{t("chat.parallel.pickTask")}</strong>
      <div className={styles.options}>
        {card.choices.map((c) => (
          <label
            key={c.task_id}
            className={styles.option}
            data-selected={chosen === c.task_id}
          >
            <input
              type="radio"
              name={card.command_id}
              checked={chosen === c.task_id}
              disabled={busy}
              onChange={() => select(c.task_id)}
            />
            <span>
              <b>{c.title}</b>
              <small>
                {c.expert_name} · {t("chat.parallel.choice_" + c.action)}
              </small>
              {c.action === "reply" && <span>{c.question_text}</span>}
            </span>
          </label>
        ))}
      </div>
      <label className={styles.edit}>
        {t("chat.parallel.editChoice")}
        <textarea
          maxLength={MAX_PRIVATE_TEXT}
          rows={2}
          value={text}
          disabled={busy}
          onChange={(e) => edit(e.target.value)}
        />
      </label>
      {error && <div role="alert">{t("chat.parallel.choiceFailed")}</div>}
      <div className={styles.footer}>
        <button
          type="button"
          disabled={busy || !text.trim()}
          onClick={() =>
            actions.draft(t("chat.parallel.newPrefix") + text.trim() + "\n\n")
          }
        >
          {t("chat.parallel.newDraft")}
        </button>
        <button
          type="button"
          className={styles.primary}
          disabled={busy || !item || !text.trim()}
          onClick={() => void confirm()}
        >
          {t("chat.parallel.confirmChoice")}
        </button>
      </div>
    </section>
  );
}
