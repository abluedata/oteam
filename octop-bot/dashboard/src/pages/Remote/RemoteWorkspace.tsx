import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  ListFilter,
  MonitorSmartphone,
  PlayCircle,
  Plus,
  Smartphone,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  sameScope,
  isFollowUp,
  scopeOf,
  type Scope,
  type Target,
  type RemoteApi,
} from "../../api/modules/remote/types";
import {
  checkOtherTargets,
  clearPrivateData,
  lastSelection,
  rememberSelection,
} from "../../api/modules/remote/journal";
import { RunDetail } from "./RunDetail";
import styles from "./Remote.module.less";

export function RemoteWorkspace({
  api,
  identity,
  targets,
  onDenied,
  onManage,
  initialTargetId,
  notice,
  speakerNames,
}: {
  api?: RemoteApi;
  identity: string;
  targets: Target[];
  onDenied: (target: Target) => void;
  onManage?: (target?: Target) => void;
  initialTargetId?: string;
  notice?: string;
  speakerNames?: Record<string, string>;
}) {
  const { t } = useTranslation();
  const [pick, setPick] = useState<Scope | undefined>(() =>
    initialTargetId
      ? { target_type: "team_task", target_id: initialTargetId }
      : lastSelection(identity),
  );
  const [showList, setShowList] = useState(false);
  useEffect(() => {
    setPick(
      initialTargetId
        ? { target_type: "team_task", target_id: initialTargetId }
        : lastSelection(identity),
    );
  }, [identity, initialTargetId]);
  const current = pick
    ? targets.find((row) => sameScope(row, pick))
    : targets.find(
        (row) =>
          row.target_id === initialTargetId && row.target_type === "team_task",
      );
  const selected = current ?? targets[0];
  useEffect(() => {
    if (!current && selected) setPick(scopeOf(selected));
    if (api && selected) rememberSelection(identity, selected);
  }, [api, identity, current, selected]);
  useEffect(() => {
    if (!api || !selected) return;
    let active = true;
    void checkOtherTargets(
      identity,
      api,
      targets,
      selected,
      () => active,
      onDenied,
    );
    return () => {
      active = false;
    };
    // Only check on connection. The active pane handles target switches.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, identity]);
  const phone = !onManage;
  function select(target: Target) {
    setPick(scopeOf(target));
    setShowList(false);
  }
  // A phone may have permission for only one of the two tasks.
  const tasks = targets.filter((row) => row.target_type === "team_task");
  const byId = new Map(tasks.map((row) => [row.target_id, row]));
  const originals = new Set(tasks.map((row) => row.parent_task_id));
  function visibleOrigin(row: Target) {
    if (row.target_type !== "team_task") return undefined;
    if (row.parent_task_id) return byId.get(row.parent_task_id)?.target_id;
    return originals.has(row.target_id) ? row.target_id : undefined;
  }
  const parent =
    selected?.target_type === "team_task" && selected.parent_task_id
      ? byId.get(selected.parent_task_id)
      : undefined;
  const children =
    selected?.target_type === "team_task"
      ? tasks.filter((row) => row.parent_task_id === selected.target_id)
      : [];
  useEffect(() => {
    if (api) clearPrivateData(identity, targets);
  }, [api, identity, targets]);
  return (
    <div className={styles.root} data-phone={phone || undefined}>
      <header className={styles.top}>
        <div className={styles.heading}>
          <MonitorSmartphone size={21} />
          <div>
            <h1>{t("remote.title")}</h1>
            <span
              className={styles.connection}
              role="status"
              data-online={!!api}
            >
              {notice ??
                t(
                  api
                    ? phone
                      ? "remote.websocket"
                      : "remote.desktop"
                    : "remote.reconnecting",
                )}
            </span>
          </div>
        </div>
        {onManage && (
          <div className={styles.tools}>
            <Link
              to="/remote/replay"
              title={t("remote.replay")}
              aria-label={t("remote.replay")}
            >
              <PlayCircle size={17} />
              <span>{t("remote.replay")}</span>
            </Link>
            <Link
              to="/octop-bot?new=controlled"
              title={t("remote.newGoal")}
              aria-label={t("remote.newGoal")}
            >
              <Plus size={17} />
              <span>{t("remote.newGoal")}</span>
            </Link>
            <button
              className={styles.primary}
              onClick={() => onManage(selected)}
            >
              <Smartphone size={17} />
              {t("remote.devices")}
            </button>
          </div>
        )}
        {phone && <span className={styles.subtle}>{window.location.host}</span>}
      </header>
      <div
        className={styles.workspace}
        data-list={(showList && targets.length > 1) || undefined}
      >
        <aside className={styles.list}>
          <h2>
            {t("remote.tasks")} <small>{targets.length}</small>
          </h2>
          {targets.map((item) => (
            <button
              key={JSON.stringify([item.target_type, item.target_id])}
              aria-current={selected === item ? "page" : undefined}
              onClick={() => select(item)}
            >
              <strong>
                {isFollowUp(item)
                  ? t("dispatchProposal.followUp", "续做任务") +
                    " · " +
                    item.target_id
                  : item.title || item.target_id}
              </strong>
              {visibleOrigin(item) && (
                <small>
                  {t("dispatchProposal.origin", "原任务")} ·{" "}
                  {visibleOrigin(item)}
                </small>
              )}
              <small>
                {t("remote.kind." + item.target_type)} ·{" "}
                {t("remote.status." + item.status, {
                  defaultValue: item.status,
                })}
              </small>
              {!!item.pending_count &&
                ![
                  "stopped",
                  "stopping",
                  "stop_unconfirmed",
                  "paused",
                  "failed",
                  "completed",
                ].includes(item.status) && (
                  <em>{t("remote.pendingCount", { n: item.pending_count })}</em>
                )}
            </button>
          ))}
        </aside>
        <section className={styles.detail}>
          {selected ? (
            <RunDetail
              key={JSON.stringify([
                identity,
                selected.target_type,
                selected.target_id,
                selected.run_id,
              ])}
              target={selected}
              api={api}
              identity={identity}
              onDenied={onDenied}
              onStarted={(id) => {
                const chat = targets.find(
                  (item) =>
                    item.target_type === "thread" && item.target_id === id,
                );
                if (chat) select(chat);
              }}
              speakerNames={speakerNames}
              relatedTasks={
                parent || children.length ? (
                  <div className={styles.relatedTasks}>
                    {parent && (
                      <button type="button" onClick={() => select(parent)}>
                        {t("dispatchProposal.parentTask", "查看原任务")} ·{" "}
                        {parent.target_id}
                      </button>
                    )}
                    {children.map((child) => (
                      <button
                        type="button"
                        key={child.target_id}
                        onClick={() => select(child)}
                      >
                        {t("remote.viewFollowUp", "查看续做任务")} ·{" "}
                        {child.target_id}
                      </button>
                    ))}
                  </div>
                ) : null
              }
              taskPicker={
                targets.length > 1 ? (
                  <button
                    className={styles.pick}
                    onClick={() => setShowList(true)}
                  >
                    <ListFilter size={16} />
                    {t("remote.switch")}
                  </button>
                ) : null
              }
            />
          ) : (
            <div className={styles.empty}>
              <MonitorSmartphone size={32} />
              {notice ?? t(api ? "remote.empty" : "remote.reconnecting")}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
