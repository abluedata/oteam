import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  Bot,
  Check,
  Circle,
  CircleCheck,
  FileText,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  AppOperation,
  AppRecord,
  AppResult,
  WorkspaceAppsApi,
} from "../../api/modules/workspaceApps";
import { apiErrorMessage, parseApiError } from "../../utils/apiError";
import { UnconfirmedReply } from "./AppQuestion";
import {
  BoardEntry,
  type EntryActions,
  type RecoveredInsert,
} from "./BoardEntry";
import { BoardImport } from "./BoardImport";
import type { BoardSpec } from "./boardSpec";
import { recordText, recordStatus, tableLimit, type Filter } from "./boardRows";
import { responseStatus } from "./appRefresh";
import controls from "./viewer.module.less";
import styles from "./business.module.less";

export const pageSize = 20;

export function Pager({
  page,
  count,
  onPage,
}: {
  page: number;
  count: number;
  onPage: (n: number) => void;
}) {
  const { t } = useTranslation();
  if (count <= pageSize) return null;
  return (
    <div className={styles.pager}>
      <button
        className={controls.secondary}
        disabled={!page}
        onClick={() => onPage(page - 1)}
      >
        {t("workspaceApps.board.previous")}
      </button>
      <small>
        {t("workspaceApps.board.range", {
          first: page * pageSize + 1,
          last: Math.min(count, (page + 1) * pageSize),
          count,
        })}
      </small>
      <button
        className={controls.secondary}
        disabled={(page + 1) * pageSize >= count}
        onClick={() => onPage(page + 1)}
      >
        {t("workspaceApps.board.next")}
      </button>
    </div>
  );
}

interface Props {
  heading: string;
  id: string;
  version: number;
  api?: WorkspaceAppsApi;
  board: BoardSpec;
  result?: AppResult;
  feeds?: ReadonlyMap<string, AppRecord[]>;
  origins: Map<string, { table: string; key: string }>;
  filter: Filter;
  setFilter: (key: Filter) => void;
  today: string;
  warning?: ReactNode;
  reload: () => void;
  fail: (e: unknown) => boolean;
  ask: (text: string) => Promise<string>;
  onDirty?: (value: boolean) => void;
}

