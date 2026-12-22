import { useEffect, useState } from "react";
import { Alert, Button, Spin } from "antd";
import { ChevronRight, FileCode2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  goalContractApi,
  type ContractBundle,
  type StudyRequest,
} from "../../../api/modules/octopBot/controlledGoals";
import { ApiResponseError } from "../../../api/responseError";
import { apiErrorMessage } from "../../../utils/apiError";
import styles from "./ControlledGoal.module.less";

interface Props {
  groupId: string;
  owner: boolean;
  completed: boolean;
  revoked: boolean;
}

export function GoalContract({ revoked, ...props }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <details
      className={styles.inbox}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        <ChevronRight size={14} aria-hidden />
        <FileCode2 size={16} />
        {t("goalContract.title")}
      </summary>
      {open &&
        (revoked ? (
          <p>{t("goalContract.forbidden")}</p>
        ) : (
          <Example {...props} />
        ))}
    </details>
  );
}

function Example({ groupId, owner, completed }: Omit<Props, "revoked">) {
  const { t } = useTranslation();
  const [bundle, setBundle] = useState<ContractBundle>();
  const [problem, setProblem] = useState<unknown>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    setProblem(undefined);
    setBundle(undefined);
    void goalContractApi.read(groupId).then(
      (result) => {
        if (active) setBundle(result);
      },
      (reason) => {
        if (active) setProblem(reason);
      },
    );
    return () => {
      active = false;
    };
  }, [groupId, refresh]);

  if (problem) {
    const status = problem instanceof ApiResponseError ? problem.status : 0;
    return (
      <Alert
        type="warning"
        showIcon
        message={
          status === 403
            ? t("goalContract.forbidden")
            : status === 409
            ? t("goalContract.pending")
            : apiErrorMessage(problem, t("controlledGoal.failed"), t)
        }
        action={
          status !== 403 && (
            <Button size="small" onClick={() => setRefresh((n) => n + 1)}>
              {t("octopBot.retry")}
            </Button>
          )
        }
      />
    );
  }
  if (!bundle) return <Spin size="small" />;
  return (
    <div className={styles.example}>
      <div className={styles.actions}>
        <strong>{bundle.prototype.title}</strong>
        <code>{bundle.prototype.endpoint}</code>
        <span>
          {t("goalInbox.version", { version: bundle.requirements_version })}
        </span>
      </div>
      <small>SHA-256 · {bundle.sha256}</small>
      <p>{t("goalContract.scope")}</p>
      {Object.entries(bundle.files).map(([name, code]) => (
        <details key={name}>
          <summary>{name}</summary>
          <pre>
            <code>{code}</code>
          </pre>
        </details>
      ))}
      {owner && completed ? (
        <Study
          groupId={groupId}
          sha256={bundle.sha256}
          onInvalid={(reason) => {
            setBundle(undefined);
            setProblem(reason);
          }}
        />
      ) : (
        <>
          <p>
            {t(
              owner ? "goalContract.afterAcceptance" : "goalContract.ownerOnly",
            )}
          </p>
          <Button size="small" disabled>
            {t("goalContract.ask")}
          </Button>
        </>
      )}
    </div>
  );
}

function Study({
  groupId,
  sha256,
  onInvalid,
}: {
  groupId: string;
  sha256: string;
  onInvalid: (reason: unknown) => void;
}) {
  const { t } = useTranslation();
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [explanation, setExplanation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<StudyRequest["mode"]>();

  async function study(mode: StudyRequest["mode"]) {
    if (busy) return;
    setBusy(mode);
    setError("");
    try {
      const reply = await goalContractApi.study(groupId, {
        sha256,
        mode,
        ...(mode !== "ask" && { question }),
        ...(mode === "explain" && { answer: answer.trim() }),
      });
      if (reply.sha256 !== sha256) {
        onInvalid(new Error(t("goalContract.changed")));
        return;
      }
      if (mode === "explain") setExplanation(reply.text);
      else {
        setQuestion(reply.text);
        setAnswer("");
        setExplanation("");
      }
    } catch (reason) {
      if (
        reason instanceof ApiResponseError &&
        [403, 409].includes(reason.status)
      ) {
        onInvalid(
          reason.status === 409 ? new Error(t("goalContract.changed")) : reason,
        );
      } else {
        setError(apiErrorMessage(reason, t("goalContract.studyFailed"), t));
      }
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <div className={styles.study}>
      <p>{t("goalContract.notice")}</p>
      {!question ? (
        <Button loading={busy === "ask"} onClick={() => void study("ask")}>
          {t("goalContract.ask")}
        </Button>
      ) : (
        <>
          <p>
            <strong>{question}</strong>
          </p>
          <fieldset className={styles.form} disabled={!!busy}>
            <label>
              {t("goalContract.answer")}
              <textarea
                rows={3}
                value={answer}
                maxLength={4000}
                onChange={(e) => {
                  setAnswer(e.target.value);
                  setExplanation("");
                }}
              />
            </label>
          </fieldset>
          <div className={styles.actions}>
            <Button
              type="primary"
              loading={busy === "explain"}
              disabled={!!busy}
              onClick={() => void study("explain")}
            >
              {t("goalContract.explain")}
            </Button>
            <Button
              loading={busy === "followup"}
              disabled={!!busy}
              onClick={() => void study("followup")}
            >
              {t("goalContract.followup")}
            </Button>
          </div>
          {explanation && <p>{explanation}</p>}
        </>
      )}
      {error && <Alert type="error" message={error} />}
    </div>
  );
}
