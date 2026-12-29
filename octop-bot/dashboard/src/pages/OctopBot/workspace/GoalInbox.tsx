import { useEffect, useState } from "react";
import { Alert, Button, Spin } from "antd";
import { ChevronRight, Inbox, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  goalInboxApi,
  type GoalInboxEntry,
  type GoalRun,
  type Reconciliation,
} from "../../../api/modules/octopBot/controlledGoals";
import { useServerTimezone } from "../../../hooks/useServerTimezone";
import { formatServerDateTime } from "../../../utils/formatMessageTime";
import { apiErrorMessage } from "../../../utils/apiError";
import { stepStatusTone } from "../../Chat/components/personalStepHelpers";
import styles from "./ControlledGoal.module.less";

interface Props {
  defaultOpen?: boolean;
  embedded?: boolean;
  groupId: string;
  workspaceId: string;
  userId: number;
  ownerId: number;
  onControl: () => void;
}

export function GoalInbox(props: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(props.defaultOpen ?? false);
  if (props.embedded)
    return (
      <section className={styles.inbox}>
        <strong>{t("goalInbox.title")}</strong>
        <Entries {...props} />
      </section>
    );
  return (
    <details
      open={open}
      className={styles.inbox}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        <ChevronRight size={14} aria-hidden />
        <Inbox size={16} />
        {t("goalInbox.title")}
      </summary>
      {open && <Entries {...props} />}
    </details>
  );
}

function Entries({ groupId, workspaceId, userId, ownerId, onControl }: Props) {
  const { t } = useTranslation();
  const timezone = useServerTimezone();
  const [items, setItems] = useState<GoalInboxEntry[]>();
  const [error, setError] = useState<unknown>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    setItems(undefined);
    setError(undefined);
    void goalInboxApi
      .list(groupId)
      .then(({ items }) => {
        if (!active) return;
        setItems(
          (items ?? [])
            .filter(
              (item) =>
                item.group_id === groupId &&
                item.workspace_id === workspaceId &&
                item.owner_id === ownerId &&
                (item.kind !== "personal" ||
                  item.router_id === "personal:" + userId),
            )
            .sort((a, b) => b.updated_at - a.updated_at || b.seq - a.seq),
        );
      })
      .catch((reason) => {
        if (active) setError(reason);
      });
    return () => {
      active = false;
    };
  }, [groupId, workspaceId, ownerId, userId, refresh]);

  const run = items?.find((entry) => entry.run_id);
  return (
    <>
      <div className={styles.actions}>
        <Button
          size="small"
          icon={<RefreshCw size={13} />}
          onClick={() => setRefresh((n) => n + 1)}
        >
          {t("goalInbox.refresh")}
        </Button>
        {!items && !error && <Spin size="small" />}
        {items?.length === 0 && t("goalInbox.empty")}
      </div>
      {error ? (
        <Alert
          type="error"
          message={apiErrorMessage(error, t("controlledGoal.failed"), t)}
        />
      ) : null}
      {run && userId === ownerId && (
        <CheckRun groupId={groupId} runId={run.run_id} />
      )}
      {(["personal", "organization", "agent"] as const).map((kind) => {
        const rows = items?.filter((item) => item.kind === kind);
        if (!rows?.length) return null;
        return (
          <section key={kind}>
            <h4>{t("goalInbox." + kind)}</h4>
            {rows.map((entry) => (
              <article key={entry.entry_id}>
                <div className={styles.actions}>
                  <strong>
                    {t("goalInbox.events." + entry.event, entry.event)}
                  </strong>
                  {entry.agent_id && <span>{entry.agent_id}</span>}
                  <span
                    className={styles.badge}
                    data-tone={stepStatusTone(entry.status)}
                  >
                    {t("goalInbox.status." + entry.status, entry.status)}
                  </span>
                  {entry.can_act && entry.assignee_id === userId && (
                    <Button type="link" size="small" onClick={onControl}>
                      {t("goalInbox.act")}
                    </Button>
                  )}
                </div>
                {entry.summary && <p>{entry.summary}</p>}
                <small>
                  {formatServerDateTime(entry.updated_at, timezone)} ·{" "}
                  {t("goalInbox.version", {
                    version: entry.requirements_version,
                  })}
                  {entry.revision > 0 &&
                    " · " +
                      t("goalInbox.revision", { revision: entry.revision })}
                  {!!entry.rule_ids?.length &&
                    " · " +
                      t("goalInbox.rules") +
                      " " +
                      entry.rule_ids.join(", ")}
                </small>
              </article>
            ))}
          </section>
        );
      })}
    </>
  );
}

