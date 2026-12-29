import { useEffect, useState, type ReactNode } from "react";
import { Alert, Button, Popconfirm } from "antd";
import { CirclePause, CircleStop, Send } from "lucide-react";
import { useTranslation } from "react-i18next";
import { message as antMessage } from "@/utils/antdMessage";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { desktopApi, devicesApi } from "../../../api/modules/remote/desktop";
import {
  newId,
  scopeOf,
  type Pending,
  type Target,
} from "../../../api/modules/remote/types";
import { apiErrorMessage } from "../../../utils/apiError";
import { ConfirmButton, DecisionCards } from "../../Remote/DecisionCards";
import { expired, needsRevision } from "../../Remote/decisionAccess";
import { useRemoteRun } from "../../Remote/useRemoteRun";
import styles from "./GoalRunControls.module.less";

export interface GoalRunControlSlots {
  body: ReactNode;
  footerActions: ReactNode;
}

function ActiveGoalRunHost({
  target,
  userId,
  showDecisions,
  onDenied,
  children,
}: {
  target: Target;
  userId: number;
  showDecisions: boolean;
  onDenied: () => void;
  children: (slots: GoalRunControlSlots) => ReactNode;
}) {
  const { t } = useTranslation();
  const identity = "desktop:" + userId;
  const [draft, setDraft] = useState("");
  const [reviewed, setReviewed] = useState("");
  const { snapshot, unsettled, syncing, canStop, issue, send, renew } =
    useRemoteRun(desktopApi, target, identity, onDenied);

  const rejected = needsRevision(snapshot);
  const needsReview = !!snapshot?.review_required;
  const reviewIds = snapshot?.review_append_ids ?? [];
  const reviewKey = JSON.stringify([
    snapshot?.generation,
    snapshot?.requirements_version,
    reviewIds,
  ]);
  const allowed = (kind: string) =>
    target.capabilities.includes(kind) &&
    (snapshot?.capabilities?.includes(kind) ?? true);
  const status = snapshot?.status ?? target.status;
  const ended = ["completed", "failed"].includes(status);
  const stopped = [
    "stopping",
    "stop_unconfirmed",
    "stopped",
    "completed",
    "failed",
  ].includes(status);
  const inactive = stopped || status === "paused";
  const canWrite = !syncing && !!snapshot;
  const locked = !canWrite || unsettled.length > 0;
  const canAppend = showDecisions && !ended && allowed("append");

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

  const hasDecisionBody =
    showDecisions &&
    Boolean(
      needsReview ||
        snapshot?.pending.length ||
        snapshot?.rejections?.length ||
        snapshot?.confirmations?.length ||
        canAppend ||
        issue,
    );

  const body = hasDecisionBody ? (
    <section className={styles.section} data-testid="goal-inline-controls">
      {issue && (
        <Alert
          type="warning"
          showIcon
          message={t("remote." + issue)}
          action={
            issue === "snapshotError" ? (
              <Button size="small" onClick={renew}>
                {t("remote.reconnect")}
              </Button>
            ) : undefined
          }
        />
      )}
      {needsReview && (
        <article className={styles.reviewBox}>
          <strong>{t("remote.reviewWithdrawn")}</strong>
          {snapshot?.appends
            .filter((entry) => reviewIds.includes(entry.command_id))
            .map((entry) => <p key={entry.command_id}>{entry.text}</p>)}
          <label className={styles.reviewCheck}>
            <input
              type="checkbox"
              checked={reviewed === reviewKey}
              onChange={(e) => setReviewed(e.target.checked ? reviewKey : "")}
            />
            <span>{t("remote.adoptReviewed")}</span>
          </label>
        </article>
      )}
      {snapshot && (
        <div className={styles.decisions}>
          <DecisionCards
            snapshot={snapshot}
            allowed={allowed}
            inactive={inactive}
            locked={locked}
            decide={(kind, item) => command(kind, undefined, item)}
          />
        </div>
      )}
      {canAppend && (
        <form
          className={styles.appendForm}
          onSubmit={(event) => {
            event.preventDefault();
            if (locked || !draft.trim()) return;
            command("append", draft);
          }}
        >
          <textarea
            maxLength={16000}
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t("remote.input.append")}
            aria-label={t("remote.input.append")}
          />
          <Button
            type="primary"
            htmlType="submit"
            size="small"
            icon={<Send size={13} />}
            disabled={locked || !draft.trim()}
          >
            {t("remote.action.append")}
          </Button>
        </form>
      )}
    </section>
  ) : null;

  const canPause =
    allowed("pause") && !rejected && !stopped && status !== "paused";
  const canResume =
    allowed("resume") &&
    !rejected &&
    (!needsReview || reviewed === reviewKey) &&
    ["paused", "stopped"].includes(status);
  const showStop = allowed("stop") && !stopped;
  const stopDisabled =
    !canStop || unsettled.some((entry) => entry.command.kind === "stop");

  const footerActions =
    canPause || canResume || showStop ? (
      <div className={styles.footerControls}>
        {canPause && (
          <Button
            size="small"
            icon={<CirclePause size={14} />}
            disabled={locked}
            onClick={() => command("pause")}
          >
            {t("remote.action.pause")}
          </Button>
        )}
        {canResume && (
          <div className={styles.confirmInline}>
            <ConfirmButton
              key={snapshot?.requirements_version}
              kind="resume"
              disabled={locked}
              onConfirm={() => command("resume")}
            />
          </div>
        )}
        {showStop && (
          <Popconfirm
            title={t("chat.publishTask.stopConfirmTitle", {
              title: target.title || target.target_id,
              defaultValue: `叫停「${target.title || target.target_id}」？`,
            })}
            description={t(
              "chat.publishTask.stopConfirmDesc",
              "已完成的操作会保留。",
            )}
            okText={t("chat.publishTask.confirmStop", "确认叫停")}
            okButtonProps={{ danger: true }}
            onConfirm={() => command("stop")}
          >
            <Button
              size="small"
              danger
              icon={<CircleStop size={14} />}
              disabled={stopDisabled}
            >
              {t("remote.action.stop")}
            </Button>
          </Popconfirm>
        )}
      </div>
    ) : null;

  return <>{children({ body, footerActions })}</>;
}

