import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, CircleX, Play } from "lucide-react";
import type { Pending, Snapshot } from "../../api/modules/remote/types";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { TicketSummary } from "./TicketSummary";
import {
  canActOn,
  decisionActions,
  expired,
  needsRevision,
} from "./decisionAccess";
import styles from "./Remote.module.less";

// One choice per card. Entering either review replaces both original actions.
export function ConfirmButton({
  kind,
  disabled,
  onConfirm,
  onReject,
}: {
  kind: string;
  disabled: boolean;
  onConfirm: () => void;
  onReject?: () => void;
}) {
  const { t } = useTranslation();
  const [review, setReview] = useState<"reject" | "confirm">();
  const rejection = review === "reject" || kind === "reject";
  if (review)
    return (
      <div className={styles.actions}>
        <span>{t("remote.review." + (rejection ? "reject" : kind))}</span>
        <button
          disabled={disabled}
          className={rejection ? styles.stop : styles.primary}
          onClick={() => {
            setReview(undefined);
            if (review === "reject") onReject?.();
            else onConfirm();
          }}
        >
          {t(rejection ? "remote.confirmReject" : "remote.confirm")}
        </button>
        <button onClick={() => setReview(undefined)}>
          {t("remote.cancel")}
        </button>
      </div>
    );
  return (
    <>
      <button
        disabled={disabled}
        className={kind === "reject" ? styles.stop : styles.primary}
        onClick={() => setReview("confirm")}
      >
        {kind === "resume" ? (
          <Play size={15} />
        ) : kind === "reject" ? (
          <CircleX size={16} />
        ) : (
          <Check size={16} />
        )}
        {t(
          kind === "retryStop" || kind === "reject"
            ? "remote.resend"
            : "remote.action." + kind,
        )}
      </button>
      {onReject && (
        <button
          disabled={disabled}
          className={styles.stop}
          onClick={() => setReview("reject")}
        >
          <CircleX size={16} />
          {t("remote.action.reject")}
        </button>
      )}
    </>
  );
}

function ticketKey(item: Pending) {
  return JSON.stringify([
    item.pending_id,
    item.seat_id,
    item.assignee_id,
    item.kind,
    item.revision,
    item.requirements_version,
  ]);
}

export function DecisionCards({
  snapshot,
  allowed,
  inactive,
  locked,
  decide,
}: {
  snapshot: Snapshot;
  allowed: (kind: string) => boolean;
  inactive: boolean;
  locked: boolean;
  decide: (kind: string, item: Pending) => void;
}) {
  const { t } = useTranslation();
  const blocked = needsRevision(snapshot);
  const timezone = snapshot.server_timezone || "UTC";
  return (
    <>
      {snapshot.confirmations?.map((item) => (
        <article key={ticketKey(item)} className={styles.append}>
          <small>
            <Check size={13} /> {t("remote.confirmed")} ·{" "}
            {t("remote.action." + decisionActions[item.kind])} ·{" "}
            {t("remote.approvalRevision", { n: item.revision })}
          </small>
          <TicketSummary item={item} />
        </article>
      ))}
      {snapshot.rejections?.map((item) => (
        <article key={ticketKey(item)} className={styles.rejected}>
          <h3>
            <CircleX size={15} /> <span>{t("remote.rejected")}</span> ·{" "}
            {t("remote.action." + decisionActions[item.kind])} · v
            {item.requirements_version}
          </h3>
          <small>
            {t("remote.rejectedBy", {
              seat: item.seat_id,
              id: item.assignee_id,
            })}{" "}
            · {t("remote.approvalRevision", { n: item.revision })} ·{" "}
            {formatServerDateTime(item.rejected_at, timezone)} {timezone}
          </small>
          <TicketSummary item={item} />
        </article>
      ))}
      {blocked && (
        <div className={styles.hint}>
          {t("remote.revisionHint")}
          {snapshot.rejections?.some(
            (item) =>
              item.kind === "decision" &&
              item.node_id !== "rule-selection" &&
              item.requirements_version === snapshot.requirements_version,
          ) && <p>{t("remote.replaceDecision")}</p>}
        </div>
      )}
      {!blocked &&
        !inactive &&
        snapshot.pending.map((item) => {
          const action = decisionActions[item.kind];
          const reject = allowed("reject");
          return (
            <article className={styles.pending} key={ticketKey(item)}>
              <h3>
                {t("remote.action." + action)} ·{" "}
                {t("remote.approvalRevision", { n: item.revision })}
              </h3>
              <small>
                {t("remote.seat", { seat: item.seat_id, id: item.assignee_id })}
              </small>
              <TicketSummary item={item} />
              {expired(item) ? (
                <small>{t("remote.expired")}</small>
              ) : (
                canActOn(item, snapshot, allowed) && (
                  <div className={styles.actions}>
                    <ConfirmButton
                      key={JSON.stringify([
                        snapshot.generation,
                        snapshot.requirements_version,
                        reject,
                      ])}
                      kind={action}
                      disabled={locked}
                      onConfirm={() => decide(action, item)}
                      onReject={
                        reject ? () => decide("reject", item) : undefined
                      }
                    />
                  </div>
                )
              )}
            </article>
          );
        })}
    </>
  );
}
