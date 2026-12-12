import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowDown,
  Check,
  CirclePause,
  CircleStop,
  Play,
  Send,
} from "lucide-react";
import {
  newId,
  scopeOf,
  type RemoteApi,
  type Target,
  type Pending,
} from "../../api/modules/remote/types";
import { TicketSummary, StepName } from "./TicketSummary";
import { PrototypePreview } from "./PrototypePreview";
import { useRemoteRun } from "./useRemoteRun";
import styles from "./Remote.module.less";

const decisions = {
  prototype: "confirm_prototype",
  decision: "confirm_decision",
  execution: "authorize_execution",
  delivery: "accept_delivery",
};

function ConfirmButton({
  kind,
  disabled,
  onConfirm,
}: {
  kind: string;
  disabled: boolean;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const [reviewing, setReviewing] = useState(false);
  return reviewing ? (
    <div className={styles.actions}>
      <span>{t("remote.review." + kind)}</span>
      <button
        disabled={disabled}
        className={styles.primary}
        onClick={() => {
          setReviewing(false);
          onConfirm();
        }}
      >
        {t("remote.confirm")}
      </button>
      <button onClick={() => setReviewing(false)}>{t("remote.cancel")}</button>
    </div>
  ) : (
    <button
      disabled={disabled}
      className={styles.primary}
      onClick={() => setReviewing(true)}
    >
      {kind === "resume" ? <Play size={15} /> : <Check size={16} />}
      {t(kind === "retryStop" ? "remote.resend" : "remote.action." + kind)}
    </button>
  );
}

function UnappliedDraft({
  text,
  ended,
  discard,
}: {
  text: string;
  ended: boolean;
  discard: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className={styles.check}>
      <strong>{t("remote.notApplied")}</strong>
      {ended && <span>{t("remote.newRoundHint")}</span>}
      <div className={styles.composer}>
        <textarea
          readOnly
          rows={2}
          value={text}
          aria-label={t("remote.notApplied")}
          onFocus={(event) => event.currentTarget.select()}
        />
      </div>
      <div className={styles.actions}>
        <button onClick={discard}>{t("remote.discardDraft")}</button>
      </div>
    </div>
  );
}

export function RunDetail({
  target,
  identity,
  api,
  onDenied,
  taskPicker,
}: {
  target: Target;
  identity: string;
  api?: RemoteApi;
  onDenied: (target: Target) => void;
  taskPicker: ReactNode;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState("");
  const {
    snapshot,
    receipt,
    unsettled,
    notApplied,
    discard,
    retryableStop,
    syncing,
    canStop,
    issue,
    send,
    renew,
    dismiss,
  } = useRemoteRun(api, target, identity, (denied) => {
    setDraft("");
    onDenied(denied);
  });
  const [reviewed, setReviewed] = useState("");
  const needsReview = !!snapshot?.review_required;
  const reviewIds = snapshot?.review_append_ids ?? [];
  const reviewKey = JSON.stringify([
    snapshot?.generation,
    snapshot?.requirements_version,
    reviewIds,
  ]);
  const desktopOwner =
    identity.startsWith("desktop:") &&
    target.capabilities.includes("resume") &&
    !!snapshot?.capabilities?.includes("resume");

  const [reply, setReply] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [newOutput, setNewOutput] = useState(false);
  const allowed = (kind: string) =>
    target.capabilities.includes(kind) &&
    (snapshot?.capabilities?.includes(kind) ?? true);
  const readOnly = !target.capabilities.some(
    (kind) => kind !== "pair" && kind !== "read" && allowed(kind),
  );
  const isStart = !target.run_id && allowed("start");
  const inputKind = isStart
    ? "start"
    : (reply && allowed("reply")) || !allowed("append")
    ? "reply"
    : "append";
  const canWrite = !!api && !syncing && (isStart || !!snapshot);
  const locked = !canWrite || unsettled.length > 0;
  const status = snapshot?.status ?? target.status;
  const ended = [status, target.status].some((state) =>
    ["completed", "failed"].includes(state),
  );
  const canCompose = isStart || (!ended && allowed(inputKind));
  const stopped = [
    "stopping",
    "stop_unconfirmed",
    "stopped",
    "completed",
    "failed",
  ].includes(status);
  const inactive = stopped || status === "paused";
  const command = (kind: string, text?: string, pending?: Pending) => {
    void send(
      {
        ...scopeOf(target),
        command_id: newId(),
        kind,
        ...(snapshot
          ? { run_id: snapshot.run_id, generation: snapshot.generation }
          : {}),
        ...(snapshot && kind !== "stop"
          ? { requirements_version: snapshot.requirements_version }
          : {}),
        ...(text ? { text: text.trim() } : {}),
        ...(kind === "resume" && needsReview && reviewed === reviewKey
          ? { reviewed_appends: reviewIds }
          : {}),
        ...(pending
          ? {
              pending_id: pending.pending_id,
              revision: pending.revision,
              seat_id: pending.seat_id,
            }
          : {}),
      },
      text
        ? {
            draft: text,
            onRetained: () =>
              setDraft((current) => (current === text ? "" : current)),
          }
        : undefined,
    );
  };

  function latest() {
    if (body.current) body.current.scrollTop = body.current.scrollHeight;
    atBottom.current = true;
    setNewOutput(false);
  }
  useEffect(() => {
    if (atBottom.current) latest();
    else setNewOutput(true);
  }, [snapshot?.through_seq]);

  return (
    <>
      <div className={styles.taskHeader}>
        {taskPicker}
        <div className={styles.taskName}>
          <h2>{target.title || target.target_id}</h2>
          <small>
            {t("remote.kind." + target.target_type)}{" "}
            {snapshot &&
              t("remote.version", {
                n: snapshot.generation,
                v: snapshot.requirements_version,
              })}
          </small>
        </div>
        <strong className={styles.status} data-state={status}>
          {t("remote.status." + status, { defaultValue: status })}
        </strong>
        {allowed("stop") && !stopped && (
          <button
            className={styles.stop}
            disabled={
              !canStop || unsettled.some((e) => e.command.kind === "stop")
            }
            onClick={() => command("stop")}
          >
            <CircleStop size={17} />
            {t("remote.action.stop")}
          </button>
        )}
      </div>
      <div
        ref={body}
        className={styles.scroll}
        onScroll={(event) => {
          const el = event.currentTarget;
          atBottom.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          if (atBottom.current) setNewOutput(false);
        }}
      >
        <div className={styles.flow}>
          {readOnly && (
            <div className={styles.hint}>{t("remote.readOnly")}</div>
          )}
          {syncing && issue !== "snapshotError" && (
            <div role="status" className={styles.hint}>
              {t("remote.syncing")}
            </div>
          )}
          {isStart && (
            <div className={styles.empty}>{t("remote.startHint")}</div>
          )}
          {snapshot?.messages.map((m) => (
            <article key={JSON.stringify([m.message_id, m.speaker_id])}>
              <h3>{m.speaker_id}</h3>
              {snapshot.steps.some(
                (step) =>
                  step.node_id === "prototype-draft" &&
                  step.step_id === m.message_id &&
                  step.status === "completed" &&
                  step.requirements_version === snapshot.requirements_version,
              ) ? (
                <PrototypePreview text={m.text} />
              ) : (
                <p>{m.text}</p>
              )}
            </article>
          ))}
          {snapshot?.steps.map((step) => (
            <div key={step.step_id} className={styles.step}>
              <strong>
                <StepName id={step.node_id} />
              </strong>
              <small>
                {t("remote.status." + step.status, {
                  defaultValue: step.status,
                })}{" "}
                · v{step.requirements_version}
              </small>
            </div>
          ))}
          {snapshot?.appends.map((entry) => (
            <article key={entry.command_id} className={styles.append}>
              <small>
                v{entry.requirements_version} ·{" "}
                {entry.applied_step_id
                  ? t("remote.applied", { step: entry.applied_step_id })
                  : t(ended ? "remote.notApplied" : "remote.retained")}
              </small>
              <p>{entry.text}</p>
              {ended && !entry.applied_step_id && (
                <small>{t("remote.newRoundHint")}</small>
              )}
            </article>
          ))}
          {needsReview && (
            <article className={styles.pending}>
              <strong>{t("remote.reviewWithdrawn")}</strong>
              {desktopOwner ? (
                <>
                  {snapshot?.appends
                    .filter((a) => reviewIds.includes(a.command_id))
                    .map((a) => <p key={a.command_id}>{a.text}</p>)}
                  <label>
                    <input
                      type="checkbox"
                      checked={reviewed === reviewKey}
                      onChange={(e) =>
                        setReviewed(e.target.checked ? reviewKey : "")
                      }
                    />{" "}
                    {t("remote.adoptReviewed")}
                  </label>
                </>
              ) : (
                <p>{t("remote.reviewOnDesktop")}</p>
              )}
            </article>
          )}
          {snapshot?.confirmations?.map((item) => (
            <article
              key={JSON.stringify([
                item.pending_id,
                item.seat_id,
                item.revision,
              ])}
              className={styles.append}
            >
              <small>
                <Check size={13} /> {t("remote.confirmed")} ·{" "}
                {t("remote.action." + decisions[item.kind])} ·{" "}
                {t("remote.approvalRevision", { n: item.revision })}
              </small>
              <TicketSummary item={item} />
            </article>
          ))}
          {!inactive &&
            snapshot?.pending.map((item) => {
              const action = decisions[item.kind];
              const expired =
                item.expires_at > 0 && Date.now() >= item.expires_at * 1000;
              return (
                <article
                  className={styles.pending}
                  key={JSON.stringify([
                    item.pending_id,
                    item.seat_id,
                    item.revision,
                  ])}
                >
                  <h3>
                    {t("remote.action." + action)} ·{" "}
                    {t("remote.approvalRevision", { n: item.revision })}
                  </h3>
                  <small>
                    {t("remote.seat", {
                      seat: item.seat_id,
                      id: item.assignee_id,
                    })}
                  </small>
                  <TicketSummary item={item} />
                  {expired ? (
                    <small>{t("remote.expired")}</small>
                  ) : (
                    action &&
                    allowed(action) &&
                    !stopped && (
                      <ConfirmButton
                        kind={action}
                        disabled={locked}
                        onConfirm={() => command(action, undefined, item)}
                      />
                    )
                  )}
                </article>
              );
            })}
          {["stopping", "stop_unconfirmed", "stopped"].includes(status) && (
            <div className={styles.hint}>{t("remote.notice." + status)}</div>
          )}
        </div>
      </div>
      <footer className={styles.footer}>
        {newOutput && (
          <button onClick={latest}>
            <ArrowDown size={15} />
            {t("remote.latest")}
          </button>
        )}
        {issue && (
          <div role="alert">
            {t("remote." + issue)}
            {issue === "snapshotError" && (
              <button disabled={!api} onClick={renew}>
                {t("remote.reconnect")}
              </button>
            )}
          </div>
        )}
        {receipt && (
          <small role="status">
            {t("remote.received")} ·{" "}
            {t(
              "remote.action." +
                (receipt.kind === "create" ? "start" : receipt.kind),
            )}
          </small>
        )}
        {notApplied.map((item) => (
          <UnappliedDraft
            key={item.id}
            text={item.text}
            ended={ended}
            discard={() => discard(item.id)}
          />
        ))}
        {!canCompose && draft && (
          <UnappliedDraft
            text={draft}
            ended={ended}
            discard={() => setDraft("")}
          />
        )}
        {unsettled.map((entry) => (
          <div className={styles.check} key={entry.command.command_id}>
            <strong>
              {t("remote.action." + entry.command.kind)} ·{" "}
              {t("remote." + entry.state)}
            </strong>
            <small>{entry.command.command_id}</small>
            {entry.command.text && <p>{entry.command.text}</p>}
            {entry.state !== "sending" && (
              <div className={styles.actions}>
                <button disabled={!api} onClick={renew}>
                  {t("remote.lookup")}
                </button>
                {retryableStop(entry) ? (
                  <ConfirmButton
                    kind="retryStop"
                    disabled={false}
                    onConfirm={() =>
                      void send(entry.command, { confirmRetry: true })
                    }
                  />
                ) : (
                  <button
                    disabled={
                      entry.state !== "missing" ||
                      !(entry.command.kind === "stop" ? canStop : canWrite) ||
                      !allowed(entry.command.kind)
                    }
                    onClick={() => void send(entry.command)}
                  >
                    {t("remote.resend")}
                  </button>
                )}
                <button onClick={() => dismiss(entry)}>
                  {t("remote.dismiss")}
                </button>
              </div>
            )}
          </div>
        ))}
        <div className={styles.actions}>
          {allowed("pause") && !stopped && status !== "paused" && (
            <button disabled={locked} onClick={() => command("pause")}>
              <CirclePause size={16} />
              {t("remote.action.pause")}
            </button>
          )}
          {allowed("resume") &&
            (!needsReview || (desktopOwner && reviewed === reviewKey)) &&
            ["paused", "stopped"].includes(status) && (
              <ConfirmButton
                key={snapshot?.requirements_version}
                kind="resume"
                disabled={locked}
                onConfirm={() => command("resume")}
              />
            )}
          {status === "stop_unconfirmed" && (
            <button onClick={renew}>{t("remote.lookup")}</button>
          )}
        </div>
        {canCompose && (
          <form
            className={styles.composer}
            onSubmit={(event) => {
              event.preventDefault();
              if (locked || !draft.trim()) return;
              command(inputKind, draft);
            }}
          >
            {allowed("reply") && allowed("append") && (
              <button
                type="button"
                aria-pressed={reply}
                onClick={() => setReply(!reply)}
              >
                {t("remote.action.reply")}
              </button>
            )}
            <textarea
              maxLength={16000}
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={t("remote.input." + inputKind)}
              aria-label={t("remote.input." + inputKind)}
            />
            <button
              className={styles.primary}
              type="submit"
              disabled={locked || !draft.trim()}
            >
              <Send size={15} />
              {t("remote.action." + inputKind)}
            </button>
          </form>
        )}
      </footer>
    </>
  );
}
