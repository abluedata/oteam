import {
  createContext,
  useContext,
  useEffect,
  useState,
  useMemo,
  type ReactNode,
} from "react";
import {
  JSONUIProvider,
  Renderer,
  type ComponentRegistry,
  type ComponentRenderProps,
} from "@json-render/react";
import { AlertCircle, ChevronDown, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  AppPage,
  AppRecord,
  WorkspaceAppsApi,
} from "../../api/modules/workspaceApps";
import { apiErrorMessage } from "../../utils/apiError";
import {
  formatServerDateTime,
  formatServerClock,
  formatServerMonthDayClock,
} from "../../utils/formatMessageTime";
import { readBoard, renderSpec, type BoardSpec } from "./boardSpec";
import { useBoardRows, recordStatus, type Filter } from "./boardRows";
import { responseStatus } from "./appRefresh";
import { BoardRecords, Pager, pageSize } from "./BoardRecords";
import controls from "./viewer.module.less";
import styles from "./business.module.less";

type Props = {
  id: string;
  page: AppPage;
  api?: WorkspaceAppsApi;
  timezone: string;
  ask: (text: string) => Promise<string>;
  active: boolean;
  managed?: boolean;
  refreshKey?: number;
  onReload?: () => void;
  onAdopt?: (next: AppPage) => void;
  entryDirty?: boolean;
  onDisallowExpert?: () => void;
  onDirty?: (dirty: boolean) => void;
};
type TextBlock = ComponentRenderProps<{ text: string }>;

function day(timeZone: string, checked: number) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(checked || Date.now()));
}

const Context = createContext<
  | (Props &
      ReturnType<typeof useBoardRows> & {
        board: BoardSpec;
        today: string;
        filter: Filter;
        setFilter: (v: Filter) => void;
        warning?: ReactNode;
      })
  | null
>(null);

function Summary({ element }: TextBlock) {
  const { result, today, filter, setFilter } = useContext(Context)!;
  const { t } = useTranslation();
  const counts = useMemo(() => {
    const totals = { all: result?.rows.length ?? 0, open: 0, late: 0, done: 0 };
    for (const row of result?.rows ?? []) totals[recordStatus(row, today)]++;
    return totals;
  }, [result, today]);
  return (
    <section aria-label={element.props.text} className={styles.summary}>
      <h3>{element.props.text}</h3>
      <div>
        {(["all", "open", "late", "done"] as const).map((key) => (
          <button
            key={key}
            data-status={key}
            data-empty={counts[key] === 0 || undefined}
            aria-pressed={key === filter}
            disabled={!result}
            onClick={() => setFilter(key)}
          >
            {t("workspaceApps.board." + key)}
            <strong>{result ? counts[key] : "—"}</strong>
          </button>
        ))}
      </div>
    </section>
  );
}

function Records({ element }: TextBlock) {
  const ctx = useContext(Context)!;
  return (
    <BoardRecords
      {...ctx}
      version={ctx.page.version}
      heading={element.props.text}
    />
  );
}

function Incoming({ element }: TextBlock) {
  const ctx = useContext(Context)!;
  const { t } = useTranslation();
  const table = element.type === "Source" ? "source" : "events";
  const rows = ctx.feeds?.get(table) ?? [];
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [page, setPage] = useState(0);
  const current = Math.max(
    0,
    Math.min(page, Math.ceil(rows.length / pageSize) - 1),
  );
  const sync = ctx.result?.changes?.sync;
  if (!ctx.page.version || !ctx.api) return null;
  async function remove(row: AppRecord) {
    if (
      busy ||
      ctx.failure ||
      !window.confirm(t("workspaceApps.board.removeEventConfirm"))
    )
      return;
    setBusy(true);
    try {
      await ctx.api!.runtime(ctx.id, ctx.page.version, {
        op: "delete",
        table,
        id: row.id,
        revision: row.revision,
      });
      setError("");
    } catch (e) {
      if ([401, 404].includes(responseStatus(e))) ctx.fail(e);
      setError(apiErrorMessage(e, t("workspaceApps.failed"), t));
    } finally {
      setBusy(false);
      ctx.reload();
    }
  }
  return (
    <details
      className={styles.feed}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>
        <ChevronDown size={15} />
        {element.props.text}
        <small>{rows.length}</small>
      </summary>
      {expanded && (
        <>
          {error && <p role="alert">{error}</p>}
          {table === "source" && sync && (
            <p>
              {sync.last_run > 0
                ? formatServerDateTime(sync.last_run, ctx.timezone) +
                  " · " +
                  t("workspaceApps.accessPanel." + sync.status)
                : t("workspaceApps.board.pendingSync")}
            </p>
          )}
          {rows.length ? (
            <>
              <p>{t("workspaceApps.board.trackHint")}</p>
              {rows
                .slice(current * pageSize, (current + 1) * pageSize)
                .map((row) => (
                  <div key={row.id}>
                    <pre>{JSON.stringify(row.data, null, 2)}</pre>
                    {table === "events" && ctx.managed && (
                      <button
                        disabled={busy || !!ctx.failure}
                        className={controls.danger}
                        onClick={() => void remove(row)}
                      >
                        {t("workspaceApps.board.removeEvent")}
                      </button>
                    )}
                  </div>
                ))}
              <Pager page={current} count={rows.length} onPage={setPage} />
            </>
          ) : (
            <p>{t("workspaceApps.board.noInput")}</p>
          )}
        </>
      )}
    </details>
  );
}

