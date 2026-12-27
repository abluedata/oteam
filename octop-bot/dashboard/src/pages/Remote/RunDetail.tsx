import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDown, CirclePause, CircleStop, Send } from "lucide-react";
import {
  newId,
  isFollowUp,
  scopeOf,
  type RemoteApi,
  type Target,
  type Pending,
} from "../../api/modules/remote/types";
import { explainPersonalStepError } from "../Chat/components/personalStepHelpers";
import { StepName } from "./TicketSummary";
import { ConfirmButton, DecisionCards } from "./DecisionCards";
import { needsRevision, canRepeat, expired } from "./decisionAccess";
import { ReviewResult } from "./ReviewResult";
import { PrototypePreview } from "./PrototypePreview";
import { useRemoteRun } from "./useRemoteRun";
import styles from "./Remote.module.less";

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

function formatRemoteSpeaker(
  speakerId: string,
  speakerNames: Record<string, string> | undefined,
  t: (key: string, options?: { defaultValue?: string }) => string,
): string {
  const mapped = speakerNames?.[speakerId]?.trim();
  if (mapped) return mapped;
  if (speakerId === "main") {
    return t("chat.generalAssistantName", { defaultValue: "通用助手" });
  }
  if (speakerId.startsWith("user:")) {
    const parts = speakerId.split(":");
    if (parts.length >= 3 && parts.slice(2).join(":").trim()) {
      return parts.slice(2).join(":").trim();
    }
    return t("remote.speakerUser", { defaultValue: "发起人" });
  }
  if (speakerId === "ai-planner") {
    return t("remote.rolePlanner", { defaultValue: "方案规划" });
  }
  if (speakerId === "ai-executor") {
    return t("remote.roleExecutor", { defaultValue: "交付执行" });
  }
  if (speakerId === "ai-checker") {
    return t("remote.roleChecker", { defaultValue: "质量复核" });
  }
  return speakerId;
}

export function RunDetail({
  target,
  identity,
  api,
  onDenied,
  onStarted,
  chatLabels,
  taskPicker,
  relatedTasks,
  speakerNames,
}: {
  target: Target;
  identity: string;
  api?: RemoteApi;
  onDenied: (target: Target) => void;
  chatLabels?: { me: string; assistant: string; compose: string; send: string };
  onStarted?: (id: string) => void;
  taskPicker: ReactNode;
  relatedTasks?: ReactNode;
  speakerNames?: Record<string, string>;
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
  useEffect(() => {
    if (receipt?.target_type === "assistant" && receipt.kind === "start")
      onStarted?.(receipt.run_id);
  }, [receipt, onStarted]);
  const [reviewed, setReviewed] = useState("");
  const rejected = needsRevision(snapshot);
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
  const followUp = isFollowUp(target);
  const ended =
    target.target_type !== "thread" &&
    [status, target.status].some((state) =>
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
    if (pending && expired(pending)) {
      renew();
      return;
    }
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
          <h2>
            {followUp
              ? t("dispatchProposal.followUp", "续做任务")
              : target.title || target.target_id}
          </h2>
          {(followUp || relatedTasks) && (
            <div className={styles.taskNumber}>{target.target_id}</div>
          )}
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
          {rejected && status === "waiting"
            ? t("remote.awaitingRevision")
            : t("remote.status." + status, { defaultValue: status })}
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
      {relatedTasks}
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
            <div className={styles.empty}>
              {t(
                target.target_type === "assistant"
                  ? "remote.newChat"
                  : "remote.startHint",
              )}
            </div>
          )}
          {snapshot?.messages.map((m) => {
            const review = snapshot.steps.find(
              (step) =>
                step.node_id === "review" && step.step_id === m.message_id,
            );
            return (
              <article
                data-self={chatLabels && m.speaker_id.startsWith("user:")}
                key={JSON.stringify([m.message_id, m.speaker_id])}
              >
                <h3>
                  {chatLabels
                    ? m.speaker_id.startsWith("user:")
                      ? chatLabels.me
                      : speakerNames?.[m.speaker_id] || chatLabels.assistant
                    : formatRemoteSpeaker(m.speaker_id, speakerNames, t)}
                </h3>
                {snapshot.steps.some(
                  (step) =>
                    step.node_id === "prototype-draft" &&
                    step.step_id === m.message_id &&
                    step.status === "completed" &&
                    step.requirements_version === snapshot.requirements_version,
                ) ? (
                  <PrototypePreview text={m.text} />
                ) : review ? (
                  <ReviewResult text={m.text} status={review.status} />
                ) : (
                  <p>{m.text}</p>
                )}
              </article>
            );
          })}
          {snapshot?.steps.map((step) => (
            <div key={step.step_id} className={styles.step}>
              <div>
                <strong>
                  <StepName id={step.node_id} />
                </strong>
                {step.status === "failed" && step.error && (
                  <p role="alert">{explainPersonalStepError(step.error, t)}</p>
                )}
              </div>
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
          {snapshot && (
            <DecisionCards
              snapshot={snapshot}
              allowed={allowed}
              inactive={inactive}
              locked={locked}
              decide={(kind, item) => command(kind, undefined, item)}
            />
          )}
          {!(rejected && status === "stopped") &&
            ["stopping", "stop_unconfirmed", "stopped"].includes(status) && (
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
        {receipt && !chatLabels && (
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
                ) : entry.state === "missing" &&
                  entry.command.kind === "reject" &&
                  canRepeat(entry.command, snapshot, allowed) ? (
                  <ConfirmButton
                    kind="reject"
                    disabled={!canWrite}
                    onConfirm={() => {
                      if (canRepeat(entry.command, snapshot, allowed))
                        void send(entry.command);
                      else renew();
                    }}
                  />
                ) : (
                  <button
                    disabled={
                      entry.state !== "missing" ||
                      !(entry.command.kind === "stop" ? canStop : canWrite) ||
                      !canRepeat(entry.command, snapshot, allowed)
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
          {allowed("pause") && !rejected && !stopped && status !== "paused" && (
            <button disabled={locked} onClick={() => command("pause")}>
              <CirclePause size={16} />
              {t("remote.action.pause")}
            </button>
          )}
          {allowed("resume") &&
            !rejected &&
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
              placeholder={
                chatLabels?.compose ??
                t(
                  target.target_type === "assistant"
                    ? "remote.newChat"
                    : "remote.input." + inputKind,
                )
              }
              aria-label={
                chatLabels?.compose ??
                t(
                  target.target_type === "assistant"
                    ? "remote.newChat"
                    : "remote.input." + inputKind,
                )
              }
            />
            <button
              className={styles.primary}
              type="submit"
              disabled={locked || !draft.trim()}
            >
              <Send size={15} />
              {chatLabels?.send ??
                t(
                  target.target_type === "assistant"
                    ? "remote.newChat"
                    : "remote.action." + inputKind,
                )}
            </button>
          </form>
        )}
      </footer>
    </>
  );
}