export function BoardRecords({
  heading,
  id,
  version,
  api,
  board,
  result,
  feeds,
  origins,
  filter,
  setFilter,
  today,
  warning,
  reload,
  fail,
  ask,
  onDirty,
}: Props) {
  const { t } = useTranslation();
  const [importing, setImporting] = useState(false);
  const [editing, setEditing] = useState<AppRecord | null>();
  const [recovery, setRecovery] = useState<RecoveredInsert>();
  const uncertain = useRef<AppRecord["data"]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [answer, setAnswer] = useState<{ title: string; body: string }>();
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [saved, setSaved] = useState<AppRecord>();
  const opener = useRef<HTMLButtonElement | null>(null);
  const section = useRef<HTMLElement>(null);
  const message = useRef<HTMLDivElement>(null);
  const table = board.table;
  const writable = !!result?.writable;
  const remaining = tableLimit - (result?.rows.length ?? 0) + origins.size;
  const full = remaining <= 0;
  const locked = busy || importing || editing !== undefined || !!warning;
  const items = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (result?.rows ?? [])
      .filter(
        (row) =>
          (filter === "all" || recordStatus(row, today) === filter) &&
          [row.data.title, row.data.owner].some((value) =>
            recordText(value).toLowerCase().includes(term),
          ),
      )
      .sort((a, b) =>
        recordText(a.data.due).localeCompare(recordText(b.data.due)),
      );
  }, [result, filter, today, search]);
  const current = Math.min(
    page,
    Math.max(0, Math.ceil(items.length / pageSize) - 1),
  );
  const editingId =
    editing?.id ?? (recovery?.missing ? undefined : recovery?.id);
  const latest = editingId
    ? result?.rows.find((row) => row.id === editingId)
    : undefined;
  useEffect(() => {
    setPage(0);
  }, [filter]);
  useEffect(() => {
    // Opening the dialog disables its trigger, so the browser cannot restore focus.
    if (editing !== undefined || importing || busy || !opener.current) return;
    const target = opener.current;
    opener.current = null;
    if (!saved)
      (target.isConnected && !target.disabled
        ? target
        : section.current
      )?.focus();
  }, [editing, importing, busy, saved]);
  useEffect(() => {
    if (!saved) return;
    const index = items.findIndex(
      (r) => r.id === saved.id && r.revision >= saved.revision,
    );
    if (index === -1) return;
    const target = Math.floor(index / pageSize);
    if (current !== target) {
      setPage(target);
      return;
    }
    const element =
      section.current?.querySelectorAll("article")[index % pageSize];
    element?.focus({ preventScroll: true });
    element?.scrollIntoView?.({ block: "nearest" });
    setSaved(undefined);
  }, [items, saved, current]);
  useEffect(() => {
    if (answer || error)
      message.current?.scrollIntoView?.({ block: "nearest" });
  }, [answer, error]);

  function closeEntry() {
    uncertain.current = undefined;
    setRecovery(undefined);
    setEditing(undefined);
    setImporting(false);
    setError("");
  }
  function edit(row: AppRecord | null, trigger: HTMLButtonElement) {
    opener.current = trigger;
    setNotice("");
    setError("");
    setEditing(row);
  }

  async function save(action: AppOperation) {
    if (!api || !writable || busy || warning) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await api.runtime(
        id,
        version,
        action.op === "insert" && uncertain.current
          ? { ...action, recover_only: true }
          : action,
      );
      if (action.op === "import") {
        setFilter("all");
        setSearch("");
        setPage(0);
        setNotice(
          t("workspaceApps.paste.saved", { count: action.records.length }),
        );
      }
      const row = response.rows[0];
      if (row && editing !== undefined) {
        if (filter !== "all" && recordStatus(row, today) !== filter)
          setFilter("all");
        if (
          ![row.data.title, row.data.owner].some((v) =>
            recordText(v).toLowerCase().includes(search.trim().toLowerCase()),
          )
        )
          setSearch("");
        setSaved(row);
        setNotice(
          t("workspaceApps.board.saved", { title: recordText(row.data.title) }),
        );
      }
      closeEntry();
    } catch (e) {
      const code = responseStatus(e);
      if ([401, 404].includes(code)) {
        fail(e);
        return;
      }
      if (code === 409) {
        const details = parseApiError(e)?.details;
        if (
          action.op === "insert" &&
          action.request_id &&
          typeof details?.record_id === "string" &&
          uncertain.current
        ) {
          setRecovery({
            id: details.record_id,
            missing: details.missing === true,
            original: uncertain.current,
            edited: action.data,
          });
          uncertain.current = undefined;
        } else if (action.op === "insert" && action.feed_stamp) {
          setError(t("workspaceApps.board.trackChanged"));
        } else setError(t("workspaceApps.board.outdated"));
      } else if (!code || code === 408 || code >= 500) {
        if (action.op === "insert" && action.request_id)
          uncertain.current ??= action.data;
        setError(
          t(
            action.op === "insert" && action.request_id
              ? "workspaceApps.board.uncertain"
              : "workspaceApps.board.check",
          ),
        );
      } else {
        setError(apiErrorMessage(e, t("workspaceApps.failed"), t));
      }
    } finally {
      reload();
      setBusy(false);
    }
  }

  async function analyze(row: AppRecord) {
    setAnswer(undefined);
    setBusy(true);
    setError("");
    const { title, due, owner } = row.data;
    try {
      const prompt = t("workspaceApps.board.prompt", {
        data: t("workspaceApps.board.expertData", {
          label: board.label,
          title: JSON.stringify(recordText(title)),
          owner: recordText(owner) ? JSON.stringify(recordText(owner)) : "—",
          due: recordText(due) || "—",
          status: t("workspaceApps.board." + recordStatus(row, today)),
        }),
      });
      if (prompt.length > 4000) {
        setError(t("workspaceApps.board.oversize"));
        return;
      }
      const body = await ask(prompt);
      setAnswer({ title: recordText(title), body });
    } catch (err) {
      setNotice(
        t(
          err instanceof UnconfirmedReply
            ? "workspaceApps.board.unconfirmed"
            : "workspaceApps.board.cancelled",
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  const atLimit = full && !latest && !uncertain.current;
  const entry: EntryActions = {
    table,
    label: board.label,
    busy,
    writable: writable && !warning && !atLimit,
    warning:
      warning ||
      (!writable ? (
        <p role="alert">{t("workspaceApps.board.lostWrite")}</p>
      ) : (
        atLimit && <p role="alert">{t("workspaceApps.board.full")}</p>
      )),
    error,
    onDirty,
    onReset: () => setError(""),
    onClose: closeEntry,
    onSave: (action) => void save(action),
  };
  return (
    <section ref={section} className={styles.ledger} tabIndex={-1}>
      <div className={styles.line}>
        <h3>{heading}</h3>
        {writable && (
          <div className={styles.entryActions}>
            <button
              disabled={locked || full}
              className={controls.secondary}
              onClick={(event) => {
                opener.current = event.currentTarget;
                setImporting(true);
                setError("");
                setNotice("");
              }}
            >
              {t("workspaceApps.paste.title")}
            </button>
            <button
              disabled={locked || full}
              className={controls.primary}
              onClick={(event) => edit(null, event.currentTarget)}
            >
              <Plus size={15} />
              {t("workspaceApps.board.add")}
            </button>
          </div>
        )}
      </div>
      {writable && full && <p role="status">{t("workspaceApps.board.full")}</p>}
      {importing && result && (
        <BoardImport
          {...entry}
          draft={!version}
          result={result}
          feeds={feeds}
          remaining={remaining}
        />
      )}
      {editing !== undefined && (
        <BoardEntry
          key={recovery?.id}
          {...entry}
          recovery={recovery}
          row={editing}
          latest={latest}
        />
      )}

      <div ref={message}>
        {error && !importing && editing === undefined && (
          <div role="alert" className={controls.error}>
            {error}
          </div>
        )}
        {notice && (
          <p role="status" className={styles.saved}>
            {notice}
          </p>
        )}
        {answer && result?.agent && (
          <div className={styles.answer} role="status">
            <strong>
              {t("workspaceApps.board.analysis")} · {answer.title}
            </strong>
            <p>{answer.body}</p>
            <button
              className={controls.link}
              onClick={() => setAnswer(undefined)}
            >
              {t("workspaceApps.board.dismiss")}
            </button>
          </div>
        )}
      </div>
      {!!result?.rows.length && (
        <input
          type="search"
          aria-label={t("workspaceApps.board.search")}
          placeholder={t("workspaceApps.board.search")}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(0);
          }}
        />
      )}
      {!items.length && (
        <div className={styles.empty}>
          <FileText size={23} />
          {result?.rows.length ? (
            <>
              <p>{t("workspaceApps.noMatches")}</p>
              <button
                className={controls.link}
                onClick={() => {
                  setFilter("all");
                  setSearch("");
                  setPage(0);
                }}
              >
                {t("workspaceApps.board.clearFilters")}
              </button>
            </>
          ) : (
            <>
              <strong>
                {t(
                  api
                    ? "workspaceApps.board.empty"
                    : "workspaceApps.board.sample",
                )}
              </strong>
              <p>
                {t(
                  !api
                    ? "workspaceApps.board.previewHint"
                    : !writable
                    ? "workspaceApps.board.readerHint"
                    : version
                    ? "workspaceApps.board.first"
                    : "workspaceApps.board.try",
                )}
              </p>
            </>
          )}
        </div>
      )}
      {items.slice(current * pageSize, (current + 1) * pageSize).map((row) => {
        const state = recordStatus(row, today);
        const origin = origins.get(row.id);
        const ref = { table, id: row.id, revision: row.revision };
        const title = recordText(row.data.title);
        return (
          <article
            key={row.id}
            data-status={state}
            aria-label={title}
            tabIndex={-1}
            className={styles.row}
          >
            <div>
              <strong>{title || "—"}</strong>
              <small>
                {[
                  origin && t("workspaceApps.board." + origin.table),
                  recordText(row.data.sourceKey).startsWith("source:") &&
                    t("workspaceApps.board.sourceCopy"),
                  recordText(row.data.sourceKey).startsWith("events:") &&
                    t("workspaceApps.board.eventCopy"),
                  recordText(row.data.owner),
                  recordText(row.data.due),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            </div>
            <span>
              {state === "late" ? (
                <AlertCircle size={13} />
              ) : state === "done" ? (
                <CircleCheck size={13} />
              ) : (
                <Circle size={12} />
              )}
              {t("workspaceApps.board." + state)}
            </span>
            <div className={styles.actions}>
              {result?.agent && (
                <button
                  disabled={locked}
                  className={controls.link}
                  onClick={() => void analyze(row)}
                >
                  <Bot size={15} />
                  {t("workspaceApps.board.ask")}
                </button>
              )}
              {writable && origin && (
                <button
                  disabled={locked || full}
                  className={controls.link}
                  title={t("workspaceApps.board.trackHint")}
                  onClick={() =>
                    void save({
                      op: "insert",
                      table,
                      feed_stamp: result?.changes?.stamps[origin.table],
                      data: {
                        title,
                        due: recordText(row.data.due),
                        owner: recordText(row.data.owner),
                        done: row.data.done === true,
                        sourceKey: origin.key,
                      },
                    })
                  }
                >
                  {t("workspaceApps.board.track")}
                </button>
              )}
              {writable && !origin && (
                <>
                  <button
                    disabled={locked}
                    className={controls.link}
                    onClick={() =>
                      void save({
                        ...ref,
                        op: "update",
                        data: { ...row.data, done: state !== "done" },
                      })
                    }
                  >
                    <Check size={14} />
                    {t(
                      state === "done"
                        ? "workspaceApps.board.reopen"
                        : "workspaceApps.board.complete",
                    )}
                  </button>
                  <button
                    disabled={locked}
                    className={controls.iconBtn}
                    aria-label={t("workspaceApps.board.edit")}
                    title={t("workspaceApps.board.edit")}
                    onClick={(event) => edit(row, event.currentTarget)}
                  >
                    <Pencil size={15} />
                  </button>
                  <button
                    disabled={locked}
                    className={controls.iconBtn}
                    aria-label={t("workspaceApps.board.remove")}
                    title={t("workspaceApps.board.remove")}
                    onClick={() => {
                      if (
                        window.confirm(
                          t("workspaceApps.board.deleteConfirm", { title }),
                        )
                      )
                        void save({ ...ref, op: "delete" });
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                </>
              )}
            </div>
          </article>
        );
      })}
      <Pager
        page={current}
        count={items.length}
        onPage={(n) => {
          setPage(n);
          section.current?.scrollIntoView?.({ block: "start" });
        }}
      />
    </section>
  );
}