const registry: ComponentRegistry = {
  Board: ({ children }: { children?: ReactNode }) => <>{children}</>,
  Heading: ({ element }: TextBlock) => <h2>{element.props.text}</h2>,
  Note: ({ element }: TextBlock) => <p>{element.props.text}</p>,
  Summary,
  Records,
  Source: Incoming,
  Events: Incoming,
};

function Board(props: Props & { board: BoardSpec }) {
  const { t } = useTranslation();
  const state = useBoardRows(props, props.board);
  const [filter, setFilter] = useState<Filter>("all");
  const spec = useMemo(() => renderSpec(props.board), [props.board]);
  const { failure, checked, result } = state;
  const sync = props.board.blocks.some((b) => b.type === "Source")
    ? result?.changes?.sync
    : undefined;
  const snapshotAt = state.feeds?.get("source")?.[0]?.updated_at;
  const disallowed =
    failure === "denied" || failure === "changed" || result?.agent === false;
  const { onDisallowExpert } = props;
  useEffect(() => {
    if (disallowed) onDisallowExpert?.();
  }, [disallowed, onDisallowExpert]);
  const next =
    failure === "changed" && props.entryDirty ? state.release : undefined;
  const incoming = next && readBoard(next.html);
  const compatible =
    incoming &&
    props.onAdopt &&
    incoming.table === props.board.table &&
    incoming.label === props.board.label &&
    incoming.blocks.some((b) => b.type === "Records");
  const issue = next
    ? compatible
      ? "released"
      : "reconfigured"
    : failure === "offline" && result
    ? "stale"
    : failure;
  const warning = failure && (
    <div className={styles.warning} role="alert">
      <AlertCircle size={16} />
      <span>
        {t("workspaceApps.board." + issue, {
          version: next?.version,
          time: formatServerMonthDayClock(checked, props.timezone, {
            withSeconds: true,
          }),
        })}
      </span>
      <button
        className={controls.link}
        type="button"
        onClick={
          compatible && next
            ? () => props.onAdopt?.(next)
            : failure === "offline"
            ? state.reload
            : props.onReload ?? state.reload
        }
      >
        <RefreshCw size={14} />
        {t(
          compatible
            ? "workspaceApps.board.adopt"
            : failure === "changed"
            ? "workspaceApps.refresh"
            : "workspaceApps.retry",
        )}
      </button>
    </div>
  );
  return (
    <div className={styles.board}>
      {warning}
      {props.api && !state.result ? (
        !failure && <p role="status">{t("workspaceApps.loading")}</p>
      ) : (
        <>
          <div className={styles.scope}>
            <span>
              {t(
                !props.api
                  ? "workspaceApps.board.preview"
                  : !props.page.version
                  ? "workspaceApps.board.draft"
                  : result?.writable
                  ? "workspaceApps.board.shared"
                  : "workspaceApps.board.read",
              )}
            </span>
            {props.api && props.page.version > 0 && checked > 0 && !failure && (
              <time
                dateTime={new Date(checked).toISOString()}
                title={t("workspaceApps.board.checkHint", {
                  time: formatServerDateTime(checked / 1000, props.timezone),
                })}
              >
                {t("workspaceApps.board.checked", {
                  time: formatServerClock(checked, props.timezone, true),
                })}
              </time>
            )}
          </div>
          {sync &&
            (sync.status === "failed" ? (
              <div className={styles.warning} role="status">
                <AlertCircle size={16} />
                {t(
                  snapshotAt
                    ? "workspaceApps.board.oldSource"
                    : "workspaceApps.board.noSnapshot",
                  {
                    time: formatServerDateTime(sync.last_run, props.timezone),
                    snapshot: snapshotAt
                      ? formatServerDateTime(snapshotAt, props.timezone)
                      : "",
                  },
                )}
              </div>
            ) : (
              <p role="status">
                {sync.status === "ok"
                  ? t("workspaceApps.board.synced", {
                      time: formatServerDateTime(sync.last_run, props.timezone),
                    })
                  : sync.status === "running"
                  ? t("workspaceApps.accessPanel.running")
                  : t("workspaceApps.board.pendingSync")}
              </p>
            ))}
          {state.skipped.invalid > 0 && (
            <p role="status">
              {t("workspaceApps.board.invalidFeed", {
                count: state.skipped.invalid,
              })}
            </p>
          )}
          {state.skipped.duplicate > 0 && (
            <p role="status">
              {t("workspaceApps.board.duplicateFeed", {
                count: state.skipped.duplicate,
              })}
            </p>
          )}
          <Context.Provider
            value={{
              ...props,
              ...state,
              filter,
              setFilter,
              warning,
              today: day(props.timezone, checked),
            }}
          >
            <JSONUIProvider registry={registry}>
              <Renderer spec={spec} registry={registry} />
            </JSONUIProvider>
          </Context.Provider>
        </>
      )}
    </div>
  );
}
export default function BusinessBoard(props: Props) {
  const { t } = useTranslation();
  const board = useMemo(() => readBoard(props.page.html), [props.page.html]);
  return board ? (
    <Board
      key={[props.id, !!props.page.version, board.table, !!props.api].join("-")}
      {...props}
      board={board}
    />
  ) : (
    <p role="alert" className={controls.error}>
      {t("workspaceApps.board.invalid")}
    </p>
  );
}