function FallbackStopAction({ liveTask }: { liveTask: LinkedTaskMessage }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const active =
    !liveTask.revoked &&
    Boolean(liveTask.run_id) &&
    liveTask.can_stop &&
    ["accepted", "running", "waiting", "paused"].includes(liveTask.status);
  if (!active) return null;
  const stop = async () => {
    if (!liveTask.run_id || busy) return;
    setBusy(true);
    try {
      await desktopApi.command({
        target_type: "team_task",
        target_id: liveTask.group_id,
        run_id: liveTask.run_id,
        command_id: newId(),
        kind: "stop",
        generation: liveTask.generation,
        requirements_version: liveTask.requirements_version,
      });
      antMessage.success(t("chat.publishTask.stoppedToast", "已请求叫停"));
    } catch (err) {
      antMessage.error(
        apiErrorMessage(
          err,
          t("chat.publishTask.actionFailed", "任务操作失败"),
          t,
        ),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={styles.footerControls}>
      <Popconfirm
        title={t("chat.publishTask.stopConfirmTitle", {
          title: liveTask.title,
          defaultValue: `叫停「${liveTask.title}」？`,
        })}
        description={t(
          "chat.publishTask.stopConfirmDesc",
          "已完成的操作会保留。",
        )}
        okText={t("chat.publishTask.confirmStop", "确认叫停")}
        okButtonProps={{ danger: true }}
        onConfirm={() => void stop()}
      >
        <Button
          size="small"
          danger
          icon={<CircleStop size={14} />}
          loading={busy}
        >
          {t("remote.action.stop")}
        </Button>
      </Popconfirm>
    </div>
  );
}

export function GoalRunControlHost({
  groupId,
  userId,
  enabled = true,
  revoked,
  showDecisions,
  liveTask,
  children,
}: {
  groupId: string;
  userId: number;
  enabled?: boolean;
  revoked: boolean;
  showDecisions: boolean;
  liveTask?: LinkedTaskMessage | null;
  children: (slots: GoalRunControlSlots) => ReactNode;
}) {
  const [target, setTarget] = useState<Target>();

  useEffect(() => {
    if (!enabled || revoked) {
      setTarget(undefined);
      return;
    }
    let active = true;
    void devicesApi
      .targets()
      .then((result) => {
        if (!active || !Array.isArray(result?.items)) return;
        const found = result.items.find(
          (row) => row.target_type === "team_task" && row.target_id === groupId,
        );
        setTarget(found);
      })
      .catch(() => {
        if (active) setTarget(undefined);
      });
    return () => {
      active = false;
    };
  }, [groupId, enabled, revoked]);

  if (target && !revoked) {
    return (
      <ActiveGoalRunHost
        key={target.target_id + ":" + (target.run_id ?? "")}
        target={target}
        userId={userId}
        showDecisions={showDecisions}
        onDenied={() => setTarget(undefined)}
      >
        {children}
      </ActiveGoalRunHost>
    );
  }

  return (
    <>
      {children({
        body: null,
        footerActions: liveTask ? (
          <FallbackStopAction liveTask={liveTask} />
        ) : null,
      })}
    </>
  );
}