function CheckRun({ groupId, runId }: { groupId: string; runId: string }) {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<GoalRun>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [recorded, setRecorded] = useState(false);
  async function check(outcome?: Reconciliation) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    setRecorded(false);
    try {
      const next = outcome
        ? await goalInboxApi.reconcile(runId, outcome)
        : await goalInboxApi.snapshot(groupId, runId);
      if (
        next.target_type !== "team_task" ||
        next.target_id !== groupId ||
        next.run_id !== runId
      )
        throw new Error(t("goalInbox.mismatch"));
      setSnapshot(next);
      setRecorded(!!outcome);
    } catch (reason) {
      setSnapshot(undefined);
      setError(reason);
    } finally {
      setBusy(false);
    }
  }
  const step =
    snapshot?.status === "stop_unconfirmed" &&
    snapshot.steps.find((item) => item.status === "unknown");
  return (
    <div className={styles.checkRun}>
      <div className={styles.actions}>
        <Button size="small" loading={busy} onClick={() => void check()}>
          {t("goalInbox.check")}
        </Button>
        {snapshot && (
          <strong>
            {t("goalInbox.status." + snapshot.status, snapshot.status)}
          </strong>
        )}
      </div>
      {error ? (
        <Alert
          type="error"
          message={apiErrorMessage(error, t("controlledGoal.failed"), t)}
        />
      ) : null}
      {recorded && <p role="status">{t("goalInbox.recorded")}</p>}
      {snapshot && step && (
        <StepCheck
          key={JSON.stringify([snapshot.generation, step.step_id])}
          step={step}
          busy={busy}
          onSubmit={(outcome, evidence) =>
            void check({
              step_id: step.step_id,
              generation: snapshot.generation,
              outcome,
              evidence,
            })
          }
        />
      )}
    </div>
  );
}

type Outcome = Reconciliation["outcome"];
function StepCheck({
  step,
  busy,
  onSubmit,
}: {
  step: GoalRun["steps"][number];
  busy: boolean;
  onSubmit: (outcome: Outcome, evidence: string) => void;
}) {
  const { t } = useTranslation();
  const [outcome, setOutcome] = useState<Outcome | "">("");
  const [evidence, setEvidence] = useState("");
  const [verified, setVerified] = useState(false);
  const valid =
    verified && !!outcome && !!evidence.trim() && evidence.length <= 2000;
  return (
    <fieldset className={styles.form} disabled={busy}>
      <strong>
        {t("goalInbox.unknown")} · {step.step_id}
      </strong>
      {step.operation_id && (
        <code>
          {t("goalInbox.operation")} · {step.operation_id}
        </code>
      )}
      {step.evidence && <p>{step.evidence}</p>}
      <label>
        {t("goalInbox.outcome")}
        <select
          value={outcome}
          onChange={(e) => {
            setVerified(false);
            setOutcome(e.target.value as Outcome | "");
          }}
        >
          <option value="" disabled>
            {t("goalInbox.choose")}
          </option>
          {(["completed", "cancelled", "failed"] as const).map((value) => (
            <option key={value} value={value}>
              {t("goalInbox.status." + value)}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t("goalInbox.evidence")}
        <textarea
          maxLength={2000}
          rows={2}
          value={evidence}
          onChange={(e) => {
            setVerified(false);
            setEvidence(e.target.value);
          }}
        />
      </label>
      <label className={styles.check}>
        <input
          type="checkbox"
          checked={verified}
          onChange={(e) => setVerified(e.target.checked)}
        />
        {t("goalInbox.verified")}
      </label>
      <Button
        disabled={!valid || busy}
        onClick={() => valid && outcome && onSubmit(outcome, evidence.trim())}
      >
        {t("goalInbox.record")}
      </Button>
    </fieldset>
  );
}
